import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { HOUR, israelDay, MINUTE, systemClock } from '../src/clock.ts'
import type { EmailRequest } from '../src/events.ts'
import { EngineError, type CallResult, type Engine, type JudgeConfig } from '../src/judge.ts'
import { Store, type By, type CallRow, type EngineErrorReason, type EngineName, type Post } from '../src/store.ts'
import { Workers } from '../src/workers.ts'

const SECOND = 1000
const NOW = Date.parse('2026-12-22T12:00:00Z')               // 14:00 in Israel
const LATE = Date.parse('2026-12-22T21:20:00Z')              // 23:20 in Israel, 40 minutes before midnight
const PHRASE = 'חשש לחדירת מחבלים'
const MISSILES = 'לפני זמן קצר שוגרו טילים מאיראן לעבר ישראל'
const NAMES = ['claude', 'gemini'] as const

const CONFIG: JudgeConfig = {
  claude: {
    dial: 50, middle: 45, model: 'c', effort: 'low', dailyCalls: 400, slowAfterCalls: 250, timeoutSeconds: 20, maxBudgetUsd: 1,
  },
  gemini: {
    dial: 50, middle: 60, model: 'g', effort: 'low', dailyCalls: 400, slowAfterCalls: 250, timeoutSeconds: 45,
    googleDailyLimit: null, maxOutputTokens: 2000,
  },
  openEventGapSeconds: 60, slowGapSeconds: 300,
}
const dials = (claude: number, gemini: number): JudgeConfig =>
  ({ ...CONFIG, claude: { ...CONFIG.claude, dial: claude }, gemini: { ...CONFIG.gemini, dial: gemini } })

interface Call {
  at: number; texts: string[]; input: { open_events: { event: string }[]; recent_alerts: { alert: string }[]; background: { text: string }[] }; signal: AbortSignal
  answer: (...hits: object[]) => void; give: (raw: unknown) => void; fail: (error: unknown) => void
}

// Each call waits until the test answers it, unless `reply` does. It ends when it's aborted, unless it's deaf.
class FakeEngine implements Engine {
  name: EngineName
  calls: Call[] = []
  reply: ((call: Call) => void) | undefined
  deaf = false
  constructor(name: EngineName) {
    this.name = name
  }
  ask(text: string, signal: AbortSignal): Promise<CallResult> {
    const { promise, resolve, reject } = Promise.withResolvers<CallResult>()
    const input = JSON.parse(text)
    const give = (raw: unknown) => resolve({ raw, tokensIn: 1000, tokensOut: 50 })
    const call: Call = {
      at: Date.now(), texts: input.posts.map((post: { text: string }) => post.text), input, signal,
      answer: (...hits) => give({ hits }), give, fail: reject,
    }
    this.calls.push(call)
    this.reply?.(call)
    if (!this.deaf) signal.addEventListener('abort', () => reject(new EngineError('other', 'the call was aborted')))
    return promise
  }
  get last(): Call { return this.calls.at(-1)! }
}

const hit = (id: number, change: object = {}) =>
  ({ id, kind: 'new', event: null, area: 'north', when: 'now', sure: 90, title: 'כותרת', official: false, ...change })
const nothing = (call: Call) => call.answer()
const failing = (reason: EngineErrorReason) => (call: Call) => call.fail(new EngineError(reason))

let store: Store
let claude: FakeEngine
let gemini: FakeEngine
let emails: EmailRequest[]
let capsTold: EngineName[]
let logged: [string, Record<string, unknown> | undefined][]
let count: number                                            // posts made so far
let workers: Workers
let queueEmail: (r: EmailRequest) => void

beforeEach(() => {
  vi.useFakeTimers({ now: NOW })
  store = new Store(':memory:')
  claude = new FakeEngine('claude')
  gemini = new FakeEngine('gemini')
  emails = []
  capsTold = []
  logged = []
  count = 0
  queueEmail = r => {
    store.insertEmail({ eventId: r.eventId, kind: r.kind, subject: r.title, html: '', text: '', createdAt: Date.now() })
    emails.push(r)
  }
})
afterEach(async () => {
  await Promise.all([workers.stop(), after(5 * SECOND)])
  expect(vi.getTimerCount()).toBe(0)
  vi.useRealTimers()
})

type Deps = ConstructorParameters<typeof Workers>[0]
function start(change: Partial<Deps> = {}, memory: Partial<Deps['memory']> = {}): Workers {
  workers = new Workers({
    store, clock: systemClock, config: CONFIG, engines: [claude, gemini], onCapReached: engine => { capsTold.push(engine) },
    log: (event, fields) => { logged.push([event, fields]) },
    memory: { store, now: () => Date.now(), queueEmail: r => queueEmail(r), onCap: () => {}, channelOf: source => source, ...memory },
    ...change,
  })
  workers.start()
  return workers
}

// The process is gone in the middle of whatever it did: nothing runs on, and nothing more is written.
async function crash(): Promise<void> {
  vi.clearAllTimers()
}

const after = (ms: number) => vi.advanceTimersByTimeAsync(ms)
const settle = () => after(0)

function save(text = `ירי ${count}`, age = 0, source = `s${count}`): Post {
  const post = { source, id: String(count++), at: Date.now() - age * MINUTE, text, url: 'https://t.me/x/1' }
  store.addPosts([{ post, queue: true }], Date.now())
  return post
}

// Posts that were just read, together.
async function read(...posts: (string | [text: string, age: number])[]): Promise<Post[]> {
  const saved = posts.map(post => typeof post === 'string' ? save(post) : save(...post))
  workers.kick()
  await settle()
  return saved
}

function logCalls(engine: EngineName, n: number, change: Partial<CallRow> = {}): void {
  for (let i = 0; i < n; i++)
    store.logCall({ engine, at: NOW - 2 * HOUR + i, ms: 1, error: null, posts: 1, tokensIn: 1, tokensOut: 1, test: false, ...change })
}

function openEvent(change: Partial<Parameters<Store['insertEvent']>[0]> = {}): number {
  return store.insertEvent({
    title: 'אירוע', area: 'north', openedAt: Date.now(), lastRelatedAt: Date.now(), waiting: false, closed: false,
    firstEmailAt: Date.now(), clearedAt: null, secondKind: null, ...change,
  })
}

const calls = (engine: EngineName) => store.callsSince(engine, 0)
const errors = (engine: EngineName) => calls(engine).map(call => call.error)
const queued = (engine: EngineName) => store.queued(engine).map(post => post.text)
const outcome = (by: By, post: Post) => store.answerFor(by, post)?.outcome
const stateOf = (engine: EngineName, post: Post) =>
  (store as any).db.prepare(`SELECT ${engine} AS state FROM posts WHERE id = ?`).get(post.id).state
const wordsEmails = () => emails.filter(email => email.by.includes('words'))

describe('queues', () => {
  test('the engines do not wait for each other', async () => {
    start()
    await read('ירי א')
    claude.last.answer(hit(0))
    await settle()
    expect(emails).toMatchObject([{ kind: 'first', by: ['claude'] }])
    await after(MINUTE - 1)
    await read('ירי ב')
    await after(1)
    expect(claude.calls.map(call => call.texts)).toEqual([['ירי א'], ['ירי ב']])
    expect(gemini.calls[0]!.texts).toEqual(['ירי א'])
    expect(queued('gemini')).toEqual(['ירי א', 'ירי ב'])
  })

  test('each engine has one call at a time, with up to 20 posts, oldest first', async () => {
    start()
    await read('ראשון')
    const posts = Array.from({ length: 25 }, (_, i): [string, number] => [`ירי ${i}`, i / 10])
    await read(...posts)
    expect(claude.calls).toHaveLength(1)
    claude.last.answer()
    await settle()
    const oldestFirst = posts.map(([text]) => text).reverse()
    expect(claude.calls).toHaveLength(2)
    expect(claude.last.texts).toEqual(oldestFirst.slice(0, 20))
    claude.last.answer()
    await settle()
    expect(claude.last.texts).toEqual(oldestFirst.slice(20))
    expect(gemini.calls).toHaveLength(1)
  })

  test('a batch holds posts from less than 10 minutes', async () => {
    start()
    await read(['ישן', 40], ['אחרי 9:59', 40 - 9.98], ['אחרי 10:00', 30], ['חדש', 0])
    claude.reply = nothing
    claude.last.answer()
    await settle()
    expect(claude.calls.map(call => call.texts)).toEqual([['ישן', 'אחרי 9:59'], ['אחרי 10:00'], ['חדש']])
  })

  test('posts over an hour old leave the queue unasked', async () => {
    const [old, just] = [save('ישן', 60.1), save('עוד לא', 60)]
    start()
    expect(claude.last.texts).toEqual(['עוד לא'])
    expect(NAMES.map(engine => stateOf(engine, old!))).toEqual(['expired', 'expired'])
    expect(stateOf('claude', just!)).toBe('queued')
  })

  test('a post that turned an hour old during a call is not asked about again', async () => {
    start()
    const [old] = await read(['כמעט שעה', 59.9], 'חדש')
    expect(claude.calls.map(call => call.texts)).toEqual([['כמעט שעה']])
    await after(10 * SECOND)
    claude.last.fail(new EngineError('timeout'))
    await settle()
    expect(claude.last.texts).toEqual(['חדש'])
    expect(stateOf('claude', old!)).toBe('expired')
  })

  test('open events and the background are read at the moment of the call', async () => {
    const earlier = [save('לפני 58 דקות', 58), save('לפני 62 דקות', 62)]
    for (const engine of NAMES) store.leaveQueue(engine, earlier, 'answered')
    start()
    await read('ירי א')
    await read('ירי ב')
    claude.last.answer(hit(0))
    await settle()
    gemini.last.answer()
    await after(MINUTE)
    expect(gemini.calls[0]!.input.open_events).toEqual([])
    expect(gemini.last.texts).toEqual(['ירי ב'])
    expect(gemini.last.input.open_events.map(event => event.event)).toEqual(['e1'])
    expect(gemini.calls[0]!.input.recent_alerts).toEqual([])
    expect(gemini.last.input.recent_alerts.map(alert => alert.alert)).toEqual(['a1'])
    expect(gemini.last.input.background.map(post => post.text)).toEqual(['לפני 58 דקות', 'ירי א'])
  })

  test('an engine whose dial is 0 or whose access is missing is never called', async () => {
    start({ config: dials(0, 50), engines: [claude] })
    const [old] = await read([PHRASE, 10], ['ירי', 59])
    await after(5 * MINUTE)
    expect(claude.calls).toEqual([])
    expect(workers.status('claude')).toEqual({ on: false, capped: false, lastOkAt: null, failingSince: null, reason: null })
    expect(workers.status('gemini').on).toBe(false)
    expect(workers.waitFor('gemini', [old!])).toBe(Infinity)
    // Its queue still empties, so that it can't grow for months.
    await read()
    expect(queued('claude')).toEqual([PHRASE])
  })
})

describe('waits', () => {
  test('waits a minute between calls while an event is open', async () => {
    claude.reply = nothing
    start()
    openEvent()
    await read('ירי א')
    expect(claude.calls).toHaveLength(1)
    await after(20 * SECOND)
    await read('ירי ב')
    expect(workers.waitFor('claude', [])).toBe(40 * SECOND)
    await after(40 * SECOND - 1)
    expect(claude.calls).toHaveLength(1)
    await after(1)
    expect(claude.last.texts).toEqual(['ירי ב'])
  })

  test('counts the minute from the start of the call', async () => {
    start()
    openEvent()
    await read('ירי א')
    await after(15 * SECOND)
    claude.last.answer()
    await read('ירי ב')
    await after(45 * SECOND - 1)
    expect(claude.calls).toHaveLength(1)
    await after(1)
    expect(claude.calls).toHaveLength(2)
  })

  test.each([
    ['waiting for a second channel', { waiting: true, firstEmailAt: null }],
    ['not sent', { firstEmailAt: null }],
    ['over for 12 hours', { lastRelatedAt: NOW - 12 * HOUR }],
  ])('an event that is %s does not slow anything', async (_, change) => {
    claude.reply = nothing
    start()
    openEvent(change)
    await read('ירי א')
    await read('ירי ב')
    expect(claude.calls).toHaveLength(2)
  })

  test('waits 5 minutes after 250 calls in a day', async () => {
    logCalls('claude', 249)
    claude.reply = gemini.reply = nothing
    start()
    await read('ירי א')
    await read('ירי ב')
    expect(claude.calls).toHaveLength(1)
    expect(gemini.calls).toHaveLength(2)
    await after(5 * MINUTE - 1)
    expect(claude.calls).toHaveLength(1)
    await after(1)
    expect(claude.last.texts).toEqual(['ירי ב'])
  })

  test('a post with an alarm phrase skips both waits', async () => {
    logCalls('claude', 250)
    claude.reply = nothing
    start()
    openEvent()
    await read('ירי א')
    await read('ירי ב')
    expect(claude.calls).toHaveLength(1)
    await read(`${PHRASE}, הוסר החשש`)                       // hasAlarmPhrase, although words alone wouldn't send
    expect(claude.calls).toHaveLength(2)
    expect(claude.last.texts).toEqual(['ירי ב', `${PHRASE}, הוסר החשש`])
  })

  test('an alarm phrase in a later batch hurries the batches before it', async () => {
    logCalls('claude', 250)
    claude.reply = nothing
    start()
    await read('ירי א')
    await read(['ירי ב', 20], [PHRASE, 0])
    expect(claude.calls.map(call => call.texts)).toEqual([['ירי א'], ['ירי ב'], [PHRASE]])
  })

  test('askNow skips both waits, once', async () => {
    logCalls('claude', 250)
    claude.reply = nothing
    start()
    openEvent()
    await read('ירי א')
    await read('ירי ב')
    claude.reply = undefined
    workers.askNow('claude')
    expect(claude.calls).toHaveLength(2)
    await read('ירי ג')
    claude.last.answer()
    await settle()
    expect(claude.calls).toHaveLength(2)
  })

  test('askNow is forgotten when nothing is queued, and kept during a call', async () => {
    logCalls('claude', 250)
    start()
    await read('ירי א')
    workers.askNow('claude')
    await read('ירי ב')
    claude.last.answer()
    await settle()
    expect(claude.last.texts).toEqual(['ירי ב'])
    claude.last.answer()
    await settle()
    workers.askNow('claude')
    await read('ירי ג')
    expect(claude.calls).toHaveLength(2)
  })

  test('an all-clear by one engine makes the other look at once', async () => {
    logCalls('gemini', 250)
    claude.reply = gemini.reply = nothing
    start()
    const id = openEvent()
    await read('ירי')
    claude.reply = call => call.answer(hit(0, { kind: 'cleared', event: `e${id}`, official: true }))
    const [clearing] = await read('הוסר החשש')
    await after(MINUTE - 1)
    expect([claude.calls.length, gemini.calls.length]).toEqual([1, 1])
    await after(1)
    expect(outcome('claude', clearing!)).toBe('waits_for_engine')
    expect(gemini.last.texts).toEqual(['הוסר החשש'])
  })

  test('a second try does not use up askNow', async () => {
    start()
    openEvent()
    await read('ירי א')
    await read('ירי ב')
    workers.askNow('claude')
    claude.last.fail(new EngineError('timeout'))
    await settle()
    claude.last.answer()
    await settle()
    expect(claude.calls.map(call => call.texts)).toEqual([['ירי א'], ['ירי א'], ['ירי ב']])
  })

  test('a clock that is set back an hour does not hold up the queue', async () => {
    claude.reply = nothing
    gemini.reply = failing('busy')
    start()
    await read('ירי א')
    openEvent()
    vi.setSystemTime(NOW - HOUR)
    await read('ירי ב')
    await after(5 * SECOND)
    expect(gemini.calls.map(call => call.texts)).toEqual([['ירי א'], ['ירי א']])
    await after(55 * SECOND)
    expect(claude.calls.map(call => call.texts)).toEqual([['ירי א'], ['ירי ב']])
    await after(5 * SECOND)
    expect(gemini.last.texts).toEqual(['ירי ב'])
  })

  test('the gap holds across a restart', async () => {
    claude.reply = nothing
    start()
    openEvent()
    await read('ירי א')
    await workers.stop()
    await after(20 * SECOND)
    start()
    await read('ירי ב')
    await after(40 * SECOND - 1)
    expect(claude.calls).toHaveLength(1)
    await after(1)
    expect(claude.calls).toHaveLength(2)
  })
})

describe('the cap', () => {
  test('stops at 400 calls until midnight in Israel, and says so once', async () => {
    vi.setSystemTime(LATE)
    const today = israelDay(LATE)
    logCalls('claude', 1, { at: today.start - 1 })            // yesterday's
    logCalls('claude', 200, { error: 'busy' })
    logCalls('claude', 198, { test: true })
    claude.reply = gemini.reply = nothing
    start()
    await read('ירי א')
    expect(workers.status('claude').capped).toBe(false)
    await read('ירי ב')
    expect(claude.calls).toHaveLength(1)                      // 399 calls, so it's slow by now
    expect(capsTold).toEqual([])
    await read(PHRASE)
    expect(claude.calls).toHaveLength(2)
    expect(capsTold).toEqual(['claude'])

    // Neither a phrase nor askNow gets past the cap, and neither does a test.
    await read(PHRASE)
    workers.askNow('claude')
    await workers.test('claude')
    await after(10 * MINUTE)
    const [late] = await read('ירי ג')
    expect(claude.calls).toHaveLength(2)
    expect(workers.status('claude').capped).toBe(true)
    expect(workers.waitFor('claude', [late!])).toBe(today.end - Date.now())
    await after(today.end - Date.now() - 1)
    expect(claude.calls).toHaveLength(2)
    await after(1)
    expect(claude.last.texts).toContain('ירי ג')
    expect(workers.status('claude').capped).toBe(false)
    expect(capsTold).toEqual(['claude'])
    expect(gemini.calls.length).toBeGreaterThan(3)
  })

  test.each(['login', 'limit'] as const)('calls that failed with %s use nothing, so they do not count', async reason => {
    logCalls('claude', 249)
    claude.reply = failing(reason)
    start()
    for (let i = 0; i < 400; i++) await read(`ירי ${i}`)
    expect(claude.calls).toHaveLength(400)                    // not slowed down either
    expect(workers.status('claude')).toMatchObject({ capped: false, reason })
    claude.reply = nothing
    await read('ירי אחרי התיקון')
    expect(claude.last.texts).toEqual(['ירי אחרי התיקון'])
    expect(workers.status('claude')).toMatchObject({ capped: false, failingSince: null })
    expect(capsTold).toEqual([])
    // That was the 250th call that counts.
    expect(workers.waitFor('claude', [])).toBe(5 * MINUTE)
  })

  test.each(['timeout', 'busy', 'bad_answer', 'other'] as const)('400 calls that failed with %s reach the cap', async error => {
    logCalls('claude', 400, { error })
    start()
    await read(PHRASE)
    expect(claude.calls).toEqual([])
    expect(workers.status('claude').capped).toBe(true)
    expect(capsTold).toEqual(['claude'])
  })

  test.each([
    ['crashes', crash],
    ['clean stops', () => workers.stop()],
  ])('400 %s in the middle of a call cap the engine, and the post is not lost', async (_, end) => {
    save(PHRASE)
    for (let i = 0; i < 400; i++) {
      start()
      await settle()
      await end()
    }
    expect(claude.calls).toHaveLength(400)
    expect(emails).toEqual([])
    start()
    await settle()
    expect(claude.calls).toHaveLength(400)
    expect(errors('claude')).toEqual(Array(400).fill('other'))
    expect(workers.status('claude').capped).toBe(true)
    expect(capsTold).toEqual(['claude', 'gemini'])
    expect(wordsEmails()).toHaveLength(1)
  })

  test('a finished call is counted once, whatever comes after it', async () => {
    claude.reply = nothing
    start()
    await read('ירי')
    await crash()
    start()
    await settle()
    await workers.stop()
    workers.start()
    await settle()
    expect(errors('claude')).toEqual([null])
  })

  test('a call that was cut off counts for the day it began', async () => {
    vi.setSystemTime(LATE)
    start()
    await read('ירי')
    await crash()
    const tomorrow = israelDay(LATE).end
    vi.setSystemTime(tomorrow + 10 * MINUTE)
    logCalls('claude', 399, { at: tomorrow })
    start()
    await settle()
    expect(store.callsSince('claude', 0).filter(call => call.at < tomorrow)).toEqual([
      { engine: 'claude', at: LATE, ms: 0, error: 'other', posts: 1, tokensIn: 0, tokensOut: 0, test: false },
    ])
    expect(claude.calls).toHaveLength(2)                      // the 400th of its day
  })

  test('a test call that was cut off counts too', async () => {
    start()
    void workers.test('claude')
    await workers.stop()
    start()
    expect(calls('claude')).toMatchObject([{ error: 'other', test: true }])
  })

  test('a call that was cut off stays noted until the log takes it', async () => {
    start()
    await read('ירי')
    await crash()
    const broken = vi.spyOn(store, 'getValue').mockImplementation(() => { throw new Error('database is locked') })
    start()
    broken.mockRestore()
    void workers.test('claude')
    await settle()
    expect(calls('claude')).toMatchObject([{ error: 'other', test: false }])
    expect(claude.last.texts).toEqual(['בדיקת מערכת: אין אירוע ביטחוני'])
  })

  test('after a call was cut off, the engine is failing until its next call ends, and the gap goes from its start', async () => {
    start()
    openEvent()
    await read('ירי')
    await crash()
    vi.setSystemTime(NOW + 10 * SECOND)
    start()
    expect(workers.status('claude')).toMatchObject({ failingSince: NOW, reason: 'other' })
    await after(50 * SECOND - 1)
    expect(claude.calls).toHaveLength(1)
    await after(1)
    expect(claude.calls).toHaveLength(2)
    claude.last.answer()
    await settle()
    expect(workers.status('claude')).toMatchObject({ failingSince: null, reason: null })
  })

  test('a call that was cut off uses up none of a post\'s two tries', async () => {
    const post = save('ירי')
    for (const end of [crash, () => workers.stop(), crash]) {
      start()
      await settle()
      await end()
    }
    start()
    claude.last.fail(new EngineError('timeout'))
    await settle()
    expect(stateOf('claude', post)).toBe('queued')
    expect(claude.calls).toHaveLength(5)
    claude.last.answer()
    await settle()
    expect(stateOf('claude', post)).toBe('answered')
  })

  test('a restart keeps the day\'s count, and does not say it again', async () => {
    logCalls('claude', 399)
    claude.reply = nothing
    start()
    await read(PHRASE)
    expect(capsTold).toEqual(['claude'])
    await workers.stop()
    start()
    await read(PHRASE)
    expect(claude.calls).toHaveLength(1)
    expect(capsTold).toEqual(['claude'])
  })

  test('a cap reached just before a crash is still told, but not for an engine that is off', async () => {
    logCalls('claude', 400)
    logCalls('gemini', 400)
    start({ config: dials(50, 0) })
    await settle()
    expect(capsTold).toEqual(['claude'])
  })

  test.each([
    ['throws', () => { throw new Error('no') }],
    ['rejects', async () => { throw new Error('no') }],
  ])('goes on when onCapReached %s', async (_, onCapReached) => {
    logCalls('claude', 400)
    gemini.reply = nothing
    start({ onCapReached })
    await read('ירי')
    expect(gemini.calls).toHaveLength(1)
    expect(logged).toMatchObject([['onCapReached failing', { engine: 'claude' }]])
  })

  test('a day of 25 hours has one cap', async () => {
    vi.setSystemTime(Date.parse('2026-10-25T21:30:00Z'))      // 23:30, on the day the clock went back
    logCalls('claude', 400, { at: Date.parse('2026-10-24T21:10:00Z') })
    claude.reply = nothing
    start()
    await read('ירי')
    await after(30 * MINUTE - 1)
    expect(claude.calls).toEqual([])
    await after(1)
    expect(claude.calls).toHaveLength(1)
  })

  test('no second try at the cap: the posts wait for midnight', async () => {
    vi.setSystemTime(LATE)
    logCalls('claude', 399)
    start()
    const [post] = await read('ירי')
    claude.last.fail(new EngineError('timeout'))
    await after(40 * MINUTE - 1)
    expect(claude.calls).toHaveLength(1)
    expect(stateOf('claude', post!)).toBe('queued')
    await after(1)
    expect(claude.calls).toHaveLength(2)
  })
})

describe('failures', () => {
  test.each(['timeout', 'bad_answer', 'other'] as const)('after %s a batch is tried once more at once, then marked failed', async reason => {
    start()
    const [post] = await read('ירי א')
    claude.last.fail(new EngineError(reason))
    await settle()
    await read('ירי ב')
    expect(claude.calls.map(call => call.texts)).toEqual([['ירי א'], ['ירי א']])
    expect(stateOf('claude', post!)).toBe('queued')
    claude.last.fail(new EngineError(reason))
    await settle()
    expect(stateOf('claude', post!)).toBe('failed')
    expect(claude.last.texts).toEqual(['ירי ב'])
    expect(errors('claude')).toEqual([reason, reason])
  })

  test('after busy it waits 5 seconds, and new posts are not mixed in', async () => {
    start()
    await read('ירי א')
    claude.last.fail(new EngineError('busy'))
    await read(PHRASE)
    await after(5 * SECOND - 1)
    expect(claude.calls).toHaveLength(1)
    await after(1)
    expect(claude.last.texts).toEqual(['ירי א'])
    claude.last.answer()
    await settle()
    expect(claude.last.texts).toEqual([PHRASE])
    expect(errors('claude')).toEqual(['busy', null])
  })

  test.each(['login', 'limit'] as const)('after %s it is not tried again', async reason => {
    claude.reply = failing(reason)
    start()
    const [post] = await read('ירי א')
    expect(stateOf('claude', post!)).toBe('failed')
    await read('ירי ב')                                       // and yet every new batch is asked about
    expect(claude.calls.map(call => call.texts)).toEqual([['ירי א'], ['ירי ב']])
  })

  test('an answer without a list of hits is a bad answer', async () => {
    claude.reply = call => call.give({ hits: 'none' })
    start()
    const [post] = await read('ירי')
    expect(errors('claude')).toEqual(['bad_answer', 'bad_answer'])
    expect(calls('claude')[0]).toMatchObject({ at: NOW, posts: 1, tokensIn: 1000, tokensOut: 50, test: false })
    expect(stateOf('claude', post!)).toBe('failed')
  })

  test('a broken entry is dropped and logged without the post, and the rest counts', async () => {
    claude.reply = call => call.answer(hit(0, { kind: 'סוד' }), hit(1))
    start()
    await read(['ירי סודי', 1], 'ירי')
    expect(emails).toHaveLength(1)
    expect(logged).toEqual([['answer entries dropped', { engine: 'claude', dropped: ['entry 0: unknown kind'] }]])
  })

  test('an answer that cannot be saved counts as a failed batch', async () => {
    queueEmail = () => { throw new Error('disk full') }
    claude.reply = call => call.answer(hit(0))
    gemini.reply = nothing
    start()
    const [post] = await read('ירי')
    expect(claude.calls).toHaveLength(2)
    expect(errors('claude')).toEqual(['other', 'other'])
    expect(stateOf('claude', post!)).toBe('failed')
    expect(store.answerFor('claude', post!)).toBeNull()
    expect(workers.status('claude').failingSince).toBe(NOW)
    expect(logged).toMatchObject([['engine failing', { engine: 'claude', error: new Error('disk full') }]])
  })

  test.each<[string, (call: Call) => void]>([
    ['an ordinary error', call => call.fail(new TypeError('x'))],
    ['nothing at all', call => call.fail(undefined)],
    ['an error thrown at once', () => { throw new RangeError('x') }],
  ])('%s from an engine does not end its loop', async (_, reply) => {
    claude.reply = reply
    start()
    await read('ירי א')
    claude.reply = nothing
    await read('ירי ב')
    expect(errors('claude')).toEqual(['other', 'other', null])
    expect(queued('claude')).toEqual([])
  })

  test('what an engine says about its failure is logged, once in 10 minutes for each message', async () => {
    const wrongPath = new EngineError('other', 'the program could not be started')
    claude.reply = call => call.fail(wrongPath)
    gemini.reply = call => call.fail(new EngineError('other', 'Gemini answered with HTTP 500'))
    start()
    await read('ירי א')
    await read('ירי ב')
    expect(logged).toEqual([
      ['engine failing', { engine: 'claude', error: wrongPath }],
      ['engine failing', { engine: 'gemini', error: new EngineError('other', 'Gemini answered with HTTP 500') }],
    ])
    gemini.reply = call => call.fail(new EngineError('login', 'Gemini answered with HTTP 401'))
    await read('ירי ג')
    expect(logged.slice(2)).toEqual([
      ['engine failing', { engine: 'gemini', error: new EngineError('login', 'Gemini answered with HTTP 401') }],
    ])
    await after(10 * MINUTE)
    await read('ירי ד')
    expect(logged).toHaveLength(5)
  })

  test.each([
    ['ends only when it is told to', false, 22],
    ['pays no heed to that either', true, 24],
  ])('a call that never ends, from an engine that %s, is given up and made again', async (_, deaf, seconds) => {
    claude.deaf = deaf
    start()
    const [post] = await read('ירי')
    await after(seconds * SECOND - 1)
    expect(claude.calls).toHaveLength(1)
    await after(1)
    expect(claude.calls).toHaveLength(2)
    expect(claude.calls[0]!.signal.aborted).toBe(true)
    expect(logged).toEqual([['engine failing', { engine: 'claude', error: new EngineError('timeout', 'the engine did not end its call') }]])
    expect(errors('claude')).toEqual(['timeout'])
    claude.last.answer()
    await settle()
    expect(stateOf('claude', post!)).toBe('answered')
  })

  test('a call is not repeated, and none is made, until it is in the log', async () => {
    claude.reply = gemini.reply = nothing
    start()
    const logCall = vi.spyOn(store, 'logCall').mockImplementation(() => { throw new Error('disk full') })
    await read('ירי א')
    await read(PHRASE)
    await workers.test('claude')
    await after(MINUTE)
    expect(claude.calls).toHaveLength(1)
    expect(calls('claude')).toEqual([])
    expect(logged.map(([event, fields]) => [event, fields?.engine])).toEqual([['store failing', 'claude'], ['store failing', 'gemini']])
    logCall.mockRestore()
    await after(5 * SECOND)
    expect(claude.calls).toHaveLength(2)
    expect(errors('claude')).toEqual([null, null])
  })

  test('no call is made before it is noted, and a batch keeps its second try', async () => {
    start()
    const setValue = store.setValue.bind(store)
    const broken = vi.spyOn(store, 'setValue').mockImplementation((key, value) => {
      if (value !== null) throw new Error('disk full')
      setValue(key, value)
    })
    await read('ירי א')
    await workers.test('claude')
    await after(MINUTE)
    expect(claude.calls).toEqual([])
    expect(logged.map(([event, fields]) => [event, fields?.engine])).toEqual([['store failing', 'claude'], ['store failing', 'gemini']])
    broken.mockRestore()
    await after(5 * SECOND)
    expect(claude.calls).toHaveLength(1)

    vi.spyOn(store, 'setValue').mockImplementationOnce(setValue).mockImplementationOnce(() => { throw new Error('disk full') })
    claude.last.fail(new EngineError('timeout'))
    await read('ירי ב')
    expect(claude.calls).toHaveLength(1)
    await after(5 * SECOND)
    expect(claude.last.texts).toEqual(['ירי א'])
    claude.last.fail(new EngineError('timeout'))
    await settle()
    expect(claude.last.texts).toEqual(['ירי ב'])
  })

  test('a count of tokens that the log cannot take does not hold up the engine', async () => {
    vi.spyOn(claude, 'ask').mockImplementation(async () => ({ raw: { hits: [] }, tokensIn: NaN, tokensOut: 1.5 }))
    start()
    await read('ירי א')
    await read('ירי ב')
    expect(errors('claude')).toEqual([null, null])
  })

  test.each(['queued', 'background'] as const)('the store failing for a while at %s delays the posts, and loses none', async name => {
    claude.reply = nothing
    start()
    const broken = vi.spyOn(store, name).mockImplementation(() => { throw new Error('database is locked') })
    await read('ירי')
    await after(20 * SECOND)
    expect(claude.calls).toEqual([])
    broken.mockRestore()
    await after(5 * SECOND)
    expect(claude.calls).toHaveLength(1)
    expect(errors('claude')).toEqual([null])
    expect(queued('claude')).toEqual([])
  })
})

describe('status', () => {
  test('follows the calls, and survives a restart', async () => {
    claude.reply = nothing
    start()
    await read('ירי א')
    expect(workers.status('claude')).toEqual({ on: true, capped: false, lastOkAt: NOW, failingSince: null, reason: null })
    await after(MINUTE)
    claude.reply = failing('limit')
    await read('ירי ב')
    await after(MINUTE)
    claude.reply = failing('login')
    await read('ירי ג')
    const failed = { on: true, capped: false, lastOkAt: NOW, failingSince: NOW + MINUTE, reason: 'login' }
    expect(workers.status('claude')).toEqual(failed)
    await workers.stop()
    start()
    expect(workers.status('claude')).toEqual(failed)
    claude.reply = nothing
    await read('ירי ד')
    expect(workers.status('claude')).toMatchObject({ lastOkAt: NOW + 2 * MINUTE, failingSince: null, reason: null })
  })

  // An all-clear waits 20 seconds for the other engine only while that one is available.
  async function clearedBy(): Promise<number> {
    const id = openEvent()
    claude.reply = call => call.answer(hit(0, { kind: 'cleared', event: `e${id}`, official: true }))
    const before = Date.now()
    await read('הוסר החשש')
    while (!emails.length) await after(SECOND)
    return Date.now() - before
  }

  test('an engine counts as available before its first call', async () => {
    start()
    expect(await clearedBy()).toBe(20 * SECOND)
  })

  test('an engine that is failing, off or at its cap is not available', async () => {
    gemini.reply = failing('login')
    start()
    await workers.test('gemini')
    expect(await clearedBy()).toBe(0)

    await workers.stop()
    emails = []
    start({ config: dials(50, 0) })
    await after(HOUR)
    expect(await clearedBy()).toBe(0)

    await workers.stop()
    emails = []
    logCalls('gemini', 400)
    logCalls('gemini', 1, { at: Date.now() })
    start()
    await after(HOUR)
    expect(await clearedBy()).toBe(0)
  })

  test('settleClears runs every second', async () => {
    const openEvents = vi.spyOn(store, 'openEvents')
    start({ config: dials(0, 0) })
    await settle()
    openEvents.mockClear()
    await after(10 * SECOND)
    expect(openEvents).toHaveBeenCalledTimes(10)
  })

  test('what fails every second is logged once in 10 minutes', async () => {
    vi.spyOn(store, 'openEvents').mockImplementation(() => { throw new Error('no') })
    start()
    await after(10 * MINUTE)
    expect(logged).toMatchObject([['event memory failing', { error: new Error('no') }]])
    await after(SECOND)
    expect(logged).toHaveLength(2)
  })

  test('a given onError gets those errors instead of the log', async () => {
    vi.spyOn(store, 'openEvents').mockImplementation(() => { throw new Error('no') })
    const onError = vi.fn()
    start({}, { onError })
    await after(MINUTE)
    expect(onError).toHaveBeenCalledTimes(1)
    expect(logged).toEqual([])
  })
})

describe('a test call', () => {
  test('is stored nowhere but in the call log', async () => {
    const earlier = save('ירי')
    for (const engine of NAMES) store.leaveQueue(engine, [earlier], 'answered')
    claude.reply = call => call.answer(hit(0))
    start()
    await workers.test('claude')
    expect(claude.last.texts).toEqual(['בדיקת מערכת: אין אירוע ביטחוני'])
    expect(claude.last.input.background).toEqual([])
    expect(calls('claude')).toMatchObject([{ at: NOW, error: null, posts: 1, test: true }])
    expect(emails).toEqual([])
    expect(store.hasSource('test')).toBe(false)
    expect(store.openEvents(NOW)).toEqual([])
  })

  test('shows a failure and a recovery, without a second try', async () => {
    claude.reply = failing('timeout')
    start()
    await workers.test('claude')
    expect(claude.calls).toHaveLength(1)
    expect(workers.status('claude')).toMatchObject({ failingSince: NOW, reason: 'timeout' })
    claude.reply = nothing
    await workers.test('claude')
    expect(workers.status('claude').failingSince).toBeNull()
  })

  test('does nothing during a call or when the engine is off, and posts wait for it to end', async () => {
    start({ engines: [claude] })
    await read('ירי א')
    await workers.test('claude')
    await workers.test('gemini')
    expect(claude.calls).toHaveLength(1)
    claude.last.answer()
    await settle()
    const testing = workers.test('claude')
    await read('ירי ב')
    expect(claude.calls).toHaveLength(2)
    claude.last.answer()
    await testing
    expect(claude.last.texts).toEqual(['ירי ב'])
  })
})

describe('words, when no engine can answer', () => {
  test.each<[string, () => Partial<Deps>]>([
    ['both failed', () => { claude.reply = failing('login'); gemini.reply = failing('limit'); return {} }],
    ['both are at their caps', () => { logCalls('claude', 400); logCalls('gemini', 400); return {} }],
    ['both are off', () => ({ config: dials(0, 0) })],
    ['one failed and the other has no access', () => { claude.reply = failing('other'); return { engines: [claude] } }],
  ])('%s: a phrase post sends at once, by words', async (_, prepare) => {
    start(prepare())
    const text = `${PHRASE} ביישוב בצפון, כוחות גדולים בדרך למקום ומסוקים באוויר`
    const [post] = await read(text)
    expect(emails).toEqual([
      { eventId: 1, kind: 'first', title: text.slice(0, 40).trim(), post, firstEmailAt: null, by: ['words'] },
    ])
    expect(store.answerFor('words', post!)).toMatchObject({ kind: 'new', area: 'unknown', when: 'now', sure: 100, official: false })
  })

  test('an engine that can still answer holds the words back', async () => {
    claude.reply = failing('login')
    start()
    await read(PHRASE)
    await after(10 * SECOND)
    expect(emails).toEqual([])
    gemini.last.fail(new EngineError('limit'))
    await settle()
    expect(wordsEmails()).toHaveLength(1)
  })

  test('nobody has answered a phrase post 45 seconds after it was read: words decide', async () => {
    claude.deaf = gemini.deaf = true
    start()
    const [post] = await read([PHRASE, 5])
    await after(44 * SECOND)
    expect(emails).toEqual([])
    await after(SECOND)
    expect(wordsEmails()).toHaveLength(1)
    // It stays queued, and a later answer about it sends nothing more.
    expect(queued('gemini')).toEqual([PHRASE])
    gemini.last.answer(hit(0))
    await settle()
    expect(outcome('gemini', post!)).toBeDefined()
    expect(emails).toHaveLength(1)
  })

  test('after a restart the 45 seconds start again', async () => {
    claude.deaf = gemini.deaf = true
    start()
    await read(PHRASE)
    await after(30 * SECOND)
    await Promise.all([workers.stop(), after(2 * SECOND)])
    workers.start()
    await after(44 * SECOND)
    expect(emails).toEqual([])
    await after(SECOND)
    expect(wordsEmails()).toHaveLength(1)
  })

  test.each([30 * SECOND, HOUR])('a clock that is set back %d ms does not hold up the words', async step => {
    claude.deaf = gemini.deaf = true
    start()
    await read(['ירי', 20], PHRASE)
    await after(10 * SECOND)
    vi.setSystemTime(Date.now() - step)
    await after(46 * SECOND)
    expect(wordsEmails()).toHaveLength(1)
  })

  test('a post both engines gave up on before a crash is still decided', async () => {
    const post = save(PHRASE, 5)
    for (const engine of NAMES) store.leaveQueue(engine, [post], 'failed')
    start()
    expect(wordsEmails()).toHaveLength(1)
  })

  test('five phrase posts in an outage make one email', async () => {
    start({ config: dials(0, 0) })
    await read(PHRASE, `${PHRASE} בצפון`)
    for (const minutes of [20, 20, 19]) {
      await after(minutes * MINUTE)
      await read(`${PHRASE} ${minutes}`)
    }
    expect(emails).toHaveLength(1)
    // The last of them is a minute old when the hour is over, and still doesn't send.
    await after(2 * MINUTE)
    expect(emails).toHaveLength(1)
    // An attack in the evening isn't silenced by one in the morning.
    await read(PHRASE)
    expect(wordsEmails()).toHaveLength(2)
  })

  test('a phrase post held back by the quiet hour is logged once, without its text', async () => {
    start({ config: dials(0, 0) })
    const [sent, held] = await read([PHRASE, 1], `${PHRASE} בצפון`)
    await after(MINUTE)
    const [heldToo] = await read(PHRASE)
    await after(MINUTE)
    expect(outcome('words', sent!)).toBe('email')
    expect(logged).toEqual([held!, heldToo!].map(post => ['words held back', { source: post.source, post: post.id }]))
  })

  test('a post that an engine can still answer is not logged as held back', async () => {
    start()
    openEvent()
    await read(PHRASE)
    await after(20 * SECOND)
    claude.last.answer()
    gemini.last.answer()
    await after(MINUTE)
    expect(logged).toEqual([])
  })

  test('an event that was not emailed does not silence the words', async () => {
    start({ config: dials(0, 0) })
    openEvent({ waiting: true, firstEmailAt: null })
    openEvent({ firstEmailAt: null })
    await read(PHRASE)
    expect(wordsEmails()).toHaveLength(1)
  })

  // What an engine says about one post while an operation is going on.
  async function startInOperation(): Promise<void> {
    claude.reply = call => call.answer(hit(0, { area: 'whole_country', planned: true }))
    gemini.reply = failing('login')
    start()
    await read('איראן משגרת טילים לעבר ישראל')
    claude.reply = failing('login')
  }

  test('missiles from Iran do not send by words during an operation that an engine called planned', async () => {
    await startInOperation()
    await after(11 * HOUR)
    const [post] = await read(MISSILES)
    await after(MINUTE)
    expect(emails).toEqual([])
    expect(logged).toContainEqual(['words held back', { source: post!.source, post: post!.id }])
    await after(HOUR)
    await read(MISSILES)
    expect(wordsEmails()).toHaveLength(1)
  })

  test.each([PHRASE, `${MISSILES}. ${PHRASE} ביישוב בצפון`])('another phrase still sends by words during an operation: %s', async text => {
    await startInOperation()
    await read(text)
    expect(wordsEmails()).toHaveLength(1)
  })

  test('an engine that answered "nothing" is respected', async () => {
    claude.reply = nothing
    gemini.reply = failing('login')
    start()
    const [post] = await read(PHRASE)
    await after(5 * MINUTE)
    expect(outcome('claude', post!)).toBe('none')
    expect(emails).toEqual([])
  })

  test.each<[string, string | [string, number]]>([
    ['without a phrase', 'ירי בצפון'],
    ['with a blocking word', `תרגיל: ${PHRASE}`],
    ['of 30 minutes', [PHRASE, 30]],
  ])('a post %s is not for the words', async (_, post) => {
    start({ config: dials(0, 0) })
    const [saved] = await read(post)
    await after(5 * MINUTE)
    expect(emails).toEqual([])
    expect(store.answerFor('words', saved!)).toBeNull()
  })

  test('one post that fails does not hold up the others, and is tried again', async () => {
    const works = queueEmail
    queueEmail = r => { if (r.post.text.endsWith('א')) throw new Error('no'); works(r) }
    start({ config: dials(0, 0) })
    await read([`${PHRASE} א`, 1])
    expect(emails).toEqual([])
    await read(`${PHRASE} ב`)
    expect(emails).toHaveLength(1)
    expect(logged).toMatchObject([['words failing', { error: new Error('no') }]])
    emails = []
    queueEmail = works
    await after(SECOND)
    expect(emails).toEqual([])                                // by now it's another report of an attack that was sent
  })
})

describe('starting and stopping', () => {
  test('start picks up what is still queued', async () => {
    save('ירי')
    start()
    expect(claude.last.texts).toEqual(['ירי'])
    expect(gemini.last.texts).toEqual(['ירי'])
  })

  test('stop aborts the calls and leaves the posts queued, and the calls are logged at the next start', async () => {
    start()
    await read('ירי א')
    await workers.stop()
    expect(vi.getTimerCount()).toBe(0)
    expect(claude.last.signal.aborted).toBe(true)
    expect(calls('claude')).toEqual([])
    expect(workers.status('claude').failingSince).toBeNull()
    await read(PHRASE)
    workers.askNow('claude')
    await workers.test('claude')
    await after(2 * MINUTE)
    expect(claude.calls).toHaveLength(1)
    expect(emails).toEqual([])
    expect(queued('claude')).toEqual(['ירי א', PHRASE])
    start()
    expect(claude.last.texts).toEqual(['ירי א', PHRASE])
    expect(calls('claude')).toMatchObject([{ at: NOW, error: 'other', posts: 1 }])
  })

  test('a start before the stop has ended counts the call once', async () => {
    start()
    await read('ירי')
    void workers.stop()
    workers.start()
    await settle()
    expect(errors('claude')).toEqual(['other'])
    expect(claude.calls).toHaveLength(2)
    claude.last.answer()
    void workers.stop()
    workers.start()
    await settle()
    expect(errors('claude')).toEqual(['other', null])
  })

  test('an answer that came just before the stop is kept', async () => {
    start()
    const [post] = await read('ירי')
    claude.last.answer(hit(0))
    await workers.stop()
    expect(emails).toHaveLength(1)
    expect(stateOf('claude', post!)).toBe('answered')
    expect(errors('claude')).toEqual([null])
  })

  test('stop ends in 2 seconds, also when an engine pays no heed', async () => {
    claude.deaf = true
    start()
    await read('ירי')
    let ended = false
    const stopping = workers.stop().then(() => { ended = true })
    await after(2 * SECOND - 1)
    expect(ended).toBe(false)
    await after(1)
    expect(ended).toBe(true)
    await stopping
    expect(calls('claude')).toEqual([])
  })

  test('stop in the same moment as a call ends leaves nothing behind', async () => {
    claude.reply = () => { throw new Error('x') }
    start()
    save('ירי')
    workers.kick()
    await workers.stop()
    expect(vi.getTimerCount()).toBe(0)
  })

  test('stop during the 5 seconds after busy leaves the posts queued', async () => {
    start()
    await read('ירי')
    claude.last.fail(new EngineError('busy'))
    await settle()
    await Promise.all([workers.stop(), after(1)])
    expect(vi.getTimerCount()).toBe(0)
    await after(MINUTE)
    expect(claude.calls).toHaveLength(1)
    expect(queued('claude')).toEqual(['ירי'])
  })

  test('starting twice runs one loop', async () => {
    start()
    workers.start()
    await read('ירי')
    expect(claude.calls).toHaveLength(1)
  })

  test('a long time leaves no timers or listeners behind', async () => {
    claude.reply = nothing
    gemini.reply = failing('busy')
    start()
    for (let i = 0; i < 100; i++) {
      await read(`ירי ${i}`)
      await after(11 * SECOND)
    }
    expect(vi.getTimerCount()).toBe(1)                        // the one-second tick
    expect(queued('gemini')).toEqual([])
  })
})
