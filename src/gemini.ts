// One call to Gemini, through an MCP server. Its address holds a password, so every error is made of fixed
// words and a status number: nothing that fetch or the server said is ever passed on.
import { setImmediate } from 'node:timers/promises'
import { systemClock, type Clock } from './clock.ts'
import { EngineError, type CallResult, type Engine, type JudgeConfig } from './judge.ts'
import type { EngineErrorReason } from './store.ts'

const REPLY_LIMIT = 1024 * 1024
export const RETRY_BEFORE_MS = 20_000
const PIECES_PER_TURN = 64

export function makeGemini(o: {
  url: string; config: JudgeConfig['gemini']; prompt: string; fetchImpl?: typeof fetch; clock?: Clock
  repeatBusy?: boolean                                       // false: every call is one request
}): Engine {
  const { url, config, prompt, fetchImpl = fetch, clock = systemClock, repeatBusy = true } = o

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
        const again = repeatBusy && error instanceof EngineError && error.reason === 'busy' && clock.now() - started < RETRY_BEFORE_MS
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
  // The event not yet ended, in pieces: joining them for every piece would take quadratic time.
  let held: string[] = [], tail = ''
  return (piece, done) => {
    // An empty line can have begun in the last 3 characters.
    const seam = tail + piece
    held.push(piece)
    tail = seam.slice(-3)
    if (!done && !EMPTY_LINE.test(seam)) return
    const events = held.join('').split(EMPTY_LINE)
    const rest = done ? '' : events.pop()!
    held = [rest]
    tail = rest.slice(-3)
    for (const event of events) {
      const data = event.split(/\r\n|\r|\n/).filter(line => line.startsWith('data:'))
        .map(line => line.slice(5).replace(/^ /, '')).join('\n')
      const message = parse(data)
      // The server's own requests are numbered too, so an id alone doesn't make a reply.
      const { id, result, error } = asObject(message)
      if (id === 1 && (result !== undefined || error !== undefined)) return message
    }
  }
}

const EMPTY_LINE = /\r\n\r\n|\n\n|\r\r/

async function readReply<T>(response: Response, signal: AbortSignal, collect: Collect<T>): Promise<T | undefined> {
  const reader = response.body?.getReader()
  if (!reader) return collect('', true)
  const cancel = () => { reader.cancel().catch(() => {}) }
  signal.addEventListener('abort', cancel)
  try {
    const decoder = new TextDecoder()
    let length = 0
    for (let pieces = 1; ; pieces++) {
      // Pieces that are already there arrive without a pause, in which no timer can fire.
      if (pieces % PIECES_PER_TURN === 0) await setImmediate()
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
  if (/rate limit|quota|\b429\b/i.test(text) || text.includes('RESOURCE_EXHAUSTED')) return 'limit'
  if (/high demand|overloaded|\b503\b/i.test(text) || text.includes('UNAVAILABLE')) return 'busy'
}

// The answer

// How an answer begins: {"hits" or [{". One that is broken or cut off stops the search, so that a part
// of it can't pass for the whole.
const ANSWER_START = /\{\s*"hits"|\[\s*\{\s*"/y

// The first object with a list of hits, or the first list of objects, which is taken as the hits. Anything else in the
// text is passed over, and no part of it is read twice. An empty list says that there are no hits, but only when nothing
// in the text is broken: it could be a part of the broken answer.
function firstJson(text: string): unknown {
  let start = 0, isEmpty = false, isBroken = false
  while (start < text.length) {
    if (text[start] !== '{' && text[start] !== '[') {
      start++
      continue
    }
    const { end, complete } = scan(text, start)
    const value = complete ? parse(text.slice(start, end)) : undefined
    if (Array.isArray(value)) {
      if (!value.length) isEmpty = true
      else if (value.every(isObject)) return { hits: value.flatMap(one => hitsIn(one) ?? [one]) }
    } else if (hitsIn(value)) return value
    if (value === undefined) {
      isBroken = true
      ANSWER_START.lastIndex = start
      if (ANSWER_START.test(text)) break
    }
    start = end
  }
  if (isEmpty && !isBroken) return { hits: [] }
  throw new EngineError('bad_answer', 'the answer from Gemini has no complete JSON')
}

// Space, then a mark, a string with its closing quote if it has one, or another value.
const TOKEN = /\s*(?:([{}[\]:,])|("[^"\\\x00-\x1f]*(?:\\.[^"\\\x00-\x1f]*)*("?))|-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?|true|false|null)/y

// Follows the JSON that begins with the bracket at `start`, to where it ends or stops being JSON.
function scan(text: string, start: number): { end: number; complete: boolean } {
  const closers: string[] = []
  // 'first' is just after an opening bracket, where it may close at once.
  let expect: 'value' | 'first' | 'key' | 'colon' | 'next' = 'value'
  let end = start
  for (;;) {
    TOKEN.lastIndex = end
    const match = TOKEN.exec(text)
    if (!match) break
    const [, mark, string, quote] = match
    const inObject = closers.at(-1) === '}'
    const wantsKey: boolean = expect === 'key' || (expect === 'first' && inObject)
    const wantsValue: boolean = expect === 'value' || (expect === 'first' && !inObject)
    if (string !== undefined && !quote) return { end: TOKEN.lastIndex, complete: false }
    if (mark === '{' || mark === '[') {
      if (!wantsValue) break
      closers.push(mark === '{' ? '}' : ']')
      expect = 'first'
    } else if (mark === '}' || mark === ']') {
      if (mark !== closers.pop() || (expect !== 'next' && expect !== 'first')) break
      if (!closers.length) return { end: TOKEN.lastIndex, complete: true }
      expect = 'next'
    } else if (mark) {
      if (expect !== (mark === ':' ? 'colon' : 'next')) break
      expect = mark === ',' && inObject ? 'key' : 'value'
    } else if (wantsKey && string) expect = 'colon'
    else if (wantsValue) expect = 'next'
    else break
    end = TOKEN.lastIndex
  }
  return { end, complete: false }
}

function parse(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch {
    return undefined
  }
}

const isObject = (value: unknown) => typeof value === 'object' && value !== null && !Array.isArray(value)

function hitsIn(value: unknown): unknown[] | undefined {
  const { hits } = asObject(value)
  return Array.isArray(hits) ? hits : undefined
}

// Anything else counts as an object with no fields.
function asObject(value: unknown): Record<string, unknown> {
  return isObject(value) ? value as Record<string, unknown> : {}
}
