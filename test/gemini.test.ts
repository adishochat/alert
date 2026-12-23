import { getEventListeners } from 'node:events'
import { inspect } from 'node:util'
import { afterEach, describe, expect, test, vi } from 'vitest'
import { makeGemini } from '../src/gemini.ts'
import { EngineError } from '../src/judge.ts'

// Made up. No part of it may show up in an error.
const url = 'https://relay-host.invalid:8443/private-path/made-up-password?key=made-up-key'
const parts = ['relay-host', '.invalid', '8443', 'private-path', 'made-up', 'https:']
const config = {
  dial: 50, middle: 60, model: 'some-model', effort: 'minimal', dailyCalls: 400, slowAfterCalls: 250,
  timeoutSeconds: 45, googleDailyLimit: null, maxOutputTokens: 1234,
}

const result = (text: string, isError = false) =>
  ({ jsonrpc: '2.0', id: 1, result: { content: [{ type: 'text', text }], ...(isError ? { isError } : {}) } })
const json = (body: unknown, status = 200) => () =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
const said = (text: string) => json(result(text))
const failed = (text: string) => json(result(text, true))
const good = said('{"hits":[]}\n\n(model: some-model)')

// An answer that stays open unless `end` is true.
function stream(chunks: (string | Uint8Array)[], o: { type?: string; status?: number; end?: boolean; cancel?: () => void } = {}) {
  const { type = 'text/event-stream', status = 200, end = true, cancel } = o
  return () => new Response(new ReadableStream({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(typeof chunk === 'string' ? new TextEncoder().encode(chunk) : chunk)
      if (end) controller.close()
    },
    cancel,
  }), { status, headers: { 'content-type': type } })
}

type Reply = () => Response | Promise<Response>
const never: Reply = () => new Promise<Response>(() => {})

// Each call takes the next reply, and the last one repeats. `seconds` is how long each call takes.
function gemini(replies: Reply[], o: { seconds?: number; address?: string; repeatBusy?: boolean } = {}) {
  const calls: { url: string; init: RequestInit }[] = []
  let now = 1_000_000
  const engine = makeGemini({
    url: o.address ?? url, config, prompt: 'the instructions', clock: { now: () => now }, repeatBusy: o.repeatBusy,
    fetchImpl: (async (address: string, init: RequestInit) => {
      calls.push({ url: address, init })
      now += (o.seconds ?? 0) * 1000
      return replies[Math.min(calls.length, replies.length) - 1]!()
    }) as typeof fetch,
  })
  const ask = (signal = new AbortController().signal, input = 'the input') => engine.ask(input, signal)
  return { engine, ask, calls }
}

async function failure(call: Promise<unknown>): Promise<EngineError> {
  const error = await call.then(() => { throw new Error('the call did not fail') }, (error: unknown) => error)
  expect(error).toBeInstanceOf(EngineError)
  clean(error as EngineError)
  return error as EngineError
}

function clean(error: EngineError) {
  expect(error.cause).toBeUndefined()
  const all = [String(error), error.message, error.stack, JSON.stringify(error), inspect(error, { showHidden: true, depth: 9 })]
  for (const part of parts) expect(all.join('\n')).not.toContain(part)
}

afterEach(() => { vi.useRealTimers() })

test('sends one tools/call with these arguments', async () => {
  const { engine, ask, calls } = gemini([good])
  expect(engine.name).toBe('gemini')
  await ask()
  expect(calls).toHaveLength(1)
  const { url: address, init } = calls[0]!
  expect(address).toBe(url)
  expect(init.method).toBe('POST')
  expect(init.redirect).toBe('error')
  expect(init.signal).toBeInstanceOf(AbortSignal)
  expect(init.headers).toEqual({ 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' })
  expect(JSON.parse(init.body as string)).toEqual({
    jsonrpc: '2.0', id: 1, method: 'tools/call',
    params: {
      name: 'ask_gemini',
      arguments: {
        prompt: 'the input', system_instruction: 'the instructions', model: 'some-model', temperature: 0,
        max_output_tokens: 1234,
      },
    },
  })
})

test('estimates the tokens as characters divided by 3', async () => {
  const { ask } = gemini([said('{"hits":[]}')])
  // 'the instructions' and 'the input' are 25 characters, the answer is 11.
  expect(await ask()).toEqual({ raw: { hits: [] }, tokensIn: 9, tokensOut: 4 })
})

describe('reading the answer', () => {
  const hit = { id: 0, title: 'a } {{{x}}} ] " \\ title' }
  test.each([
    ['text after it', `${JSON.stringify({ hits: [hit] })}\n\n(model: some-model)\n[Gemini stopped early: {MAX_TOKENS}]`],
    ['code fences', '```json\n' + JSON.stringify({ hits: [hit] }, null, 2) + '\n```\n\n(model: some-model)'],
    ['words before it', `Here {is} [the] answer: ${JSON.stringify({ hits: [hit] })} {"hits":[]}`],
    ['a bare list', `${JSON.stringify([hit])}\n\n(model: some-model)`],
  ])('the first JSON value, with %s', async (_name, text) => {
    expect((await gemini([said(text)]).ask()).raw).toEqual({ hits: [hit] })
  })

  const answer = JSON.stringify({ hits: [hit] })
  test.each([
    ['a number in brackets', `See [1] and [2, 3]. ${answer}`],
    ['a word in braces', `The {title} and [{title}]: ${answer}`],
    ['a lone quote in brackets', `[the 5" pipe] ${answer}`],
    ['a lone quote in brackets, on its own line', `[the 5" pipe]\n${answer}`],
    ['objects and lists that are no answer', `{} {"note":[]} {"hits":1} [[]] [null] ${answer}`],
    ['an unfinished bracket', `{ and [ then ${answer}`],
  ])('the answer is found after %s', async (_name, text) => {
    expect((await gemini([said(text)]).ask()).raw).toEqual({ hits: [hit] })
  })

  const [one, two, three] = [{ id: 1, title: 'one' }, { id: 2, title: 'two' }, { id: 3, title: 'three' }]
  test.each([
    ['an answer inside a list', [{ hits: [one, two] }], [one, two]],
    ['several answers inside a list, in order', [{ hits: [one] }, { hits: [] }, { hits: [two, three] }], [one, two, three]],
    ['an answer next to hits of its own list', [one, { hits: [two] }, three], [one, two, three]],
    ['an answer without hits inside a list', [{ hits: [] }], []],
  ])('%s keeps its hits', async (_name, value, hits) => {
    for (const text of [JSON.stringify(value), '```json\n' + JSON.stringify(value, null, 2) + '\n```\n\n(model: m)'])
      expect((await gemini([said(text)]).ask()).raw).toEqual({ hits })
  })

  test.each([
    ['an empty list', '[]'],
    ['an empty list in code fences', '```json\n[]\n```\n\n(model: m)'],
    ['an empty list after another list', '[1] then []\n\n(model: m)'],
    ['an answer without hits', '{"hits":[]}'],
    ['an answer without hits after words in brackets', 'Posts [0-3] say {nothing}: {"hits":[]}'],
  ])('%s is an answer: no hits', async (_name, text) => {
    expect((await gemini([said(text)]).ask()).raw).toEqual({ hits: [] })
  })

  test('an empty list does not hide the answer after it', async () => {
    expect((await gemini([said(`"notes": [], the answer: ${answer}`)]).ask()).raw).toEqual({ hits: [hit] })
  })

  test('words about errors in a good answer do not count', async () => {
    const raw = { hits: [{ title: 'rate limit, quota, UNAVAILABLE, high demand' }] }
    expect((await gemini([said(JSON.stringify(raw))]).ask()).raw).toEqual(raw)
  })

  test.each([
    ['no JSON in the text', 'I cannot answer.\n\n(model: some-model)'],
    ['nothing but brackets in the words', '[Gemini stopped early: MAX_TOKENS]'],
    ['an answer cut off after a whole entry', '{"hits":[{"id":0},{"id":1,"ti\n\n(model: m)\n[Gemini stopped early: MAX_TOKENS]'],
    ['an answer cut off inside a list', '[{"id":0},\n\n(model: m)'],
    ['an answer cut off after an empty list', '{"hits":[{"id":0,"tags":[]},\n\n(model: m)'],
    ['an answer broken by a quote, with a list in a later title', '{"hits":[{"title":"צה"ל"},{"title":"[]"}]}'],
    ['a broken bare list', '[{"title":"צה"ל"},{"title":"[]"}]'],
    ['an answer with an escape that JSON has not', '{"hits":[{"title":"\\q []"}]}'],
    ['only a number in brackets', 'See [1].'],
    ['names without quotes, and an empty list', '{hits: [{id: 0, title: "ירי", tags: []}]}'],
    ['single quotes, and an empty list', "{'hits': [{'id': 0, 'tags': []}]}"],
    ['a missing comma, and an empty list', '{"answer": {"hits": [{"id": 0 "kind": "new"}], "notes": []}}'],
    ['a comma too many, and an empty list', '{"id": 0, "kind": "new", "tags": [],}'],
    ['a broken hit, and an empty list after it', '{id: 0, kind: "new"}\n[]'],
    ['a broken answer, and one without hits after it', '{"hits":[{"id":0 "kind":"new"}]}\n{"hits":[]}'],
    ['an empty list, and a broken hit after it', '[]\n{id: 0, kind: "new"}'],
    ['an empty list, and an answer that was cut off', '[]\n{"hits":[{"id":0,"ti'],
    ['an empty list where Gemini was stopped', '[]\n\n(model: m)\n[Gemini stopped early: SAFETY]'],
  ])('%s → bad_answer', async (_name, text) => {
    expect((await failure(gemini([said(text)]).ask())).reason).toBe('bad_answer')
  })
})

// Old readers that looked again at what they had already read took seconds here.
describe('a long text is read once', () => {
  test.each([
    ['open brackets', '['.repeat(500_000)],
    ['quotes that never close', '["\\'.repeat(100_000)],
    ['brackets and words', '[a {b '.repeat(80_000)],
  ])('%s', { timeout: 10_000 }, async (_name, text) => {
    expect((await failure(gemini([said(text)]).ask())).reason).toBe('bad_answer')
  })
})

describe('an event stream', () => {
  const event = (body: unknown) => `event: message\ndata: ${JSON.stringify(body)}\n\n`
  const other = event({ jsonrpc: '2.0', method: 'notifications/message', params: {} })
  const answer = event(result('{"hits":[{"title":"שלום"}]}'))
  const bytes = new TextEncoder().encode((other + ': ping\n\n' + answer).replaceAll('\n', '\r\n'))

  test.each([
    ['in one piece', [other + answer]],
    ['a byte at a time, with CRLF', Array.from(bytes, byte => Uint8Array.of(byte))],
    ['without a last empty line', [other + answer.trimEnd()]],
  ])('is read %s', async (_name, chunks) => {
    expect((await gemini([stream(chunks)]).ask()).raw).toEqual({ hits: [{ title: 'שלום' }] })
  })

  test('is left once the answer is in, though it stays open', async () => {
    const cancel = vi.fn()
    await gemini([stream([answer], { end: false, cancel })]).ask()
    expect(cancel).toHaveBeenCalled()
  })

  test('a request numbered 1 is not the answer', async () => {
    const ping = event({ jsonrpc: '2.0', id: 1, method: 'ping' })
    expect((await gemini([stream([ping, answer])]).ask()).raw).toEqual({ hits: [{ title: 'שלום' }] })
  })

  test('an error with id 1 is the answer', async () => {
    const error = event({ jsonrpc: '2.0', id: 1, error: { code: -1, message: 'quota' } })
    expect((await failure(gemini([stream([error], { end: false })]).ask())).reason).toBe('limit')
  })

  test('1 MB in small pieces with no empty line is read in no time', { timeout: 10_000 }, async () => {
    const chunks = Array.from({ length: 16_383 }, () => new Uint8Array(64).fill(97))
    expect((await failure(gemini([stream(chunks)]).ask())).reason).toBe('other')
  })

  test('without the answer → other', async () => {
    expect((await failure(gemini([stream([other])]).ask())).reason).toBe('other')
  })
})

test('more than 1 MB is not read', async () => {
  const cancel = vi.fn()
  const reply = stream([new Uint8Array(1024 * 1024), new Uint8Array(1)], { type: 'application/json', end: false, cancel })
  expect((await failure(gemini([reply]).ask())).reason).toBe('bad_answer')
  expect(cancel).toHaveBeenCalled()
})

describe('failures', () => {
  test.each<[string, Reply, string, number]>([
    ['rate limit text', failed('Rate limit reached'), 'limit', 1],
    ['quota text', failed('You exceeded your current quota'), 'limit', 1],
    ['RESOURCE_EXHAUSTED', failed('429 RESOURCE_EXHAUSTED'), 'limit', 1],
    ['HTTP 429', json({}, 429), 'limit', 1],
    ['429 in the text', failed('HTTP 429 Too Many Requests'), 'limit', 1],
    ['503 in the text', failed('503 Service Unavailable'), 'busy', 2],
    ['429 inside a longer number', failed('request 14290 failed'), 'other', 1],
    ['high demand', failed('This model is experiencing high demand'), 'busy', 2],
    ['overloaded', failed('The model is overloaded'), 'busy', 2],
    ['UNAVAILABLE', failed('503 UNAVAILABLE'), 'busy', 2],
    ['HTTP 503', json({}, 503), 'busy', 2],
    ['HTTP 401', json({}, 401), 'login', 1],
    ['HTTP 403', json({}, 403), 'login', 1],
    ['HTTP 404', json({}, 404), 'login', 1],
    ['HTTP 500', json({}, 500), 'other', 1],
    ['HTTP 500 that names a quota', json({ message: 'quota' }, 500), 'limit', 1],
    ['a JSON-RPC error about a quota', json({ jsonrpc: '2.0', id: 1, error: { code: -1, message: 'Quota exceeded' } }), 'limit', 1],
    ['another JSON-RPC error', json({ jsonrpc: '2.0', id: null, error: { code: -32600, message: url } }), 'other', 1],
    ['another tool error', failed(`could not reach ${url}`), 'other', 1],
    ['no result', json({ jsonrpc: '2.0', id: 1 }), 'other', 1],
    ['a page that is not JSON', stream([`<html>${url}</html>`], { type: 'text/html' }), 'other', 1],
    ['fetch failing', () => { throw new TypeError(`fetch failed: ${url}`, { cause: new Error(url) }) }, 'other', 1],
    ['fetch throwing a string', () => Promise.reject(url), 'other', 1],
    ['the body failing', () => new Response(new ReadableStream({ start: c => c.error(new Error(url)) })), 'other', 1],
  ])('%s → %s', async (_name, reply, reason, calls) => {
    const made = gemini([reply])
    expect((await failure(made.ask())).reason).toBe(reason)
    expect(made.calls).toHaveLength(calls)
  })

  test('with the real fetch, an address it cannot use stays out of the error', async () => {
    const engine = makeGemini({ url: 'relay-host/private-path/made-up-password', config, prompt: 'the instructions' })
    expect((await failure(engine.ask('the input', new AbortController().signal))).reason).toBe('other')
  })
})

describe('"high demand" is tried once more, if under 20 seconds have passed', () => {
  const busy = failed('high demand')

  test('at 5 seconds there is a second call', async () => {
    const made = gemini([busy, good], { seconds: 5 })
    expect((await made.ask()).raw).toEqual({ hits: [] })
    expect(made.calls).toHaveLength(2)
  })

  test.each([20, 21])('at %i seconds there is not', async seconds => {
    const made = gemini([busy, good], { seconds })
    expect((await failure(made.ask())).reason).toBe('busy')
    expect(made.calls).toHaveLength(1)
  })

  test('nor is there with `repeatBusy: false`', async () => {
    const made = gemini([busy, good], { seconds: 5, repeatBusy: false })
    expect((await failure(made.ask())).reason).toBe('busy')
    expect(made.calls).toHaveLength(1)
  })
})

describe('the time limit and the signal', () => {
  const hanging = stream(['{"jsonrpc"'], { type: 'application/json', end: false })
  const late = (reply: Reply, ms: number): Reply => () => new Promise(done => setTimeout(() => done(reply()), ms))

  test.each<[string, Reply[], number]>([
    ['no answer', [never], 1],
    ['a body that never ends', [hanging], 1],
    ['an error body that never ends', [stream(['x'], { status: 500, end: false })], 1],
    ['a second try that gets no answer', [late(failed('high demand'), 15_000), never], 2],
  ])('45 s: %s → timeout', async (_name, replies, calls) => {
    vi.useFakeTimers()
    const made = gemini(replies)
    let settled = false
    const error = failure(made.ask()).finally(() => { settled = true })
    await vi.advanceTimersByTimeAsync(44_999)
    expect(settled).toBe(false)
    await vi.advanceTimersByTimeAsync(1)
    expect((await error).reason).toBe('timeout')
    expect(made.calls).toHaveLength(calls)
    expect(made.calls[0]!.init.signal!.aborted).toBe(true)
    expect(vi.getTimerCount()).toBe(0)
  })

  test.each<[string, Reply]>([['before the answer', never], ['in the body', hanging]])(
    'aborted %s → other', async (_name, reply) => {
      const controller = new AbortController()
      const made = gemini([reply])
      const error = failure(made.ask(controller.signal))
      await new Promise(done => setImmediate(done))
      controller.abort(new Error(url))
      expect((await error).reason).toBe('other')
      expect(made.calls[0]!.init.signal!.aborted).toBe(true)
    })

  test('aborted before the call → nothing is sent', async () => {
    const made = gemini([good])
    expect((await failure(made.ask(AbortSignal.abort()))).reason).toBe('other')
    expect(made.calls).toHaveLength(0)
  })

  test('an answer that comes after the limit is dropped', async () => {
    vi.useFakeTimers()
    const cancel = vi.fn()
    const error = failure(gemini([late(stream([], { end: false, cancel }), 50_000)]).ask())
    await vi.advanceTimersByTimeAsync(50_000)
    expect((await error).reason).toBe('timeout')
    expect(cancel).toHaveBeenCalled()
  })

  test('pieces that are always ready do not hold the timer back', async () => {
    let pieces = 0
    const reply = () => new Response(new ReadableStream({
      pull(controller) {
        if (++pieces > 200_000) controller.close()
        else controller.enqueue(new Uint8Array(0))
      },
    }), { headers: { 'content-type': 'text/event-stream' } })
    const engine = makeGemini({
      url, config: { ...config, timeoutSeconds: 0.01 }, prompt: '', fetchImpl: async () => reply(),
    })
    expect((await failure(engine.ask('', new AbortController().signal))).reason).toBe('timeout')
  })

  test('nothing is left behind', async () => {
    vi.useFakeTimers()
    const { signal } = new AbortController()
    await gemini([good]).ask(signal)
    await failure(gemini([failed('high demand')]).ask(signal))
    expect(getEventListeners(signal, 'abort')).toEqual([])
    expect(vi.getTimerCount()).toBe(0)
  })
})
