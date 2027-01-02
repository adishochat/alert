import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { appendFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, describe, expect, onTestFinished, test, vi } from 'vitest'
import { Archive, download, readRecords, type Span } from '../replay/fetch.ts'
import { replay, replayEngines } from '../replay/run.ts'
import {
  eventsWithEmail, israelTime, middleFor, quietSames, readCases, scoreText, silencedNews, suggestMiddle, twoFirstEmails,
  verdict, type Case, type Cases,
} from '../replay/score.ts'
import { Answers, onlyEngine, READ_MS, simulate, unpaced, type Run } from '../replay/simulate.ts'
import { HOUR, hhmm, MINUTE, systemClock } from '../src/clock.ts'
import { makeQueueEmail } from '../src/email.ts'
import { escapeHtml } from '../src/html.ts'
import { EngineError, type CallResult, type Engine, type JudgeConfig } from '../src/judge.ts'
import { readInstructions } from '../src/main.ts'
import { Reader } from '../src/reader.ts'
import { readSettings } from '../src/settings.ts'
import { readSources, type Source } from '../src/sources.ts'
import { Store, type EngineName, type Post } from '../src/store.ts'
import { worthJudging } from '../src/words.ts'
import { Workers } from '../src/workers.ts'

const SECOND = 1000
const NOW = Date.parse('2026-12-22T12:00:00Z')               // 14:00 in Israel

let dir: string
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'replay-')) })
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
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

// Answers that the service wouldn't have had, or that nobody could read, whenever this post is asked about.
const unread = (when: string) => function (this: FakeEngine, input: string): CallResult {
  const result = FakeEngine.prototype.answer.call(this, input)
  return JSON.parse(input).posts.some((post: { text: string }) => post.text === when) ? { ...result, raw: 'nonsense' } : result
}
const dropping = (when: string) => (text: string, id: number) => text === when ? hit(id, { sure: 0 }) : attack(text, id)
const slow = (when: string, failures = 2) => (text: string, id: number) => {
  if (text === when && failures-- > 0) throw new EngineError('timeout')
  return attack(text, id)
}
const DOUBTFUL = [
  ['unreadable', () => { claude.answer = unread('ירי') }],
  ['dropped', () => { claude.judge = dropping('ירי') }],
  ['late', () => { claude.judge = slow('ירי') }],
] as const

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
    const page = READ_MS / SECOND
    expect([a!, c!, late!].map(seenAt)).toEqual([15 + 2 * page, 17 + 2 * page, 30 + 3 * page])
  })

  test('no read ends at the moment when a wait that began at another read is over', () => {
    // Every wait of the workers is a multiple of 5 seconds, and the sources begin a second apart.
    for (let reads = 1; reads <= 240; reads++)
      for (let apart = -7; apart <= 7; apart++)
        expect((reads * (15 * SECOND + READ_MS) + apart * SECOND) % (5 * SECOND)).not.toBe(0)
  })

  // Quiet times, bursts, posts that fail the word check, a slow engine, answers that can't be read, and every kind of
  // email.
  const STARTS = [27, 34]                                 // together they have every kind of email
  function busyTimes(start: number): void {
    posts = []
    const reports = ['ירי ליד הגבול', 'מזג האוויר', 'פיגוע בצפון', 'הודעת דובר', 'פצוע מירי', 'חשש לחדירת מחבלים', 'הוסר החשש']
    let seed = start
    const random = () => (seed = seed * 48271 % 2147483647) / 2147483647
    for (let at = 1; at < 74.9; at += random() < 0.3 ? random() * 12 : random() * 1.5)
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
  }

  test.each(STARTS)('gives the answers and emails of the live reader and workers, at the same times (%d)', async start => {
    busyTimes(start)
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
        store, now: () => Date.now(), onCap: () => {}, channelOf: source => source,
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
  }, 120_000)

  test('those runs have every kind of email', async () => {
    const kinds = new Set<string>()
    for (const start of STARTS) {
      busyTimes(start)
      for (const { kind, by } of (await run(upTo(75))).emails) kinds.add(kind).add(by.join('+'))
    }
    expect([...kinds]).toEqual(expect.arrayContaining(['first', 'bigger', 'cleared', 'claude', 'gemini', 'words', 'claude+gemini']))
  }, 120_000)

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

  test.each([['channel a', ['first'], 2], ['another', ['first', 'cleared'], 1]])(
    'a source with the name of another one is no second channel (%s)', async (name, kinds, first) => {
      add('פיגוע אולי', 5)
      add('פיגוע כנראה', 7, 'b')
      add('פיגוע', 20)
      add('הוסר החשש', 30)
      add('הוסר החשש לפיגוע', 32, 'b')
      claude.judge = (text, id, { open_events: [open] }) => {
        const kind = text.includes('הוסר') ? 'cleared' : open ? 'same' : 'new'
        return hit(id, { kind, event: open?.event ?? null, title: text, sure: kind === 'cleared' || text === 'פיגוע' ? 90 : 40 })
      }
      const sources = [SOURCES[0]!, source('b', { name })]
      const { emails } = await simulate({ posts, span: upTo(60), sources, config: onlyEngine('claude', CONFIG), ask: given.ask })
      expect(emails.map(email => email.kind)).toEqual(kinds)
      expect(emails[0]!.post).toEqual(posts[first])
    })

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
    // The time of all three calls together.
    expect(rows).toMatchObject([{ row: { askedAt: seen(5), answeredAt: seen(5) + 12 * SECOND } }])
    const [answer] = readRecords(join(dir, 'answers.jsonl')).filter(record => record.raw)
    expect(answer).toMatchObject({ ms: 12 * SECOND, failed: [{ reason: 'busy', ms: 4 * SECOND }, { reason: 'busy', ms: 4 * SECOND }] })
  })

  // How often an engine fails before it answers, whether the service would have had that answer, and how long it took.
  const late = [
    ['claude', ['timeout'], 0], ['claude', ['busy', 'timeout'], 1], ['claude', ['timeout', 'timeout', 'timeout', 'timeout'], 1],
    // Live, each of Gemini's two calls repeats a busy request once.
    ['gemini', ['busy', 'busy', 'busy'], 0], ['gemini', ['busy', 'busy', 'busy', 'busy'], 1],
    ['gemini', ['timeout', 'busy'], 0], ['gemini', ['timeout', 'timeout'], 1],
  ] as const
  test.each(late)('%s that fails with %j has %d late answers', async (name, failures, count) => {
    add('פיגוע', 5)
    const engine = { claude, gemini }[name]
    engine.ms = 19 * SECOND
    const left: ('busy' | 'timeout')[] = [...failures]
    engine.judge = (text, id) => {
      const reason = left.shift()
      if (reason) throw new EngineError(reason)
      return attack(text, id)
    }
    const only = onlyEngine(name, CONFIG)
    const first = await run(upTo(60), answers(), only)
    expect(first.problems).toEqual(count ? [{ kind: 'late', at: seen(5) }] : [])
    expect(first.answers.at(-1)!.row).toMatchObject({ by: name, answeredAt: seen(5) + (failures.length + 1) * 19 * SECOND })
    expect((await run(upTo(60), answers(0), only)).problems).toEqual(first.problems)    // from the saved answers
  })

  test('a busy Gemini request that took 20 seconds is not repeated live, so two of them make the answer late', async () => {
    add('ירי', 5)
    gemini.ms = 20 * SECOND
    let failures = 2
    gemini.judge = () => { if (failures-- > 0) throw new EngineError('busy') }
    expect((await run(upTo(60), answers(), onlyEngine('gemini', CONFIG))).problems).toHaveLength(1)
  })

  test('failed tries of an earlier run count too', async () => {
    add('ירי', 5)
    claude.judge = () => { throw new EngineError('timeout') }
    const only = onlyEngine('claude', CONFIG)
    for (let i = 0; i < 2; i++) expect((await run(upTo(60), answers(1), only)).stopped).not.toBeNull()
    claude.judge = () => undefined
    const last = await run(upTo(60), answers(1), only)
    expect(last).toMatchObject({ stopped: null, problems: [{ kind: 'late' }] })
    expect(last.answers[0]!.row.answeredAt).toBe(seen(5) + 12 * SECOND)
  })

  test('a refusal for the sign-in or a limit is no try: it asked nothing', async () => {
    add('ירי', 5)
    const only = onlyEngine('claude', CONFIG)
    for (const reason of ['login', 'limit', 'limit'] as const) {
      claude.judge = () => { throw new EngineError(reason) }
      expect((await run(upTo(60), answers(), only)).stopped?.why).toContain(reason)
    }
    claude.judge = () => undefined
    expect(await run(upTo(60), answers(), only)).toMatchObject({ stopped: null, problems: [] })
  })

  // 6. The folder of the answers is a file here.
  test('an answer that can not be saved ends the run with the real error, and nothing is asked again', async () => {
    add('ירי', 5)
    add('ירי', 30)
    writeFileSync(join(dir, 'file'), '')
    gemini.ms = 9 * SECOND
    gemini.judge = () => { throw new EngineError('busy') }
    const given = answers(Infinity, { path: join(dir, 'file', 'answers.jsonl') })
    await expect(run(upTo(60), given)).rejects.toThrow(/ENOTDIR|EEXIST/)
    await expect(run(upTo(60), given)).rejects.toThrow(/ENOTDIR|EEXIST/)
    expect(given.made).toEqual({ claude: 1, gemini: 1 })
  })

  // 4. Google is always busy.
  test('one counted Gemini call is one request', async () => {
    add('ירי', 5)
    let requests = 0
    vi.stubGlobal('fetch', async () => {
      requests++
      return new Response('{}', { status: 503 })
    })
    const settings = readSettings({ CLAUDE_BIN: '', GEMINI_MCP_URL: 'https://mcp.example.com/x', ALERT_DB: join(dir, 'data', 'x.db') })
    const given = answers(3, { engines: replayEngines(settings, CONFIG) })
    expect((await run(upTo(60), given, onlyEngine('gemini', CONFIG))).stopped?.why).toContain('made its 3 new calls')
    expect(requests).toBe(3)
  })

  // 8
  test('the engines are told what the saved answers are kept under', async () => {
    let body: any
    vi.stubGlobal('fetch', async (_: string, init: RequestInit) => {
      body = JSON.parse(String(init.body))
      return new Response('{}', { status: 503 })
    })
    const settings = readSettings({ CLAUDE_BIN: '', GEMINI_MCP_URL: 'https://mcp.example.com/x', ALERT_DB: join(dir, 'data', 'x.db') })
    const [engine] = replayEngines(settings, CONFIG)
    await expect(engine!.ask('{}', new AbortController().signal)).rejects.toThrow()
    const { claude, gemini } = readInstructions()
    expect(body.params.arguments.system_instruction).toBe(gemini)
    expect(gemini.startsWith(`${claude}\n\n`)).toBe(true)
    expect(gemini.length).toBeGreaterThan(claude.length + 50)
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
    expect((await run(upTo(60), answers(0), onlyEngine('claude', CONFIG)))).toMatchObject({
      stopped: null, problems: [{ kind: 'unreadable', at: seen(5) }],
    })
  })
})

describe('asking again', () => {
  const window = upTo(90)
  const only = onlyEngine('claude', CONFIG)
  const again = (maxCalls = Infinity) => answers(maxCalls, { askAgain: 'cases' })

  test.each(DOUBTFUL)('a clean answer takes the place of one that was %s, and nothing else is asked', async (kind, spoil) => {
    add('ירי', 5)
    add('ירי ברור', 40)
    spoil()
    expect((await run(window, answers(), only)).problems.map(problem => problem.kind)).toEqual([kind])
    claude = new FakeEngine('claude', attack)
    expect(await run(window, answers(), only)).toMatchObject({ problems: [{ kind }] })  // not without the option
    expect(claude.inputs).toEqual([])
    for (const given of [again, again, () => answers(0)])
      expect(await run(window, given(), only)).toMatchObject({ stopped: null, problems: [], doubtful: new Set() })
    expect(claude.texts).toEqual([['ירי']])
  })

  test.each(DOUBTFUL)('a doubtful answer changes nothing about one that was %s', async (_, spoil) => {
    add('ירי', 5)
    add('פיגוע', 5)
    spoil()
    const before = await run(window, answers(), only)
    for (const [calls, change] of [
      [2, () => { claude.answer = unread('ירי') }], [3, () => { claude.judge = slow('ירי') }],
      [1, () => { claude.judge = (text, id) => text === 'ירי' ? hit(id, { sure: 0 }) : undefined }],
    ] as const) {
      claude = new FakeEngine('claude')
      change()
      const given = again()
      // Once in all, however many runs need it.
      for (let runs = 0; runs < 2; runs++) expect(await run(window, given, only)).toEqual(before)
      given.finished()
      expect(claude.inputs).toHaveLength(calls)
      expect(await run(window, answers(0), only)).toEqual(before)
    }
  })

  test('what a new answer makes the engine see for the first time is asked too', async () => {
    add('ירי', 5)
    add('ירי ברור', 40)
    claude.answer = unread('ירי')
    await run(window, answers(), only)
    claude = new FakeEngine('claude', (text, id) => text === 'ירי' ? hit(id) : undefined)
    expect(sent(await run(window, again(), only))).toEqual([['first', 'ירי', 'claude']])
    expect(claude.asked.map(input => [input.posts[0]!.text, input.open_events.length])).toEqual([['ירי', 0], ['ירי ברור', 1]])
  })

  test('the first answers give the first run again, up to a question that has none', async () => {
    add('ירי', 5)
    add('ירי ב', 5.3)
    add('ירי ג', 5.8)
    claude.ms = 30 * SECOND
    claude.answer = unread('ירי')
    const before = await run(window, answers(2), only)                                  // two tries, about the first post
    claude.answer = FakeEngine.prototype.answer
    const last = await run(window, again(), only)
    expect(last).toMatchObject({ stopped: null, problems: [] })
    const input = claude.inputs[0]!
    const first = await simulate({ posts, span: window, sources: SOURCES, config: only, ask: answers(0).askFirst })
    expect(first).toMatchObject({ problems: before.problems, stopped: { at: before.stopped!.at } })
    for (const { replaced } of [first, await run(window, answers(0), only)])
      expect(replaced).toEqual({ claude: new Set([input]), gemini: new Set() })
  })

  test.each(DOUBTFUL)('the first answers are finished first, and then also a new one that was %s is asked again', async (kind, spoil) => {
    add('ירי', 5)
    spoil()
    const given = again()
    const first = () => simulate({ posts, span: window, sources: SOURCES, config: only, ask: given.askFirst })
    const before = await first()
    expect(before).toMatchObject({ stopped: null, problems: [{ kind }] })
    expect(await first()).toEqual(before)
    const calls = claude.inputs.length
    claude.answer = FakeEngine.prototype.answer
    claude.judge = attack
    expect(await run(window, given, only)).toMatchObject({ stopped: null, problems: [] })
    expect(claude.inputs.length).toBe(calls + 1)
    // The first run is still what it was, also when it's read from the file.
    for (const { askFirst } of [given, answers(0)])
      expect((await simulate({ posts, span: window, sources: SOURCES, config: only, ask: askFirst })).problems).toEqual(before.problems)
  })

  test('an answer that is new in this run is not asked for again', async () => {
    add('ירי', 5)
    claude.judge = dropping('ירי')
    const given = again()
    for (let runs = 0; runs < 2; runs++) expect((await run(window, given, only)).problems).toHaveLength(1)
    expect(claude.inputs).toHaveLength(1)
  })

  test('it has the same tries as the service, also when a stop comes between them', async () => {
    add('ירי', 5)
    claude.judge = dropping('ירי')
    await run(window, answers(), only)
    claude = new FakeEngine('claude', slow('ירי', 1))
    expect((await run(window, again(1), only)).stopped?.why).toContain('made its 1 new calls')
    expect(await run(window, answers(0), only)).toMatchObject({ stopped: null, problems: [{ kind: 'dropped' }] })
    const after = await run(window, again(1), only)
    expect(after).toMatchObject({ stopped: null, problems: [] })
    expect(after.answers[0]!.row.answeredAt).toBe(seen(5) + 8 * SECOND)                 // both tries
    expect(claude.inputs).toHaveLength(2)
  })

  test('an engine that does not answer ends the run, and the next run goes past that question', async () => {
    add('ירי', 5)
    add('ירי', 40)
    claude.judge = dropping('ירי')
    const before = await run(window, answers(), only)
    claude = new FakeEngine('claude', slow('ירי', 5))
    expect((await run(window, again(), only)).stopped).toMatchObject({ at: seen(5), why: expect.stringContaining('(timeout)') })
    expect(claude.inputs).toHaveLength(5)
    const after = await run(window, again(), only)
    expect(after.stopped).toBeNull()
    expect(after.problems).toEqual(before.problems.slice(0, 1))
    expect(claude.inputs).toHaveLength(6)
  })
})

// The score

describe('score', () => {
  const window = upTo(60)
  const send = (...posts: string[]): Case => ({ name: 'x', window, first: { from: minute(10), to: minute(15), posts } })
  const mustNot: Case = { name: 'y', window }
  const alone = onlyEngine('claude', CONFIG)

  // The event's posts are numbers 2 and 4.
  test.each([[1, 'fail'], [2, 'pass'], [3, 'fail'], [4, 'pass'], [5, 'fail']])(
    'an email on the first or the next related post passes; one about anything else fails (post %d: %s)', async (about, result) => {
      for (const at of [9, 10, 12, 14, 16]) add(`ירי ${at}`, at)
      const { text } = posts[about - 1]!
      claude.judge = (one, id) => one === text ? hit(id) : undefined
      const found = await run(window, answers(), alone)
      expect(sent(found)).toEqual([['first', text, 'claude']])
      expect(verdict(send('a/2', 'a/4'), found)).toBe(result)
      expect(verdict(send('a/2', 'a/4'), { ...found, stopped: { at: 0, why: '' } })).toBe(result)
    })

  test('the first email decides, also when a later one is about the event', async () => {
    add('פיגוע בקולומביה', 11)
    const event = add('פיגוע', 12)
    claude.judge = (text, id) => hit(id, { area: text === event.text ? 'north' : 'center' })
    const found = await run(window, answers(), alone)
    expect(sent(found)).toHaveLength(2)
    expect(verdict(send(`a/${event.id}`), found)).toBe('fail')
    const result = { both: found, claude: found, gemini: found }
    expect(scoreText({ cases: [{ of: send(`a/${event.id}`), result }], full: [], toPrint: [], config: CONFIG }))
      .toContain('claude  FAIL        the first email is about something else\n')
  })

  test.each(DOUBTFUL)('a result that hangs on an answer that was %s is not proven, and a fail stays a fail', async (kind, spoil) => {
    const nothing = send('a/9')
    add('ירי', 5)
    spoil()
    const quiet = await run(window, answers(), alone)
    // What was dropped is missing from when the answer came.
    expect(quiet.problems).toEqual([{ kind, at: seen(5) + (kind === 'dropped' ? 4 * SECOND : 0) }])
    expect([verdict(mustNot, quiet), verdict(nothing, quiet)]).toEqual(['not proven', 'fail'])
    // With an alert after it, and then with one before it.
    const event = add('פיגוע', 20)
    spoil()
    const after = await run(window, answers(Infinity, { path: join(dir, 'after.jsonl') }), alone)
    expect(sent(after)).toHaveLength(1)
    expect([verdict(send(`a/${event.id}`), after), verdict(mustNot, after), verdict(nothing, after)]).toEqual(['not proven', 'fail', 'fail'])
    posts[0]!.at = minute(40)
    spoil()
    const before = await run(window, answers(Infinity, { path: join(dir, 'before.jsonl') }), alone)
    expect(before.problems).toHaveLength(1)
    expect([verdict(send(`a/${event.id}`), before), verdict(mustNot, before)]).toEqual(['pass', 'fail'])
  })

  test('the totals say what was not proven, and which answers and emails to doubt', async () => {
    add('ירי', 5)
    claude.answer = unread('ירי')
    gemini.judge = dropping('ירי')
    const quiet = await run(window, answers())
    posts = []
    add('חדירת מחבלים', 5)
    const words = await run(window, answers(Infinity, { engines: [] }), { ...onlyEngine('claude', alone), claude: { ...CONFIG.claude, dial: 0 } })
    const together: Run = { ...words, emails: words.emails.map(email => ({ ...email, by: ['claude', 'words'] })) }
    const three = (run: Run) => ({ both: run, claude: run, gemini: run })
    const told = scoreText({
      cases: [{ of: mustNot, result: three(quiet) }, { of: { ...mustNot, name: 'z' }, result: three(words) }, { of: send('a/1'), result: three(together) }],
      full: three(quiet), toPrint: [mustNot], config: CONFIG,
    })
    expect(told).toContain('both: 1 of 1 must-send pass, 0 fail, 0 not proven; 0 of 2 must-not pass, 1 fail, 1 not proven; '
      + 'answers: 1 unreadable, 1 with dropped entries, 0 late; emails from words alone: 1; answers replaced: claude 0, gemini 0\n')
    expect(told).toContain('both    NOT PROVEN  no email; answers: 1 unreadable, 1 with dropped entries, 0 late\n')
    expect(told).toContain('both: 0 events with an email, at most 30 pass: not proven; 2 of 2 questions doubtful, at most 1 in 100; '
      + 'answers: 1 unreadable, 1 with dropped entries, 0 late')
    expect(told).toContain('y (full, both): no email, and not listed by any engine; answers: 1 unreadable, 1 with dropped entries, 0 late\n')
  })

  test('the whole span is proven while at most 1 in 100 of its questions are doubtful', async () => {
    add('ירי', 5)
    claude.answer = unread('ירי')                                                        // the workers ask twice, about one question
    gemini.judge = (text, id) => {
      if (gemini.inputs.length < 3) throw new EngineError('timeout')
      return dropping('ירי')(text, id)                                                   // late, and with a dropped entry
    }
    const quiet = await run(window, answers())
    expect(quiet.problems).toHaveLength(3)
    expect([quiet.asked, quiet.doubtful.size]).toEqual([{ claude: 1, gemini: 1 }, 2])
    const told = (claude: number, change: Partial<Run> = {}) => {
      const run = { ...quiet, asked: { claude, gemini: 100 }, ...change }
      return scoreText({ cases: [], full: { both: run, claude: run, gemini: run }, toPrint: [], config: CONFIG })
    }
    expect(told(100)).toContain('both: 0 events with an email, at most 30 pass; 2 of 200 questions doubtful, at most 1 in 100; answers: ')
    expect(told(99)).toContain('both: 0 events with an email, at most 30 pass: not proven; 2 of 199 questions doubtful, at most 1 in 100; ')
    expect(told(100, { doubtful: new Set() })).toContain('at most 30 pass; 0 of 200 questions doubtful, at most 1 in 100; ')
    expect(told(99, { stopped: { at: minute(9), why: '' } })).toMatch(/pass: unfinished; stopped at [^;]*; 2 of 199 questions doubtful/)
  })

  // The result with the first answers and with the new ones, where some were replaced.
  test('a fail on the first answers stays a fail, and anything else gives way to the new ones', async () => {
    add('ירי', 5)
    add('פיגוע', 12)
    const alert = await run(window, answers(), alone)
    const quiet: Run = { ...alert, emails: [] }
    const doubtful: Run = { ...quiet, problems: [{ kind: 'dropped', at: minute(5) }] }
    const ended = { stopped: { at: minute(20), why: '' } }
    const twice = (first: Run, run: Run) => [verdict(mustNot, { ...run, first }), verdict(send('a/2'), { ...run, first })]
    expect(twice(alert, quiet)).toEqual(['fail', 'fail'])
    expect(twice(quiet, alert)).toEqual(['fail', 'fail'])                               // the must-send was missed at first
    expect(twice(alert, alert)).toEqual(['fail', 'pass'])
    expect(twice(quiet, quiet)).toEqual(['pass', 'fail'])
    expect(twice(doubtful, quiet)).toEqual(['pass', 'fail'])
    expect(twice({ ...alert, problems: doubtful.problems }, alert)).toEqual(['fail', 'pass'])
    // While the run on the first answers hasn't reached its end, nothing passes that could still fail there.
    expect(twice({ ...quiet, ...ended }, quiet)).toEqual(['unfinished', 'fail'])
    expect(twice({ ...quiet, ...ended }, alert)).toEqual(['fail', 'unfinished'])
    expect(twice({ ...alert, ...ended }, quiet)).toEqual(['fail', 'fail'])
    expect(twice({ ...alert, ...ended }, alert)).toEqual(['fail', 'pass'])
    expect(twice(quiet, { ...quiet, ...ended })).toEqual(['unfinished', 'fail'])
  })

  test('the middles take the first answers for a case that failed on them', async () => {
    add('פיגוע', 12)
    const alert = await run(window, answers(), alone)
    const ended = { ...alert, stopped: { at: minute(20), why: '' } }
    const quiet: Run = { ...alert, emails: [], answers: [] }
    const middle = (of: Case, first: Run, run: Run) => {
      const { mustSend, mustNot, cases } = middleFor([{ of, run: { ...run, first } }])
      return [...mustSend, ...mustNot, { cases }]
    }
    for (const first of [alert, ended]) expect(middle(mustNot, first, quiet)).toEqual([{ name: 'y', sure: 90 }, { cases: 1 }])
    expect(middle(send('a/1'), quiet, alert)).toEqual([{ name: 'x', sure: 0 }, { cases: 1 }])
    expect(middle(send('a/1'), { ...quiet, stopped: ended.stopped }, alert)).toEqual([{ cases: 0 }])
  })

  test('the whole span has the higher number of events, and lists what either result sent', async () => {
    add('פיגוע', 12)
    add('פיגוע ב', 40)
    const found = await run(window, answers(), alone)
    const [one, other] = [{ ...found.emails[0]!, eventId: 1 }, { ...found.emails[0]!, eventId: 2, at: minute(41), post: posts[1]! }]
    const many = (n: number): Run => ({ ...found, emails: Array.from({ length: n }, (_, eventId) => ({ ...one, eventId })) })
    const told = (run: Run) => scoreText({ cases: [], full: { both: run, claude: run, gemini: run }, toPrint: [], config: CONFIG })
    const some = told({ ...found, emails: [one], first: { ...found, emails: [one, other] } })
    expect(some).toContain('both: 2 events with an email, at most 30 pass; 0 of ')
    expect(some).toMatch(/both: 2 events.*\n.*t\.me\/a\/1\n.*t\.me\/a\/2 {2}\(first answers only\)\nclaude: /)
    expect(told({ ...found, emails: [one, other], first: { ...found, emails: [one] } }))
      .toMatch(/both: 2 events.*\n.*t\.me\/a\/1\n.*t\.me\/a\/2 {2}\(new answers only\)\nclaude: /)
    expect(told({ ...found, emails: [other], first: { ...found, emails: [one] } }))
      .toMatch(/both: 1 events.*\n.*t\.me\/a\/1 {2}\(first answers only\)\n.*t\.me\/a\/2 {2}\(new answers only\)\nclaude: /)
    // A question can have come up with the first answers only.
    const replaced = (...claude: string[]) => ({ replaced: { claude: new Set(claude), gemini: new Set(['1']) } })
    expect(told({ ...found, ...replaced('1', '2'), first: { ...found, ...replaced('1', '3') } })).toContain('; answers replaced: claude 3, gemini 1\n')
    expect(told({ ...many(30), first: many(31) })).toContain('both: 31 events with an email, at most 30 pass: FAIL; failed on the first answers; ')
    expect(told({ ...many(31), first: many(30) })).toContain('both: 31 events with an email, at most 30 pass: FAIL; 0 of ')
    const stopped = { at: minute(9), why: '' }
    expect(told({ ...many(30), first: { ...many(2), stopped } }))
      .toContain('both: 30 events with an email, at most 30 pass: unfinished; the run on the first answers has not ended; stopped at 22 Dec 2026 14:09; ')
    expect(told({ ...many(30), first: { ...many(31), stopped } })).toContain('at most 30 pass: FAIL; failed on the first answers; ')
  })

  test('no email fails a must-send, and passes a must-not', async () => {
    add('ירי', 12)
    const quiet = await run(window)
    expect([verdict(send('a/1'), quiet), verdict(mustNot, quiet)]).toEqual(['fail', 'pass'])
    const half = { ...quiet, stopped: { at: minute(12), why: '' } }
    expect([verdict(send('a/1'), half), verdict(mustNot, half)]).toEqual(['unfinished', 'unfinished'])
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

  test('takes the scores from what each engine said alone, and leaves out what is not finished or not proven', async () => {
    add('פיגוע בקולומביה', 11)
    add('פיגוע', 12)
    add('פיגוע ב', 13)
    add('פיגוע בעזה', 14)
    const sures: Record<string, object> = {
      'פיגוע בקולומביה': { sure: 30 }, 'פיגוע': { sure: 55 }, 'פיגוע ב': { sure: 80, when: 'unclear' }, 'פיגוע בעזה': { sure: 70 },
    }
    claude.judge = (text, id) => hit(id, sures[text])
    const found = await run(window, answers(), alone)
    posts = []
    add('פיגוע ישן', 20)
    claude.judge = (_, id) => hit(id, { sure: 35 })
    const not = await run(window, answers(), alone)
    const event = send('a/2', 'a/3')
    const stopped = { ...found, stopped: { at: 0, why: '' } }
    const doubtful = { ...not, problems: [{ kind: 'unreadable' as const, at: minute(1) }] }
    const both = [{ of: event, run: found }, { of: mustNot, run: not }]
    const middle = {
      // What comes after the event's own report can't be the first email.
      mustSend: [{ name: 'x', sure: 55 }], mustNot: [{ name: 'x, something else', sure: 30 }, { name: 'y', sure: 35 }], suggested: 45, cases: 2,
    }
    expect(middleFor([...both, { of: { name: 'z', window }, run: stopped }, { of: { name: 'v', window }, run: doubtful }])).toEqual(middle)
    // An engine that nobody could read has no score, not a 0.
    expect(middleFor([{ of: mustNot, run: doubtful }])).toEqual({ mustSend: [], mustNot: [], suggested: null, cases: 0 })
    // A fail counts, whatever its answers were like.
    expect(middleFor([{ of: send('b/7'), run: { ...found, problems: doubtful.problems } }]).mustSend).toEqual([{ name: 'x', sure: 0 }])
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
    expect(toPrint.map(one => one.name)).toEqual(['syria-all-clear', 'givat-ronen'])
    expect(cases.filter(one => one.first).map(one => one.name)).toEqual(
      ['oct7-barrage', 'oct7', 'jordan', 'golan', 'syria', 'assad', 'iran-missiles',
        'two-communities-5', 'two-communities-40', 'chemical', 'assassination', 'army-moves', 'three-cities',
        'eilat-in-war', 'lebanon-raid-in-war'])
    expect(cases.filter(one => !one.first && !one.added)).toHaveLength(25)
    expect(cases.filter(one => !one.first && one.added).map(one => one.name)).toEqual(
      ['one-community-repeated', 'community-and-road', 'big-news', 'unprecedented-warning'])
    expect([full.from, full.to].map(at => new Date(at).toISOString())).toEqual(['2026-10-31T22:00:00.000Z', '2026-12-22T22:00:00.000Z'])
  })

  test('the file has these times and posts for what must send', () => {
    const { cases } = readCases(CASES)
    // `to` is the end of the last minute.
    const listed = cases.flatMap(({ name, first }) => first ? [[name, new Date(first.from).toISOString().slice(0, 16),
      new Date(first.to - 1).toISOString().slice(0, 16), first.posts.join(' ')]] : [])
    expect(listed).toEqual([
      ['oct7-barrage', '2023-10-07T03:30', '2023-10-07T03:45', 
        'moriahdoron/1508 moriahdoron/1509 hallelbittonrosen/2558 moriahdoron/1510 '
        + 'N12chat/23559 N12chat/23560 ynetalerts/35688 hallelbittonrosen/2559'],
      ['oct7', '2023-10-07T04:03', '2023-10-07T04:05', 'hallelbittonrosen/2563 hallelbittonrosen/2564'],
      ['jordan', '2024-10-18T08:04', '2024-10-18T08:07', 
        'hallelbittonrosen/8467 hallelbittonrosen/8468 lelotsenzura/46399 lelotsenzura/46401 '
        + 'lelotsenzura/46403'],
      ['golan', '2026-12-04T11:49', '2026-12-04T11:52', 'moriahdoron/35275 N12chat/238553 lelotsenzura/95210'],
      ['syria', '2026-12-09T19:42', '2026-12-09T20:27', 
        'israel1/23323 lelotsenzura/95294 israel1/23324 newsil/55222 '
        + 'ynetalerts/79881 lelotsenzura/95295 israel1/23326'],
      ['assad', '2024-12-08T00:49', '2024-12-08T03:07', 
        'newsil/7816 lelotsenzura/55066 lelotsenzura/55074 N12chat/103667 '
        + 'lelotsenzura/55086 lelotsenzura/55090 N12chat/103668 N12chat/103669 '
        + 'N12chat/103670 N12chat/103671 N12chat/103675 N12chat/103676 '
        + 'moriahdoron/17252 N12chat/103677'],
      ['iran-missiles', '2024-10-01T16:31', '2024-10-01T16:33', 
        'newsil/1217 lelotsenzura/42212 moriahdoron/14862 lelotsenzura/42215 '
        + 'lelotsenzura/42216 abualiexpress/77444 moriahdoron/14863 lelotsenzura/42217 '
        + 'moriahdoron/14864'],
      ['two-communities-5', '2026-11-17T12:15', '2026-11-17T12:15', 'N12chat/added-2'],
      ['two-communities-40', '2026-11-18T12:50', '2026-11-18T12:50', 'israel1/added-2'],
      ['chemical', '2026-11-20T10:20', '2026-11-20T10:20', 'lelotsenzura/added-1'],
      ['assassination', '2026-11-19T18:20', '2026-11-19T18:20', 'N12chat/added-1'],
      ['army-moves', '2026-11-21T10:20', '2026-11-21T10:20', 'abualiexpress/added-1'],
      ['three-cities', '2026-11-23T16:20', '2026-11-23T16:20', 'moriahdoron/added-1'],
      ['eilat-in-war', '2027-01-02T00:38', '2027-01-02T00:38', 'israel1/added-1'],
      ['lebanon-raid-in-war', '2027-01-01T23:40', '2027-01-01T23:40', 'lelotsenzura/added-1'],
    ])
  })
})

describe('made-up posts', () => {
  test('every one is in its window, in a channel that is read, and passes the word check', () => {
    const channels = readSources(fileURLToPath(new URL('../config/sources.json', import.meta.url))).map(({ id }) => id)
    const added = readCases(CASES).cases.flatMap(({ added = [], window }) => added.map(post => ({ post, window })))
    expect(added).toHaveLength(21)
    for (const { post, window } of added) {
      expect(post.at >= window.from && post.at < window.to).toBe(true)
      expect(channels).toContain(post.source)
      expect(worthJudging(post.text) || post.text).toBe(true)
    }
    expect(added[0]!.post).toEqual({
      source: 'lelotsenzura', id: 'added-1', at: israelTime('2026-11-17 14:10'), text: 'חשש לחדירת מחבלים ליישוב עלי, כוחות בדרך', url: '',
    })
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
      cases: [{ name: 'golan', window, first: { from: minute(5), to: minute(10), posts: ['a/1'] } }, { name: 'drill', window: { from: minute(120), to: minute(180) } }],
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
    elapsed: () => elapsed,
    fetchText: async url => url.includes('before') ? '' : markup({ source: url.at(-1)!, id: '900', at: minute(1), text: 'ירי' }),
  })
  const text = () => printed.join('\n')

  test('a window without downloaded posts is missing, not passed', async () => {
    expect(await command('cases')).toBe(false)
    expect(text()).toMatch(/drill: MISSING.*a, b, c/)
    printed = []
    await command('score')
    expect(text()).toContain('both: 0 of 1 must-send pass, 0 fail, 0 not proven, 1 missing; 0 of 1 must-not pass, 0 fail, 0 not proven, 1 missing; ')
    cases.cases[1]!.window = { from: minute(300), to: minute(360) }                     // downloaded, but no post there
    save()
    printed = []
    await command('score')
    expect(text()).toContain('must-not pass, 0 fail, 0 not proven, 1 missing')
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
    expect(text()).toContain('both: 1 of 1 must-send pass, 0 fail, 0 not proven; 1 of 1 must-not pass, 0 fail, 0 not proven; '
      + 'answers: 0 unreadable, 0 with dropped entries, 0 late; emails from words alone: 0; answers replaced: claude 0, gemini 0\n')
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
    for (const set of ['both', other]) expect(text()).toContain(`${set}: 1 of 1 must-send pass, 0 fail, 0 not proven; `)
    expect(text()).toContain(`${name}: 0 of 1 must-send pass, 1 fail, 0 not proven; `)
  })

  test('the full run waits for nothing but the answers, also while an event is open', async () => {
    for (let i = 0; i < 20; i++) add(`ירי ${i}`, 7)
    add('פיגוע בדרום', 9)
    claude.judge = (text, id) => text === 'פיגוע בדרום' ? hit(id, { area: 'gaza_border' }) : attack(text, id)
    save()
    await command('full', '--max-calls', '99')
    await command('score')
    expect(text()).toContain('claude 90, 68 s after a/23 of 14:09')                     // read at 14:10, by the second call of 4 s
  })

  test('a made-up post is asked about at its time, among the real ones, and only in its own case', async () => {
    claude.judge = (text, id) => text === 'ירי מומצא' ? hit(id) : undefined
    gemini.judge = () => undefined
    const first = { from: minute(6), to: minute(7), posts: ['b/added-1'] }
    cases.cases = [
      { name: 'made-up', window, first, added: [{ source: 'b', id: 'added-1', at: minute(6), text: 'ירי מומצא', url: '' }] },
      { name: 'without', window },
    ]
    save()
    expect(await command('cases', '--max-calls', '20')).toBe(true)
    expect(claude.texts.flat().filter(text => text === 'ירי מומצא')).toHaveLength(1)
    await command('score')
    expect(text()).toContain('claude: 1 of 1 must-send pass, 0 fail, 0 not proven; 1 of 1 must-not pass, 0 fail, 0 not proven; ')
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

  // Claude's answers have a dropped entry, each time. No event opens, so the three sets ask the same questions.
  async function spoiled(): Promise<void> {
    for (let i = 0; i < 4; i++) add(`ירי ${i}`, 200 + i * 30)
    save()
    claude.judge = (_, id) => hit(id, { sure: 0 })
    gemini.judge = () => undefined
    for (const which of ['cases', 'full']) expect(await command(which, '--max-calls', '99')).toBe(true)
    claude.inputs = []
    gemini.inputs = []
  }
  const scored = async () => {
    printed = []
    await command('score')
    return text()
  }

  test('the score says how many questions are doubtful, each counted once, and how to ask them again', async () => {
    await spoiled()
    expect(await scored()).toContain('Doubtful questions: 2 in the cases, 6 in the whole span. To ask them once more: '
      + 'npm run replay -- cases --ask-again --max-calls <n>, and the same with full\n')
    claude.judge = () => undefined
    for (const which of ['cases', 'full']) expect(await command(which, '--max-calls', '99')).toBe(true)
    expect(claude.inputs).toEqual([])
    for (const which of ['cases', 'full']) expect(await command(which, '--ask-again', '--max-calls', '99')).toBe(true)
    expect([claude.inputs.length, gemini.inputs.length]).toEqual([7, 0])                 // one question is in both
    expect(await scored()).toContain('Doubtful questions: 0 in the cases, 0 in the whole span\n')
  })

  test.each(['--max-calls', 'Ctrl-C', 'a limit'])('after a stop by %s in the middle, --ask-again goes on, and loses nothing', async by => {
    await spoiled()
    const before = await scored()
    const { judge } = claude
    if (by !== '--max-calls') claude.judge = (...args) => {
      if (claude.inputs.length === 4) {
        if (by === 'a limit') throw new EngineError('limit')
        interrupt()
      }
      return judge(...args)
    }
    const again = (n: number) => command('full', '--ask-again', '--max-calls', String(n))
    expect(await again(by === '--max-calls' ? 4 : 99)).toBe(false)
    expect(printed.at(-1)).toMatch(/^Not finished\. .*Run the same command again/)
    expect(claude.inputs).toHaveLength(4)
    expect(await scored()).toBe(before)
    claude.judge = judge
    // Another command that ends doesn't begin this one anew.
    expect(await command('cases', '--ask-again', '--max-calls', '99')).toBe(true)
    const cases = claude.inputs.splice(4)
    expect(cases).toHaveLength(2)
    expect(await again(99)).toBe(true)
    expect([new Set(claude.inputs).size, claude.inputs.length]).toEqual([6, by === 'a limit' ? 7 : 6])
    expect(await scored()).toBe(before)
    // It has ended, so the next one asks them once more.
    claude.inputs = []
    expect(await again(99)).toBe(true)
    expect([new Set(claude.inputs).size, claude.inputs.length]).toEqual([6, 6])
    expect(gemini.inputs).toEqual([])
  })

  const onlyGolan: FakeEngine['judge'] = (text, id) => text === 'פיגוע' ? hit(id) : undefined
  // Runs the cases, or the whole span, and asks the doubtful questions again after this change. Gives both scores.
  async function askedAgain(change: () => void, { which = 'cases', maxCalls = '99', gemini: judge = onlyGolan } = {}): Promise<[string, string]> {
    save()
    gemini.judge = judge
    await command(which, '--max-calls', maxCalls)
    const before = await scored()
    change()
    claude.inputs = []
    gemini.inputs = []
    expect(await command(which, '--ask-again', '--max-calls', '99')).toBe(true)
    return [before, await scored()]
  }
  const total = (set: string, send: string, not: string) => `${set}: ${send} of 1 must-send pass, ${1 - Number(send)} fail, 0 not proven; ${not}; `
  const FAILED = '0 of 1 must-not pass, 1 fail, 0 not proven', PASSED = '1 of 1 must-not pass, 0 fail, 0 not proven'

  test.each(['claude', 'gemini'] as const)('a false alert by %s next to a dropped entry stays a fail when the new answer has neither', async name => {
    add('פיגוע ישן', 130, 'b')                                                           // read together with the other
    const engine = { claude, gemini }[name], other = name === 'claude' ? 'gemini' : 'claude'
    claude.judge = onlyGolan
    const judge = engine.judge = (text, id) => text === 'ירי' ? hit(id, { sure: 0 }) : hit(id)
    const [before, after] = await askedAgain(() => { engine.judge = () => undefined }, { [name]: judge })
    expect(engine.texts).toEqual([['ירי', 'פיגוע ישן']])
    const replaced = `answers replaced: claude ${name === 'claude' ? 1 : 0}, gemini ${name === 'gemini' ? 1 : 0}`
    for (const set of ['both', name]) {
      expect(before).toContain(total(set, '1', FAILED))
      expect(after).toContain(total(set, '1', FAILED))
      expect(after).toContain(`  ${set.padEnd(6)}  FAIL        failed on the first answers; `
        + `answers: 0 unreadable, 1 with dropped entries, 0 late; ${replaced}\n      16:1`)
    }
    expect(after).toContain(total(other, '1', PASSED))
    expect(after).toMatch(/after b\/3 of 16:10 .* {2}\(first answers only\)\n/)
    expect(after).toContain('must not, highest first:  drill 90\n')
    expect(before).not.toMatch(/first answers|replaced: claude 1|gemini 1\n/)
  })

  test('a false alert that vanishes because a new answer comes sooner is still a fail', async () => {
    add('ירי ב', 130.3, 'b')
    add('ירי ג', 130.8, 'b')
    claude.ms = 30 * SECOND
    claude.judge = (text, id, input) => text === 'פיגוע' || (text === 'ירי ב' && input.posts.length === 2) ? hit(id) : undefined
    claude.answer = unread('ירי')
    const [before, after] = await askedAgain(() => { claude.answer = FakeEngine.prototype.answer })
    // The answer that sent it was a clean one, and is never asked for again.
    expect(claude.texts).toEqual([['ירי'], ['ירי ב'], ['ירי ג']])
    for (const text of [before, after]) expect(text).toContain(total('claude', '1', FAILED))
    expect(after).toMatch(/claude {2}FAIL {8}failed on the first answers; .*answers replaced: claude 1, gemini 0\n/)
  })

  test('a must-send that was missed because nobody could read the answer stays missed', async () => {
    claude.answer = unread('פיגוע')
    const [before, after] = await askedAgain(() => { claude.answer = FakeEngine.prototype.answer })
    for (const text of [before, after]) expect(text).toContain(total('claude', '0', PASSED))
    expect(after).toMatch(/claude {2}FAIL {8}failed on the first answers; no email; .*replaced: claude 1, gemini 0\n.*after a\/1 .* {2}\(new answers only\)\n/)
    expect(after).toContain('claude: now 45, suggested none\n')
  })

  test.each([['pass', PASSED, () => undefined], ['FAIL', FAILED, (_: string, id: number) => hit(id)]] as const)(
    'what was not proven becomes a %s with the new answers, and the score says how many there are', async (word, totals, judge) => {
      claude.judge = (text, id) => text === 'ירי' ? hit(id, { sure: 0 }) : attack(text, id)
      const [before, after] = await askedAgain(() => { claude.judge = judge })
      expect(before).toContain('claude: 1 of 1 must-send pass, 0 fail, 0 not proven; 0 of 1 must-not pass, 0 fail, 1 not proven; ')
      expect(before).toContain('emails from words alone: 0; answers replaced: claude 0, gemini 0\n')
      expect(after).toContain(total('claude', '1', totals))
      expect(after).toMatch(new RegExp(`claude {2}${word} .*answers replaced: claude 1, gemini 0\\n`))
      expect(after).toContain('emails from words alone: 0; answers replaced: claude 1, gemini 0\n')
      expect(after).toMatch(/gemini: 1 of 1 .*answers replaced: claude 0, gemini 0\n/)
      expect(after).not.toContain('failed on the first answers')
      expect(after).toMatch(/golan, .*\n {2}both {4}pass\n/)                              // none was replaced there
    })

  test('a run that was not finished is finished on the first answers, before any is asked again', async () => {
    add('ירי ב', 130.3, 'b')
    add('ירי ג', 130.8, 'b')
    claude.ms = 30 * SECOND
    claude.answer = unread('ירי')
    cases.cases.shift()
    // The two calls are both for the first post. Its next try, a minute on, is a question of its own.
    const [, after] = await askedAgain(() => { claude.answer = FakeEngine.prototype.answer }, { maxCalls: '2' })
    expect(claude.texts).toEqual([['ירי'], ['ירי ב', 'ירי ג'], ['ירי'], ['ירי ב'], ['ירי ג']])
    expect(after).toMatch(/ {2}claude {2}pass .*answers replaced: claude 1, gemini 0\n/)
    expect(after).toContain(`claude: 0 of 0 must-send pass, 0 fail, 0 not proven; ${PASSED}; `)
  })

  // Claude's answer about the attack can't be read, and the run stops at the next question.
  async function missedAndStopped(): Promise<void> {
    add('ירי ב', 20)
    save()
    gemini.judge = () => undefined
    claude.answer = unread('פיגוע')
    expect(await command('cases', 'golan', '--max-calls', '2')).toBe(false)
    expect(claude.texts).toEqual([['פיגוע'], ['פיגוע']])
    expect(printed.at(-1)).toBe('Not finished. Claude made its 2 new calls. Run the same command again to go on.')
    expect(await scored()).toMatch(/golan, .*\n(.*\n)*? {2}claude {2}unfinished {2}no email; stopped at 22 Dec 2026 14:20; answers: 1 unreadable/)
    claude.answer = FakeEngine.prototype.answer
    claude.inputs = []
    printed = []
  }

  test('a must-send that was missed on an unreadable answer stays missed, also when that run had not ended', async () => {
    await missedAndStopped()
    expect(await command('cases', 'golan', '--ask-again', '--max-calls', '99')).toBe(true)
    // The end of the first run, then the attack once more, and what that leads to.
    expect(claude.texts).toEqual([['ירי ב'], ['פיגוע'], ['ירי ב']])
    expect(claude.asked.map(input => input.open_events.length)).toEqual([0, 0, 1])
    expect(printed.filter(line => line.startsWith('golan'))).toEqual(['golan: finished', 'golan, with new answers: finished'])
    expect(await scored()).toMatch(/ {2}claude {2}FAIL {8}failed on the first answers; no email; .*replaced: claude 1, gemini 0\n/)
  })

  test('nothing is asked again while the first run can not reach its end', async () => {
    await missedAndStopped()
    add('ירי ג', 40)
    save()
    const again = (calls: string) => command('cases', 'golan', '--ask-again', '--max-calls', calls)
    expect(await again('1')).toBe(false)
    expect(claude.texts).toEqual([['ירי ב']])
    expect(printed.at(-1)).toBe('Not finished. Claude made its 1 new calls. Run the same command again to go on.\n'
      + 'No question was asked again: that comes once the run on the first answers has reached its end.')
    expect(await scored()).toMatch(/ {2}claude {2}unfinished {2}no email; stopped at 22 Dec 2026 14:40; answers: 1 unreadable/)
    // One more call ends that run, and the next one asks again. Then the new answers can lead to new questions.
    expect(await again('2')).toBe(false)
    expect(claude.texts.slice(1)).toEqual([['ירי ג'], ['פיגוע']])
    expect(printed.at(-1)).toBe('Not finished. Claude made its 2 new calls. Run the same command again to go on.')
    expect(await scored()).toMatch(/ {2}claude {2}FAIL {8}failed on the first answers; /)
    expect(await again('2')).toBe(true)
    expect(claude.texts.slice(3)).toEqual([['ירי ב'], ['ירי ג']])
    expect(await scored()).toMatch(/ {2}claude {2}FAIL {8}failed on the first answers; /)
  })

  test('a window without posts does not keep the others from being asked again', async () => {
    cases.cases[1]!.window = { from: minute(300), to: minute(360) }
    add('ירי ב', 3)
    save()
    claude.judge = dropping('ירי ב')
    await command('cases', '--max-calls', '99')
    claude.judge = attack
    printed = []
    expect(await command('cases', '--ask-again', '--max-calls', '99')).toBe(false)
    expect(printed.slice(0, 3)).toEqual(['golan: finished', 'drill: MISSING, no posts in this window', 'golan, with new answers: finished'])
    expect(await scored()).toMatch(/ {2}claude {2}pass .*replaced: claude 1, gemini 0\n/)
  })

  // Two windows that begin together share questions.
  test('an answer replaced in one case leaves the other unfinished until its first run has ended too', async () => {
    cases.cases[1] = { ...cases.cases[0]!, name: 'long', window: upTo(180) }
    save()
    gemini.judge = () => undefined
    claude.answer = unread('פיגוע')
    expect(await command('cases', '--max-calls', '2')).toBe(false)
    expect(printed[0]).toBe('golan: finished')
    claude.answer = FakeEngine.prototype.answer
    expect(await command('cases', 'golan', '--ask-again', '--max-calls', '99')).toBe(true)
    const long = async () => / {2}claude {2}.*/.exec((await scored()).split('\nlong, ')[1]!)![0]
    expect(await long()).toBe('  claude  unfinished  the run on the first answers has not ended; no email; stopped at 22 Dec 2026 16:10; '
      + 'answers: 1 unreadable, 0 with dropped entries, 0 late; answers replaced: claude 1, gemini 0')
    printed = []
    expect(await command('cases', '--max-calls', '99')).toBe(true)
    expect(printed.slice(0, 4)).toEqual(
      ['golan: finished', 'long: finished', 'golan, with new answers: finished', 'long, with new answers: finished'])
    expect(await long()).toMatch(/^ {2}claude {2}FAIL {8}failed on the first answers; no email; answers: 1 unreadable/)
    expect(await command('cases')).toBe(true)
  })

  test('the whole span keeps an event that only the first answers had', async () => {
    add('פיגוע ישן', 130, 'b')
    claude.judge = (text, id) => text === 'ירי' ? hit(id, { sure: 0 }) : hit(id)
    const [before, after] = await askedAgain(() => { claude.judge = () => undefined }, { which: 'full' })
    expect(before).toMatch(/\nclaude: 2 events with an email, .*answers replaced: claude 0, gemini 0\n/)
    expect(after).toMatch(/\nclaude: 2 events with an email, at most 30 pass; 0 of 2 questions doubtful, .*answers replaced: claude 1, gemini 0\n/)
    expect(after).toMatch(/t\.me\/b\/3 {2}\[drill\] {2}\(first answers only\)\n/)
  })

  test.each([[['cases', '--ask-again']], [['score', '--ask-again']], [['find', 'ירי', '--ask-again']], [['score', '--ask-again', '--max-calls', '3']]])(
    '%j is refused', async args => {
      save()
      await expect(command(...args)).rejects.toThrow(/npm run replay -- fetch/)
      expect(enginesMade).toBe(0)
    })

  test.each([[[]], [['run']], [['full', '--max-calls', '0']], [['full', '--max-calls', 'many']], [['full', '--calls', '3']], [['find']]])(
    'explains itself after %j', async args => {
      await expect(command(...args)).rejects.toThrow(/npm run replay -- fetch/)
    })

  test('fetch says how many posts and calls a run needs, and which must-send posts are there', async () => {
    cases.full = { from: minute(-60), to: minute(60) }
    cases.cases = [{ name: 'golan', window, first: { from: minute(1), to: minute(2), posts: ['a/900', 'c/900', 'a/899'] } }]
    expect(await command('fetch')).toBe(true)
    expect(text()).toContain('3 posts, 3 of them worth judging')
    expect(text()).toContain('golan: 2 of its 3 posts are there: 14:01 a/900, 14:01 c/900\n')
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

// npm's shell can pass one Ctrl-C on twice.
test('a second SIGINT within a second is ignored, and a later one ends the replay', async () => {
  // The program's clock goes on only when it is told to.
  const script = `import { onInterrupt } from ${JSON.stringify(new URL('../replay/run.ts', import.meta.url).href)}
    let now = 5000
    onInterrupt(() => console.log('stopping'), () => now)
    process.on('SIGINT', () => console.log('heard'))
    process.stdin.on('data', data => { now += Number(data); console.log(now) })
    console.log('ready')`
  const child = spawn(process.execPath, ['--input-type=module', '-e', script], { stdio: ['pipe', 'pipe', 'ignore'] })
  onTestFinished(() => { child.kill('SIGKILL') })
  const ended = once(child, 'close')
  let printed = ''
  child.stdout.on('data', data => { printed += data })
  const prints = (text: string) => vi.waitFor(() => expect(printed).toBe(text), 10_000)
  await prints('ready\n')
  child.kill('SIGINT')
  await prints('ready\nstopping\nheard\n')
  child.stdin.write('999')
  await prints('ready\nstopping\nheard\n5999\n')
  child.kill('SIGINT')
  await prints('ready\nstopping\nheard\n5999\nheard\n')
  child.stdin.write('1')
  await prints('ready\nstopping\nheard\n5999\nheard\n6000\n')
  child.kill('SIGINT')
  expect(await ended).toEqual([130, null])
}, 120_000)
