import { appendFileSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { Archive, download, type Span } from '../replay/fetch.ts'
import { replay } from '../replay/run.ts'
import {
  eventsWithEmail, israelTime, middleFor, quietSames, readCases, silencedNews, suggestMiddle, twoFirstEmails, verdict,
  type Case, type Cases,
} from '../replay/score.ts'
import { Answers, onlyEngine, READ_MS, simulate, unpaced, type Run } from '../replay/simulate.ts'
import { HOUR, hhmm, MINUTE, systemClock } from '../src/clock.ts'
import { makeQueueEmail } from '../src/email.ts'
import { escapeHtml } from '../src/html.ts'
import { EngineError, type CallResult, type Engine, type JudgeConfig } from '../src/judge.ts'
import { Reader } from '../src/reader.ts'
import type { Source } from '../src/sources.ts'
import { Store, type EngineName, type Post } from '../src/store.ts'
import { Workers } from '../src/workers.ts'

const SECOND = 1000
const NOW = Date.parse('2026-12-22T12:00:00Z')               // 14:00 in Israel

let dir: string
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'replay-')) })
afterEach(() => {
  vi.useRealTimers()
  rmSync(dir, { recursive: true, force: true })
})

const source = (id: string, change: Partial<Source> = {}): Source =>
  ({ id, name: `channel ${id}`, kind: 'telegram', url: `https://t.me/s/${id}`, intervalSeconds: 15, ...change })

const markup = (post: Pick<Post, 'source' | 'id' | 'at' | 'text'>) =>
  `<div data-post="${post.source}/${post.id}"><div class="tgme_widget_message_text js-message_text">${escapeHtml(post.text)}</div>`
  + `<time datetime="${new Date(post.at).toISOString()}" class="time">00:00</time></div>`

describe('download', () => {
  const span = (from: number, to: number): Span => ({ from: NOW - from * HOUR, to: NOW - to * HOUR })

  let channels: Record<string, Post[]>
  let asked: { url: string; at: number }[]
  let time: number
  let broken: string | undefined                             // the page at this address fails

  // One post a minute, the last one a minute ago.
  const everyMinute = (id: string, count: number) => Array.from({ length: count }, (_, i): Post =>
    ({ source: id, id: String(i + 1), at: NOW - (count - i) * MINUTE, text: `פוסט ${i + 1}`, url: `https://t.me/${id}/${i + 1}` }))

  const fetchText = async (url: string) => {
    asked.push({ url, at: time })
    time += 300
    if (url === broken) throw new Error('HTTP 429')
    const [, id, before] = /\/s\/(\w+)(?:\?before=(\d+))?$/.exec(url)!
    return channels[id!]!.filter(post => !before || Number(post.id) < Number(before)).slice(-20).map(markup).join('')
  }

  async function run(spans: Span[], ...sources: Source[]): Promise<Archive> {
    const archive = new Archive(dir, sources)
    await download({
      archive, sources, spans, fetchText, clock: { now: () => time }, sleep: async ms => { time += ms }, print: () => {},
    })
    return new Archive(dir, sources)                         // read from the disk again
  }
  const ids = (posts: Post[]) => posts.map(post => Number(post.id))

  beforeEach(() => {
    channels = { a: everyMinute('a', 5000), b: everyMinute('b', 50) }
    asked = []
    time = NOW
    broken = undefined
  })

  test('gets the posts of a span, one page a second, and no page twice', async () => {
    const archive = await run([span(3, 0)], source('a'))
    expect(archive.posts(span(3, 0))).toEqual(channels.a!.slice(-180))
    expect(asked.length).toBeLessThan(12)
    expect(new Set(asked.map(({ url }) => url)).size).toBe(asked.length)
    expect(asked.slice(1).map(({ at }, i) => at - asked[i]!.at)).toEqual(asked.slice(1).map(() => SECOND))
  })

  test('finds a span far back without reading everything after it', async () => {
    const archive = await run([span(71, 70)], source('a'))
    expect(archive.posts(span(71, 70))).toEqual(channels.a!.slice(5000 - 71 * 60, 5000 - 70 * 60))
    expect(asked.length).toBeLessThan(20)
  })

  test('stops at the first error, and goes on from there the next time', async () => {
    broken = 'https://t.me/s/a?before=4921'
    await expect(run([span(4, 0)], source('a'))).rejects.toThrow('a: HTTP 429')
    const before = asked.map(({ url }) => url)
    expect(before.at(-1)).toBe(broken)
    expect(new Archive(dir, [source('a')]).missing(span(4, 0))).toEqual(['a'])

    broken = undefined
    asked = []
    const archive = await run([span(4, 0)], source('a'))
    expect(archive.posts(span(4, 0))).toHaveLength(240)
    expect(archive.missing(span(4, 0))).toEqual([])
    // The newest page is read again, for posts that came since.
    expect(asked.slice(1).filter(({ url }) => url !== broken && before.slice(0, -1).includes(url))).toEqual([])
  })

  test('a channel that began later has no posts there, and is not missing', async () => {
    const archive = await run([span(10, 5)], source('a'), source('b'))
    expect(archive.missing(span(10, 5))).toEqual([])
    expect(new Set(archive.posts().map(post => post.source))).toEqual(new Set(['a', 'b']))
    expect(archive.posts(span(10, 5)).every(post => post.source === 'a')).toBe(true)
  })

  test('a page without posts is an error, not the start of the channel, when the channel shows none at all', async () => {
    channels.a = []
    await expect(run([span(3, 0)], source('a'))).rejects.toThrow('a: No posts on the page')
  })

  test('a channel that stops showing posts halfway is an error too, and stays missing', async () => {
    const all = channels.a!
    Object.defineProperty(channels, 'a', { get: () => asked.length > 3 ? [] : all })
    await expect(run([span(3, 0)], source('a'))).rejects.toThrow('a: No posts on the page')
    const archive = new Archive(dir, [source('a')])
    expect(archive.missing(span(3, 0))).toEqual(['a'])
    expect(archive.posts()).toHaveLength(60)
  })

  test('what comes after the download is missing', async () => {
    const later = { from: NOW - HOUR, to: NOW + HOUR }
    const archive = await run([later], source('a'))
    expect(archive.missing(later)).toEqual(['a'])
    expect(archive.missing(span(1, 0))).toEqual([])
    channels.a!.push({ source: 'a', id: '5001', at: NOW + 30 * MINUTE, text: 'חדש', url: 'https://t.me/a/5001' })
    time = NOW + 2 * HOUR
    const again = await run([later], source('a'))
    expect(again.missing(later)).toEqual([])
    expect(ids(again.posts(later))).toEqual([...ids(channels.a!.slice(-61))])
  })

  test('gives the posts by time, each once, cut where the reader cuts them', async () => {
    channels.a = [{ source: 'a', id: '7', at: NOW - 5 * MINUTE, text: 'ירי בגבול ⭕ הצטרפו', url: 'https://t.me/a/7' },
      { source: 'a', id: '8', at: NOW - 4 * MINUTE, text: '⭕ הצטרפו', url: 'https://t.me/a/8' }]
    channels.b = [{ source: 'b', id: '3', at: NOW - 6 * MINUTE, text: 'ראשון', url: 'https://t.me/b/3' }]
    await run([span(1, 0)], source('a', { cut: ['⭕'] }), source('b'))
    channels.b![0]!.text = 'נערך מאז'                         // the saved answers are about the first text
    const archive = await run([span(2, 0)], source('a', { cut: ['⭕'] }), source('b'))
    expect(archive.posts().map(post => post.text)).toEqual(['ראשון', 'ירי בגבול'])
  })

  test('a record cut off by a crash spoils no other', async () => {
    await run([span(1, 0)], source('a'))
    appendFileSync(join(dir, 'posts', 'a.jsonl'), '\n{"before":12,"old')
    const archive = await run([span(3, 0.5)], source('a'))   // its first page is a new one
    expect(archive.posts(span(3, 0))).toHaveLength(180)
  })
})

// The simulation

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
const SOURCES = ['a', 'b', 'c'].map(id => source(id))
const FROM = NOW
const minute = (minutes: number) => FROM + minutes * MINUTE
// When a post of the first source is stored: its reads are 15 seconds apart, and each takes a moment.
const seen = (minutes: number) => FROM + Math.ceil(minutes * MINUTE / (15 * SECOND + READ_MS)) * (15 * SECOND + READ_MS) + READ_MS
const upTo = (minutes: number): Span => ({ from: FROM, to: minute(minutes) })

let posts: Post[]
beforeEach(() => { posts = [] })
function add(text: string, minutes: number, source = 'a'): Post {
  const at = FROM + Math.round(minutes * 60) * SECOND
  const post = { source, id: String(posts.length + 1), at, text, url: `https://t.me/${source}/${posts.length + 1}` }
  posts.push(post)
  return post
}

interface Asked { now: string; open_events: { event: string; title: string }[]; background: { text: string }[]; posts: { id: number; text: string }[] }
const hit = (id: number, change: object = {}) =>
  ({ id, kind: 'new', event: null, area: 'north', when: 'now', sure: 90, title: 'כותרת', official: false, ...change })

// The real time, which passes only when everything waits for it. Two calls at once overlap in it.
let elapsed: number
let waits: { until: number; end: () => void }[]
function passes(ms: number): Promise<void> {
  if (!waits.length) setImmediate(endFirstWait)
  return new Promise(end => { waits.push({ until: elapsed + ms, end }) })
}
function endFirstWait(): void {
  waits.sort((a, b) => a.until - b.until)
  const { until, end } = waits.shift()!
  elapsed = until
  end()
  if (waits.length) setImmediate(endFirstWait)
}

// An engine whose calls take this long. `judge` gives its hits for each post, or throws.
class FakeEngine implements Engine {
  name: EngineName
  ms: number
  inputs: string[] = []
  judge: (text: string, id: number, input: Asked) => object | undefined
  constructor(name: EngineName, judge: FakeEngine['judge'] = () => undefined, ms = 4000) {
    this.name = name
    this.judge = judge
    this.ms = ms
  }
  async ask(text: string): Promise<CallResult> {
    await passes(this.ms)
    return this.answer(text)
  }
  answer(text: string): CallResult {
    this.inputs.push(text)
    const input: Asked = JSON.parse(text)
    return { raw: { hits: input.posts.flatMap(post => this.judge(post.text, post.id, input) ?? []) }, tokensIn: 1000, tokensOut: 50 }
  }
  get asked(): Asked[] { return this.inputs.map(input => JSON.parse(input)) }
  get texts(): string[][] { return this.asked.map(input => input.posts.map(post => post.text)) }
}
const attack = (text: string, id: number) => text.includes('פיגוע') ? hit(id, { title: text }) : undefined

let slept: number[]
let claude: FakeEngine
let gemini: FakeEngine
beforeEach(() => {
  elapsed = 0
  waits = []
  slept = []
  claude = new FakeEngine('claude', attack)
  gemini = new FakeEngine('gemini', attack)
})

type AnswersDeps = ConstructorParameters<typeof Answers>[0]
const answers = (maxCalls = Infinity, change: Partial<AnswersDeps> = {}) => new Answers({
  path: join(dir, 'answers.jsonl'), config: CONFIG, instructions: { claude: 'judge', gemini: 'judge, JSON only' },
  engines: [claude, gemini], maxCalls, elapsed: () => elapsed, sleep: ms => { slept.push(ms); return passes(ms) }, ...change,
})
const run = (span: Span, given: Answers = answers(), config: JudgeConfig = CONFIG): Promise<Run> =>
  simulate({ posts, span, sources: SOURCES, config, ask: given.ask })

const sent = (run: Run) => run.emails.map(email => [email.kind, email.post.text, email.by.join('+')])

describe('simulated time', () => {
  test('an answer that took 30 s arrives 30 simulated seconds later', async () => {
    gemini.ms = 30_000
    const post = add('פיגוע', 5)
    const { emails } = await run(upTo(60), answers(), onlyEngine('gemini', CONFIG))
    expect(emails).toMatchObject([{ post, at: seen(5) + 30 * SECOND }])
  })

  test('a post is seen at the next read of its source, and the sources are read one second after another', async () => {
    const [a, c, late] = [add('ירי א', 0.25, 'a'), add('ירי ג', 0.25, 'c'), add('ירי א', 0.3, 'a')]
    const { answers: rows } = await run(upTo(60))
    const seenAt = (post: Post) => (rows.find(answer => answer.post.id === post.id)!.seenAt - FROM) / SECOND
    expect([a!, c!, late!].map(seenAt)).toEqual([16, 18, 31.5])
  })

  // Quiet times, bursts, posts that fail the word check, a slow engine, answers that can't be read, and every kind of
  // email.
  const kinds = new Set<string>()
  test.each([3, 8, 24])('gives the answers and emails of the live reader and workers, at the same times (%d)', async start => {
    const reports = ['ירי ליד הגבול', 'מזג האוויר', 'פיגוע בצפון', 'הודעת דובר', 'פצוע מירי', 'חשש לחדירת מחבלים', 'הוסר החשש']
    let seed = start
    const random = () => (seed = seed * 48271 % 2147483647) / 2147483647
    for (let at = 1; at < 75; at += random() < 0.3 ? random() * 12 : random() * 1.5)
      add(`${reports[Math.floor(random() * reports.length)]} ${posts.length}`, at, 'abc'[Math.floor(random() * 3)])
    const judge = (name: EngineName) => (text: string, id: number, input: Asked) => {
      const event = input.open_events.at(-1)?.event ?? null
      const sure = 30 + (text.length * 7 + id * 13 + name.length) % 70
      if (/חדירת.*[0-4]$/.test(text) || (name === 'gemini' && text.endsWith('5'))) throw new EngineError('bad_answer')
      if (text.includes('הוסר')) return event ? hit(id, { kind: 'cleared', event, official: text.endsWith('1') }) : undefined
      if (text.includes('פיגוע') || text.includes('חדירת')) return hit(id, { sure, area: id % 2 ? 'north' : 'west_bank', title: text })
      if (text.includes('פצוע')) return hit(id, { kind: event ? 'bigger' : 'new', event, sure, official: text.endsWith('2') })
    }
    claude = new FakeEngine('claude', judge('claude'), 4137)
    gemini = new FakeEngine('gemini', judge('gemini'), 38_211)
    const simulated = await run(upTo(75))

    // The live parts, on vitest's timers. Their page always holds an old post, because an empty page is an error.
    vi.useFakeTimers({ now: FROM })
    const store = new Store(':memory:')
    const emails: Pick<Run['emails'][number], 'at' | 'kind' | 'post' | 'by'>[] = []
    const later = (engine: FakeEngine): Engine => ({
      name: engine.name,
      ask: input => new Promise((resolve, reject) => setTimeout(() => {
        try { resolve(engine.answer(input)) } catch (error) { reject(error) }
      }, engine.ms)),
    })
    const queue = makeQueueEmail(store, SOURCES, systemClock)
    const workers = new Workers({
      store, clock: systemClock, config: CONFIG, engines: [later(claude), later(gemini)], onCapReached: () => {},
      memory: {
        store, now: () => Date.now(), onCap: () => {},
        queueEmail: request => { queue(request); emails.push({ ...request, at: Date.now() }) },
      },
    })
    const page = (id: string) => [
      { source: id, id: '0', at: FROM - 5 * HOUR, text: 'ישן' }, ...posts.filter(post => post.source === id && post.at <= Date.now()),
    ].slice(-20).map(markup).join('')
    const reader = new Reader({
      store, sources: SOURCES, clock: systemClock, onNew: () => workers.kick(),
      fetchText: async url => {
        const html = page(url.split('/s/')[1]![0]!)
        await new Promise(resolve => setTimeout(resolve, READ_MS))
        return html
      },
    })
    reader.start()
    workers.start()
    await vi.advanceTimersByTimeAsync(135 * MINUTE)
    reader.stop()
    await workers.stop()

    const plain = ({ at, kind, post, by }: (typeof emails)[number]) => ({ at, kind, post, by })
    expect(simulated.emails.map(plain)).toEqual(emails.map(plain))
    expect(simulated.answers).toEqual(store.answersBetween(FROM, Infinity))
    expect(simulated.answers.length).toBeGreaterThan(25)
    for (const { kind, by } of emails) kinds.add(kind).add(by.join('+'))
  }, 30_000)

  test('those runs had every kind of email', () => {
    expect([...kinds]).toEqual(expect.arrayContaining(['first', 'bigger', 'cleared', 'claude', 'gemini', 'words', 'claude+gemini']))
  })

  test('the hour before the span is background: not asked about, and no alert', async () => {
    add('חדירת מחבלים לפני החלון', -20)
    add('ירי לפני שעתיים', -120)
    add('ירי', 1)
    const { emails } = await run(upTo(60))
    expect(emails).toEqual([])
    expect(claude.texts).toEqual([['ירי']])
    expect(claude.asked[0]!.background.map(post => post.text)).toEqual(['חדירת מחבלים לפני החלון'])
  })

  test('an all-clear waits 20 seconds for an engine that is still busy, not until it answers', async () => {
    add('פיגוע', 1)
    add('הוסר החשש', 10)
    claude.judge = gemini.judge = (text, id, input) => text === 'הוסר החשש'
      ? hit(id, { kind: 'cleared', event: input.open_events[0]!.event, official: true }) : attack(text, id)
    gemini.ms = 40 * SECOND
    const { emails } = await run(upTo(20))
    expect(emails.map(email => [email.kind, email.by])).toEqual([['first', ['claude']], ['cleared', ['claude']]])
    const waited = emails[1]!.at - (seen(10) + claude.ms)
    expect(waited).toBeGreaterThanOrEqual(20 * SECOND)
    expect(waited).toBeLessThanOrEqual(21 * SECOND)
  })

  test('without pacing, a batch still holds at most 10 minutes and 20 posts', async () => {
    for (let i = 0; i < 25; i++) add(`ירי ${i}`, 10.1 + i / 5)
    add('ירי אחרון', 19.9)
    add('ירי הבא', 20.1)
    const config = unpaced(CONFIG)
    await simulate({
      posts, span: upTo(60), sources: SOURCES, config, groupMinutes: 10, ask: given.ask,
    })
    expect(claude.texts.map(texts => texts.length)).toEqual([20, 6, 1])
    expect(claude.asked.map(input => input.now.slice(-5))).toEqual([20, 20, 30].map(minutes => hhmm(minute(minutes))))
  })
  let given: Answers
  beforeEach(() => { given = answers() })

  test('a fault in the event memory or the store ends the run', async () => {
    add('פיגוע', 5)
    const broken = [{ ...SOURCES[0]!, get name(): string { throw new Error('no name') } }, ...SOURCES.slice(1)]
    await expect(simulate({
      posts, span: upTo(60), sources: broken, config: CONFIG, ask: given.ask,
    })).rejects.toThrow('no name')
  })
})

describe('calls', () => {
  const sixCalls = () => { for (let i = 0; i < 6; i++) add(`ירי ${i}`, 5 + i * 20) }

  test('a stopped run continues without repeating a call', async () => {
    sixCalls()
    const first = await run(upTo(130), answers(3), onlyEngine('claude', CONFIG))
    expect(first.stopped).toMatchObject({ at: seen(65), why: expect.stringContaining('made its 3 new calls') })
    const second = await run(upTo(130), answers(3), onlyEngine('claude', CONFIG))
    expect(second.stopped).toBeNull()
    expect(claude.inputs).toHaveLength(6)
    expect(new Set(claude.inputs).size).toBe(6)
    expect(gemini.inputs).toEqual([])
  })

  test('without permission nothing is asked, and the reason is clear', async () => {
    sixCalls()
    const { stopped, emails } = await run(upTo(130), answers(0))
    expect(stopped).toMatchObject({ at: seen(5), why: expect.stringContaining('--max-calls') })
    expect(emails).toEqual([])
    expect([...claude.inputs, ...gemini.inputs]).toEqual([])
  })

  test('an engine that is not set up stops the run, unless the answers are saved', async () => {
    sixCalls()
    expect((await run(upTo(130), answers(9, { engines: [claude] }))).stopped?.why).toMatch(/Gemini.*GEMINI_MCP_URL/)
    await run(upTo(130))
    expect((await run(upTo(130), answers(0, { engines: [] }))).stopped).toBeNull()
  })

  test('a run with another dial uses the saved answers', async () => {
    add('פיגוע', 5)
    claude.judge = (_, id) => hit(id, { sure: 50 })
    gemini.judge = () => undefined
    const dial = (claude: number): JudgeConfig => ({ ...CONFIG, claude: { ...CONFIG.claude, dial: claude } })
    expect((await run(upTo(60), answers(), dial(50))).emails).toHaveLength(1)
    expect((await run(upTo(60), answers(0), dial(20)))).toMatchObject({ emails: [], stopped: null })
    expect(claude.inputs).toHaveLength(1)
  })

  test('another model, effort or instruction asks again', async () => {
    add('ירי', 5)
    const only = onlyEngine('claude', CONFIG)
    await run(upTo(60), answers(), only)
    for (const change of [{ model: 'c2' }, { effort: 'high' }])
      await run(upTo(60), answers(Infinity, { config: { ...CONFIG, claude: { ...CONFIG.claude, ...change } } }), only)
    await run(upTo(60), answers(Infinity, { instructions: { claude: 'other', gemini: '' } }), only)
    expect(claude.inputs).toHaveLength(4)
  })

  test('a failed call counts, is not saved, and is tried again after a pause', async () => {
    add('ירי', 5)
    let failures = 2
    claude.judge = () => { if (failures-- > 0) throw new EngineError('busy') }
    const given = answers(4)
    const { stopped, answers: rows } = await run(upTo(60), given, onlyEngine('claude', CONFIG))
    expect(stopped).toBeNull()
    expect(given.made).toEqual({ claude: 3, gemini: 0 })
    expect(slept).toEqual([5 * SECOND, 15 * SECOND])
    // The time of the call that worked.
    expect(rows).toMatchObject([{ row: { askedAt: seen(5), answeredAt: seen(5) + 4 * SECOND } }])
  })

  test('failed calls never go past the limit, and an engine that goes on failing ends the run', async () => {
    add('ירי', 5)
    claude.judge = () => { throw new EngineError('timeout') }
    const few = answers(3)
    expect((await run(upTo(60), few, onlyEngine('claude', CONFIG))).stopped?.why).toContain('made its 3 new calls')
    expect(few.made.claude).toBe(3)
    const many = answers(50)
    expect((await run(upTo(60), many, onlyEngine('claude', CONFIG))).stopped?.why).toMatch(/Claude.*timeout/)
    expect(many.made.claude).toBe(5)
    claude.judge = () => undefined
    expect((await run(upTo(60), answers(1), onlyEngine('claude', CONFIG))).stopped).toBeNull()
  })

  test.each(['login', 'limit'] as const)('after "%s" the engine is not asked again', async reason => {
    sixCalls()
    claude.judge = () => { throw new EngineError(reason) }
    const given = answers()
    for (let i = 0; i < 2; i++)
      expect((await run(upTo(130), given, onlyEngine('claude', CONFIG))).stopped?.why).toContain(reason)
    expect(claude.inputs).toHaveLength(1)
  })

  test('an answer that can not be read twice is skipped like the live service does, and not asked again', async () => {
    add('פיגוע שובר', 5)
    add('פיגוע', 30)
    claude.answer = function (input) {
      const result = FakeEngine.prototype.answer.call(this, input)
      return input.includes('שובר"') && !input.includes('background":[{') ? { ...result, raw: 'nonsense' } : result
    }
    const first = await run(upTo(60), answers(), onlyEngine('claude', CONFIG))
    expect(sent(first)).toEqual([['first', 'פיגוע', 'claude']])
    expect(claude.inputs).toHaveLength(3)
    expect((await run(upTo(60), answers(0), onlyEngine('claude', CONFIG)))).toMatchObject({ stopped: null, unreadable: 1 })
  })
})

// The score

describe('score', () => {
  const window = upTo(60)
  const mustSend: Case = { name: 'x', window, first: { from: minute(10), to: minute(15) } }
  const mustNot: Case = { name: 'y', window }
  const alone = onlyEngine('claude', CONFIG)

  test.each([[9.9, 'fail'], [10, 'pass'], [14.9, 'pass'], [15, 'fail']])(
    'an email on the first or the next related post passes; a later or earlier one fails (minute %d: %s)', async (at, result) => {
      add('ירי', 3)
      add('פיגוע', at)
      expect(verdict(mustSend, await run(window, answers(), alone))).toBe(result)
      expect(result).toBe(verdict(mustSend, { ...await run(window, answers(), alone), stopped: { at: 0, why: '' } }))
    })

  test('no email fails a must-send, and passes a must-not', async () => {
    add('ירי', 12)
    const quiet = await run(window)
    expect([verdict(mustSend, quiet), verdict(mustNot, quiet)]).toEqual(['fail', 'pass'])
    const half = { ...quiet, stopped: { at: minute(12), why: '' } }
    expect([verdict(mustSend, half), verdict(mustNot, half)]).toEqual(['unfinished', 'unfinished'])
  })

  test('any email in a must-not window fails it, whatever it is about', async () => {
    add('חדירת מחבלים', 59.9)
    const byWords = await run(window, answers(Infinity, { engines: [] }), {
      ...CONFIG, claude: { ...CONFIG.claude, dial: 0 }, gemini: { ...CONFIG.gemini, dial: 0 },
    })
    expect(sent(byWords)).toEqual([['first', 'חדירת מחבלים', 'words']])
    expect(verdict(mustNot, byWords)).toBe('fail')
  })

  test('the three scores come from three separate memories', async () => {
    add('פיגוע רק קלוד', 5)
    add('פיגוע', 30)
    gemini.judge = (text, id) => text.includes('קלוד') ? undefined : hit(id, { title: text })
    const given = answers()
    const [both, onlyClaude, onlyGemini] = [
      await run(window, given), await run(window, given, onlyEngine('claude', CONFIG)), await run(window, given, onlyEngine('gemini', CONFIG)),
    ]
    expect(sent(both!)).toEqual([['first', 'פיגוע רק קלוד', 'claude']])
    expect(sent(onlyClaude!)).toEqual([['first', 'פיגוע רק קלוד', 'claude']])
    expect(sent(onlyGemini!)).toEqual([['first', 'פיגוע', 'gemini']])
  })

  test('the total counts events with an email from 1 Nov to 22 Dec', async () => {
    const at = (text: string) => (israelTime(text) - FROM) / MINUTE
    add('פיגוע מוקדם', at('2026-10-31 23:59'))
    add('פיגוע ראשון', at('2026-11-01 00:01'))
    add('הוסר החשש', at('2026-11-01 00:20'))
    add('ירי', at('2026-12-01 00:00'))
    add('פיגוע אחרון', at('2026-12-22 23:59'))
    add('פיגוע מאוחר', at('2026-12-23 00:00'))
    claude.judge = (text, id, input) => text.includes('הוסר')
      ? hit(id, { kind: 'cleared', event: input.open_events[0]!.event, official: true }) : attack(text, id)
    const { full } = readCases(CASES)
    const whole = await run(full, answers(), alone)
    expect(sent(whole).map(([kind, text]) => [kind, text])).toEqual(
      [['first', 'פיגוע ראשון'], ['cleared', 'הוסר החשש'], ['first', 'פיגוע אחרון']])
    expect(eventsWithEmail(whole)).toBe(2)
  })

  test('suggests a middle halfway between the lowest must-send and the highest must-not score', () => {
    expect(suggestMiddle([90, 55, 70], [0, 35, 10])).toBe(45)
    expect(suggestMiddle([55], [54])).toBe(55)
    expect(suggestMiddle([35, 90], [55])).toBeNull()
    expect(suggestMiddle([50], [50])).toBeNull()
    expect(suggestMiddle([12], [0])).toBe(10)                // the lowest middle that the settings take
    expect(suggestMiddle([8], [0])).toBeNull()
    expect(suggestMiddle([], [35])).toBeNull()
  })

  test('takes the scores from what each engine said alone, and leaves out what is not finished', async () => {
    add('פיגוע מוקדם', 5)
    add('פיגוע', 12)
    add('פיגוע ב', 14)
    const sures: Record<string, object> = {
      'פיגוע מוקדם': { sure: 30 }, 'פיגוע': { sure: 55 }, 'פיגוע ב': { sure: 80, when: 'unclear' },
    }
    claude.judge = (text, id) => hit(id, sures[text])
    const send = await run(window, answers(), alone)
    posts = []
    add('פיגוע ישן', 20)
    claude.judge = (_, id) => hit(id, { sure: 35 })
    const not = await run(window, answers(), alone)
    const stopped = { ...send, stopped: { at: 0, why: '' } }
    expect(middleFor([{ of: mustSend, run: send }, { of: mustNot, run: not }, { of: { name: 'z', window }, run: stopped }])).toEqual({
      mustSend: [{ name: 'x', sure: 55 }], mustNot: [{ name: 'x before 14:10', sure: 30 }, { name: 'y', sure: 35 }], suggested: 45,
    })
  })

  // What the event memory's reviews left to the replay.

  test('finds a sure "same" about an alerted event that had been quiet for an hour', async () => {
    add('פיגוע', 5)
    add('ירי המשך', 20)
    const late = add('ירי אחרי שעה', 85)
    add('ירי מיד אחריו', 86, 'b')
    add('ירי לא בטוח', 200)
    const same = (_: string, id: number, input: Asked) => {
      const { text } = input.posts[id]!
      return attack(text, id) ?? hit(id, { kind: 'same', event: input.open_events[0]?.event, sure: text.includes('לא בטוח') ? 40 : 80 })
    }
    claude.judge = gemini.judge = same
    const found = await run(upTo(300))
    expect(sent(found)).toHaveLength(1)
    expect(quietSames(found, CONFIG)).toEqual([late])
  })

  test('finds a sure "new" that the other engine\'s "same" kept silent', async () => {
    add('פיגוע', 5)
    const other = add('ירי שקט', 90)
    const news = add('ירי חדש', 100, 'b')
    claude.judge = (text, id, input) => attack(text, id)
      ?? (text === other.text ? hit(id, { kind: 'same', event: input.open_events[0]?.event }) : undefined)
    gemini.judge = (text, id) => attack(text, id) ?? (text === news.text ? hit(id, { title: text }) : undefined)
    const found = await run(upTo(300))
    expect(sent(found)).toHaveLength(1)
    expect(silencedNews(found, CONFIG)).toEqual([news])
    const second = { ...found.emails[0]!, kind: 'bigger' as const, post: news }
    expect(silencedNews({ ...found, emails: [...found.emails, second] }, CONFIG)).toEqual([])
    // An engine that saw the other post too knew what it was doing.
    const { judge } = gemini
    gemini.judge = (text, id, input) => text === other.text ? claude.judge(text, id, input) : judge(text, id, input)
    const knowing = await run(upTo(300), answers(Infinity, { path: join(dir, 'knowing.jsonl') }))
    expect(knowing.answers.filter(({ row, post }) => row.kind === 'same' && post.id === other.id)).toHaveLength(2)
    expect(silencedNews(knowing, CONFIG)).toEqual([])
    gemini.judge = judge
    // Without the `same`, it would have been an alert.
    claude.judge = attack
    expect(sent(await run(upTo(300), answers(Infinity, { path: join(dir, 'other.jsonl') })))).toHaveLength(2)
  })

  test('finds two first emails within an hour', async () => {
    const first = add('פיגוע', 5)
    add('פיגוע בדרום', 40, 'b')
    add('פיגוע במרכז', 170, 'c')
    claude.judge = (text, id) => attack(text, id) && hit(id, { area: text.includes('דרום') ? 'gaza_border' : 'north' })
    const found = await run(upTo(300), answers(), alone)
    expect(sent(found)).toHaveLength(3)
    expect(twoFirstEmails(found).map(pair => pair.map(email => [email.post.text, email.report!.area]))).toEqual(
      [[[first.text, 'north'], ['פיגוע בדרום', 'gaza_border']]])
  })
})

const CASES = fileURLToPath(new URL('../replay/cases.json', import.meta.url))

describe('cases', () => {
  test('times are Israel time, on both sides of the clock changes', () => {
    expect(new Date(israelTime('2026-10-24 12:00')).toISOString()).toBe('2026-10-24T09:00:00.000Z')
    expect(new Date(israelTime('2026-10-25 12:00')).toISOString()).toBe('2026-10-25T10:00:00.000Z')
    expect(() => israelTime('2026-03-27 02:30')).toThrow('2026-03-27 02:30')           // skipped by the clock
    expect(() => israelTime('soon')).toThrow('soon')
  })

  test('the file has the cases of the plan', () => {
    const { full, cases, toPrint } = readCases(CASES)
    expect(toPrint.map(one => one.name)).toEqual(['tekoa-all-clear', 'syria-all-clear', 'hebron-gunman', 'ramla', 'givat-ronen'])
    expect(cases.filter(one => one.first).map(one => one.name)).toEqual(
      ['oct7', 'jordan', 'hebron', 'tekoa', 'golan', 'syria', 'qalqilya', 'mitzpe-dani'])
    expect(cases.filter(one => !one.first)).toHaveLength(13)
    expect([full.from, full.to].map(at => new Date(at).toISOString())).toEqual(['2026-10-31T22:00:00.000Z', '2026-12-22T22:00:00.000Z'])
    // 07:05 means the whole minute.
    expect(cases[0]!.first).toEqual({ from: Date.parse('2023-10-07T04:03:00Z'), to: Date.parse('2023-10-07T04:06:00Z') })
  })
})

describe('the command', () => {
  const window = upTo(60)
  let cases: Cases
  let printed: string[]
  let enginesMade: number
  let interrupt: () => void
  beforeEach(() => {
    printed = []
    enginesMade = 0
    cases = {
      full: { from: minute(-1440), to: minute(1440) }, toPrint: [],
      cases: [{ name: 'golan', window, first: { from: minute(5), to: minute(10) } }, { name: 'drill', window: { from: minute(120), to: minute(180) } }],
    }
    add('פיגוע', 6)
    add('ירי', 130, 'b')
  })

  // The posts, as if they had been downloaded for the full span.
  function save(): void {
    const archive = new Archive(dir, SOURCES)
    for (const { id } of SOURCES) {
      archive.addPage(id, { before: 99, oldest: 1, oldestAt: FROM - 48 * HOUR, newestAt: minute(1500), posts: posts.filter(post => post.source === id) })
      archive.addDone(id, { from: cases.full.from - HOUR, to: cases.full.to })
    }
  }
  const command = (...args: string[]) => replay(args, {
    dir, sources: SOURCES, config: CONFIG, cases, instructions: { claude: '', gemini: '' }, print: line => { printed.push(line) },
    makeEngines: () => { enginesMade++; return [claude, gemini] }, onInterrupt: run => { interrupt = run }, clock: { now: () => minute(2000) }, sleep: passes,
    fetchText: async url => url.includes('before') ? '' : markup({ source: url.at(-1)!, id: '900', at: minute(1), text: 'ירי' }),
  })
  const text = () => printed.join('\n')

  test('a window without downloaded posts is missing, not passed', async () => {
    expect(await command('cases')).toBe(false)
    expect(text()).toMatch(/drill: MISSING.*a, b, c/)
    printed = []
    await command('score')
    expect(text()).toContain('both: 0 of 1 must-send pass, 1 missing; 0 of 1 must-not pass, 1 missing')
    cases.cases[1]!.window = { from: minute(300), to: minute(360) }                     // downloaded, but no post there
    save()
    printed = []
    await command('score')
    expect(text()).toContain('must-not pass, 1 missing')
  })

  test('makes no engine and no call without --max-calls, and says what to do', async () => {
    save()
    for (const which of ['cases', 'full', 'score']) await command(which)
    expect(await command('cases')).toBe(false)
    expect(printed.at(-1)).toContain('--max-calls')
    expect([enginesMade, claude.inputs.length, gemini.inputs.length]).toEqual([0, 0, 0])
  })

  test('runs the cases, and scores them without a call', async () => {
    cases.toPrint = [{ name: 'ramla', window: { from: minute(5), to: minute(20) } }]
    save()
    expect(await command('cases', '--max-calls', '10')).toBe(true)
    const calls = claude.inputs.length + gemini.inputs.length
    printed = []
    await command('score')
    expect(claude.inputs.length + gemini.inputs.length).toBe(calls)
    expect(text()).toContain('both: 1 of 1 must-send pass; 1 of 1 must-not pass')
    expect(text()).toContain('claude: now 45, suggested 45')
    expect(text()).toMatch(/both: 0 events with an email, at most 30 pass: unfinished; stopped at/)
    expect(text()).toContain('ramla (golan, both): first at 14:06 by claude\n')
    expect(text()).toContain('ramla (full, both): unfinished\n')
  })

  test.each(['claude', 'gemini'] as const)('what %s missed is not credited to it alone', async name => {
    save();
    ({ claude, gemini })[name].judge = () => undefined
    await command('cases', '--max-calls', '10')
    await command('score')
    const other = name === 'claude' ? 'gemini' : 'claude'
    for (const set of ['both', other]) expect(text()).toContain(`${set}: 1 of 1 must-send pass; `)
    expect(text()).toContain(`${name}: 0 of 1 must-send pass, 1 fail; `)
  })

  test('the full run waits for nothing but the answers, also while an event is open', async () => {
    for (let i = 0; i < 20; i++) add(`ירי ${i}`, 7)
    add('פיגוע בדרום', 9)
    claude.judge = (text, id) => text === 'פיגוע בדרום' ? hit(id, { area: 'gaza_border' }) : attack(text, id)
    save()
    await command('full', '--max-calls', '99')
    await command('score')
    expect(text()).toContain('claude 90, 60 s after a/23 of 14:09')                     // read at 14:10, by the second call
  })

  test('runs only the named cases, and refuses a name it does not know', async () => {
    save()
    await command('cases', 'drill', '--max-calls', '10')
    expect(claude.texts).toEqual([['ירי']])
    await expect(command('cases', 'dril', '--max-calls', '10')).rejects.toThrow('dril')
  })

  test('the full run goes on where the last one stopped', async () => {
    for (let i = 0; i < 4; i++) add(`ירי ${i}`, 200 + i * 30)
    save()
    expect(await command('full', '--max-calls', '4')).toBe(false)
    expect([claude.inputs.length, gemini.inputs.length]).toEqual([4, 4])
    expect(await command('full', '--max-calls', '4')).toBe(true)
    expect([new Set(claude.inputs).size, claude.inputs.length]).toEqual([6, 6])
  })

  test('Ctrl-C lets the calls under way end, and saves them', async () => {
    for (let i = 0; i < 4; i++) add(`ירי ${i}`, 200 + i * 30)
    save()
    const { answer } = FakeEngine.prototype
    claude.answer = function (input) {
      if (this.inputs.length === 2) interrupt()
      return answer.call(this, input)
    }
    expect(await command('full', '--max-calls', '99')).toBe(false)
    expect(printed.at(-1)).toContain('Stopped.')
    expect([claude.inputs.length, gemini.inputs.length]).toEqual([3, 3])
    expect(await command('full', '--max-calls', '99')).toBe(true)
    expect([claude.inputs.length, gemini.inputs.length]).toEqual([6, 6])
  })

  test.each([[[]], [['run']], [['full', '--max-calls', '0']], [['full', '--max-calls', 'many']], [['full', '--calls', '3']], [['find']]])(
    'explains itself after %j', async args => {
      await expect(command(...args)).rejects.toThrow(/npm run replay -- fetch/)
    })

  test('fetch says how many posts and calls a run needs, and which must-send posts are there', async () => {
    cases.full = { from: minute(-60), to: minute(60) }
    cases.cases = [{ name: 'golan', window, first: { from: minute(1), to: minute(2) } }]
    expect(await command('fetch')).toBe(true)
    expect(text()).toContain('3 posts, 3 of them worth judging')
    expect(text()).toMatch(/golan: 3 posts from 14:01 to 14:01/)
    expect(text()).toMatch(/cases.*claude 2, gemini 2/)
    expect(text()).toMatch(/full.*claude 1, gemini 1/)
  })

  test('finds posts by their words', async () => {
    save()
    await command('find', 'פיגוע')
    expect(printed).toHaveLength(2)
    expect(printed[0]).toMatch(/22 Dec 2026 14:06 .*https:\/\/t\.me\/a\/1 .*פיגוע/)
  })
})
