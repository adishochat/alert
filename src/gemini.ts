// One call to Gemini, through an MCP server. Its address holds a password, so every error is made of fixed
// words and a status number: nothing that fetch or the server said is ever passed on.
import { systemClock, type Clock } from './clock.ts'
import { EngineError, type CallResult, type Engine, type JudgeConfig } from './judge.ts'
import type { EngineErrorReason } from './store.ts'

const REPLY_LIMIT = 1024 * 1024
const RETRY_BEFORE_MS = 20_000

export function makeGemini(o: {
  url: string; config: JudgeConfig['gemini']; prompt: string; fetchImpl?: typeof fetch; clock?: Clock
}): Engine {
  const { url, config, prompt, fetchImpl = fetch, clock = systemClock } = o

  async function post(body: string, signal: AbortSignal): Promise<string> {
    const response = await fetchImpl(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
      redirect: 'error',
      body,
      signal,
    })
    const drop = () => { response.body?.cancel().catch(() => {}) }
    if (signal.aborted) {
      drop()
      throw signal.reason
    }
    if (!response.ok) {
      const { status } = response
      let reason = reasonOfStatus(status)
      if (reason) drop()
      else reason = reasonIn(await readReply(response, signal, whole(text => text)) ?? '') ?? 'other'
      throw new EngineError(reason, `Gemini answered with HTTP ${status}`)
    }
    const isStream = response.headers.get('content-type')?.includes('text/event-stream')
    return textOf(await readReply(response, signal, isStream ? eventWithId1() : whole(parse)))
  }

  async function ask(input: string, signal: AbortSignal): Promise<CallResult> {
    if (signal.aborted) throw new EngineError('other', 'the call was aborted')
    const started = clock.now()
    // Its reason is the EngineError to throw. The first one stands.
    const ending = new AbortController()
    const abort = () => ending.abort(new EngineError('other', 'the call was aborted'))
    const timeout = setTimeout(() => ending.abort(new EngineError('timeout')), config.timeoutSeconds * 1000)
    signal.addEventListener('abort', abort)
    // So that nothing waits on a fetch or a body that pays no heed to the signal.
    const ended = new Promise<never>((_, reject) => ending.signal.addEventListener('abort', () => reject(ending.signal.reason)))

    try {
      const body = JSON.stringify({
        jsonrpc: '2.0', id: 1, method: 'tools/call',
        params: {
          name: 'ask_gemini',
          arguments: {
            prompt: input, system_instruction: prompt, model: config.model, temperature: 0,
            max_output_tokens: config.maxOutputTokens,
          },
        },
      })
      const attempt = () => Promise.race([post(body, ending.signal), ended])
      const text = await attempt().catch(error => {
        const again = error instanceof EngineError && error.reason === 'busy' && clock.now() - started < RETRY_BEFORE_MS
        if (again) return attempt()
        throw error
      })
      // The server reports no token counts, so these are estimates.
      return { raw: firstJson(text), tokensIn: tokens(prompt.length + input.length), tokensOut: tokens(text.length) }
    } catch (error) {
      if (ending.signal.aborted) throw ending.signal.reason
      throw error instanceof EngineError ? error : new EngineError('other', 'the request to Gemini failed')
    } finally {
      clearTimeout(timeout)
      signal.removeEventListener('abort', abort)
    }
  }

  return { name: 'gemini', ask }
}

const tokens = (characters: number) => Math.ceil(characters / 3)

// The reply

// Takes the pieces of a body as they come, and returns the reply once it can.
type Collect<T> = (piece: string, done: boolean) => T | undefined

function whole<T>(read: (text: string) => T): Collect<T> {
  let text = ''
  return (piece, done) => {
    text += piece
    return done ? read(text) : undefined
  }
}

// The server may leave the stream open after the answer, so each event is read as soon as it ends.
function eventWithId1(): Collect<unknown> {
  let rest = ''
  return (piece, done) => {
    const events = (rest + piece).split(/\r\n\r\n|\n\n|\r\r/)
    rest = done ? '' : events.pop()!
    for (const event of events) {
      const data = event.split(/\r\n|\r|\n/).filter(line => line.startsWith('data:'))
        .map(line => line.slice(5).replace(/^ /, '')).join('\n')
      const message = parse(data)
      if (asObject(message).id === 1) return message
    }
  }
}

async function readReply<T>(response: Response, signal: AbortSignal, collect: Collect<T>): Promise<T | undefined> {
  const reader = response.body?.getReader()
  if (!reader) return collect('', true)
  const cancel = () => { reader.cancel().catch(() => {}) }
  signal.addEventListener('abort', cancel)
  try {
    const decoder = new TextDecoder()
    let length = 0
    for (;;) {
      const { done, value } = await reader.read()
      length += value?.length ?? 0
      if (length > REPLY_LIMIT) throw new EngineError('bad_answer', 'Gemini sent too much')
      const found = collect(done ? decoder.decode() : decoder.decode(value, { stream: true }), done)
      if (done || found !== undefined) return found
    }
  } finally {
    signal.removeEventListener('abort', cancel)
    cancel()
  }
}

// The model's words, from a JSON-RPC message.
function textOf(message: unknown): string {
  const { error, result } = asObject(message)
  if (error != null) throw toolError(JSON.stringify(error))
  const { content, isError } = asObject(result)
  const { text } = asObject(Array.isArray(content) ? content[0] : undefined)
  if (isError === true) throw toolError(String(text))
  if (typeof text !== 'string') throw new EngineError('other', 'the reply from Gemini has no answer')
  return text
}

const toolError = (text: string) => new EngineError(reasonIn(text) ?? 'other', 'Gemini answered with an error')

function reasonOfStatus(status: number): EngineErrorReason | undefined {
  if (status === 429) return 'limit'
  if (status === 503) return 'busy'
  if (status === 401 || status === 403 || status === 404) return 'login'
}

// For the text of an error only: the news itself may use these words.
function reasonIn(text: string): EngineErrorReason | undefined {
  if (/rate limit|quota/i.test(text) || text.includes('RESOURCE_EXHAUSTED')) return 'limit'
  if (/high demand|overloaded/i.test(text) || text.includes('UNAVAILABLE')) return 'busy'
}

// The answer

// The first complete object or list in the text. A bare list is taken as the hits.
function firstJson(text: string): unknown {
  for (let start = 0; start < text.length; start++) {
    if (text[start] !== '{' && text[start] !== '[') continue
    const end = closing(text, start)
    // Cut off: what is complete inside it is only a part of the answer.
    if (end === undefined) break
    const value = parse(text.slice(start, end + 1))
    if (value !== undefined) return Array.isArray(value) ? { hits: value } : value
    start = end
  }
  throw new EngineError('bad_answer', 'the answer from Gemini has no complete JSON')
}

// Where the bracket at `start` is closed, not counting the ones inside strings.
function closing(text: string, start: number): number | undefined {
  let depth = 0, inString = false
  for (let i = start; i < text.length; i++) {
    const char = text[i]
    if (inString) {
      if (char === '\\') i++
      else if (char === '"') inString = false
    } else if (char === '"') inString = true
    else if (char === '{' || char === '[') depth++
    else if ((char === '}' || char === ']') && --depth === 0) return i
  }
}

function parse(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch {
    return undefined
  }
}

// Anything else counts as an object with no fields.
function asObject(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null ? value as Record<string, unknown> : {}
}
