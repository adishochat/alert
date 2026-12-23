// Runs the service's own workers and event memory over past posts, in simulated time. Nothing here can send mail: an
// email ends as a row in a database that is thrown away.
import { createHash } from 'node:crypto'
import { setTimeout as realSleep } from 'node:timers/promises'
import { HOUR, MINUTE, type Clock } from '../src/clock.ts'
import { makeQueueEmail } from '../src/email.ts'
import type { EmailRequest } from '../src/events.ts'
import { answerSchema, EngineError, readHits, type Engine, type JudgeConfig } from '../src/judge.ts'
import type { Source } from '../src/sources.ts'
import { Store, type AnswerRow, type EngineName, type Post } from '../src/store.ts'
import { worthJudging } from '../src/words.ts'
import { Workers, type Timers } from '../src/workers.ts'
import { appendRecord, readRecords, type Span } from './fetch.ts'

const ENGINES = ['claude', 'gemini'] as const
const NAMES = { claude: 'Claude', gemini: 'Gemini' }
const SETTINGS = { claude: 'CLAUDE_BIN', gemini: 'GEMINI_MCP_URL' }

// The answers

// `raw` is null for an answer that couldn't be read.
export interface Saved { raw: unknown; ms: number; tokensIn: number; tokensOut: number }
export type Ask = (engine: EngineName, input: string) => Promise<Saved>

// Why there is no answer. The run stops there.
export class NoAnswer extends Error {}

const PAUSES_MS = [5_000, 15_000, 30_000, 60_000]            // between the tries of a call that failed
// The service makes two tries as well.
const UNREADABLE_TRIES = 2

// Gives the saved answer to a question, or asks the engine if a new call is allowed. Every new call counts, also one that
// fails, and every answer is saved as soon as it's there.
export class Answers {
  readonly made: Record<EngineName, number> = { claude: 0, gemini: 0 }
  private o: {
    path: string; config: JudgeConfig; instructions: Record<EngineName, string>; engines: Engine[]; maxCalls: number
    stopping?: AbortSignal                                   // once aborted, no new call begins
    elapsed?: () => number; sleep?: (ms: number) => Promise<unknown>; print?: (line: string) => void
  }
  private saved = new Map<string, Saved>()
  private givenUp: Partial<Record<EngineName, string>> = {}

  constructor(o: Answers['o']) {
    this.o = o
    for (const { key, ...saved } of readRecords(o.path)) this.saved.set(key, saved)
  }

  readonly ask: Ask = async (name, input) => {
    const key = this.keyOf(name, input)
    const { elapsed = () => performance.now(), sleep = realSleep } = this.o
    let unreadable = 0
    for (let tries = 1; ; tries++) {
      const known = this.saved.get(key)
      if (known) return known
      let engine = this.engineFor(name)
      if (tries > 1) {
        await sleep(PAUSES_MS[tries - 2]!)
        engine = this.engineFor(name)
      }
      this.made[name]++
      if ((this.made.claude + this.made.gemini) % 25 === 0)
        this.o.print?.(`  new calls so far: claude ${this.made.claude}, gemini ${this.made.gemini}`)
      const startedAt = elapsed()
      const took = () => Math.max(1, Math.round(elapsed() - startedAt))
      try {
        const { raw, tokensIn, tokensOut } = await engine.ask(input, new AbortController().signal)
        readHits(raw, [])                                    // throws if the workers couldn't read it
        this.save(key, name, { raw, ms: took(), tokensIn, tokensOut })
      } catch (error) {
        const reason = error instanceof EngineError ? error.reason : 'other'
        // Saved, unlike a failed call: the engine did answer, and without this the run might never get past the question.
        if (reason === 'bad_answer' && ++unreadable === UNREADABLE_TRIES)
          this.save(key, name, { raw: null, ms: took(), tokensIn: 0, tokensOut: 0 })
        else if (reason === 'login' || reason === 'limit' || tries > PAUSES_MS.length)
          this.givenUp[name] = `${NAMES[name]} can't answer now (${reason}). Run the same command again later.`
      }
    }
  }

  // The engine, if it may be asked.
  private engineFor(name: EngineName): Engine {
    const { engines, maxCalls, stopping } = this.o
    const engine = engines.find(engine => engine.name === name)
    const why = this.givenUp[name]
      ?? (!maxCalls ? 'There are questions without a saved answer. Allow new calls with --max-calls <number for each engine>.'
        : !engine ? `${NAMES[name]} is not set up here: ${SETTINGS[name]} is empty.`
        : stopping?.aborted ? 'Stopped. Run the same command again to go on.'
        : this.made[name] >= maxCalls ? `${NAMES[name]} made its ${maxCalls} new calls. Run the same command again to go on.`
        : null)
    if (why !== null) throw new NoAnswer(why)
    return engine!
  }

  private save(key: string, engine: EngineName, saved: Saved): void {
    appendRecord(this.o.path, { key, engine, ...saved })
    this.saved.set(key, saved)
  }

  // Everything that can change the answer. The dials aren't in it.
  private keyOf(name: EngineName, input: string): string {
    const { model, effort } = this.o.config[name]
    return createHash('sha256')
      .update(JSON.stringify([name, model, effort, this.o.instructions[name], answerSchema, input])).digest('hex')
  }
}

// Time

interface Timer { at: number; every: number | null; run: () => void }

class SimulatedTime implements Clock, Timers {
  private at: number
  private timers = new Set<Timer>()                          // of those due together, the first one set comes first
  private outside = new Set<Promise<void>>()

  constructor(at: number) {
    this.at = at
  }

  now(): number { return this.at }
  setTimeout(run: () => void, ms: number): NodeJS.Timeout { return this.set({ at: this.at + ms, every: null, run }) }
  setInterval(run: () => void, ms: number): NodeJS.Timeout { return this.set({ at: this.at + ms, every: ms, run }) }
  clearTimeout(timer: NodeJS.Timeout | undefined): void { this.timers.delete(timer as unknown as Timer) }
  clearInterval(timer: NodeJS.Timeout | undefined): void { this.clearTimeout(timer) }

  // Time stands still until this has ended. It must not reject.
  hold(work: Promise<void>): void {
    this.outside.add(work)
    void work.then(() => this.outside.delete(work))
  }

  // Runs what is due up to `end`. While `hasTicks` is false, the intervals would do nothing, and are passed over.
  async run(end: number, hasTicks: () => boolean, isOver: () => boolean): Promise<void> {
    for (;;) {
      await this.settled()
      if (isOver()) return
      const ticks = hasTicks()
      const next = this.first(timer => ticks || timer.every === null)
      if (!next || next.at > end) break
      if (!ticks) this.skipTicks(next.at)
      this.at = next.at
      this.timers.delete(next)
      if (next.every !== null) this.timers.add(Object.assign(next, { at: next.at + next.every }))
      next.run()
    }
    this.at = end
  }

  // Until every promise has gone as far as it can without time passing.
  private async settled(): Promise<void> {
    do {
      await Promise.all(this.outside)
      await new Promise(resolve => setImmediate(resolve))
    } while (this.outside.size)
  }

  private first(counts: (timer: Timer) => boolean): Timer | undefined {
    let first: Timer | undefined
    for (const timer of this.timers) if (counts(timer) && (!first || timer.at < first.at)) first = timer
    return first
  }

  private skipTicks(to: number): void {
    for (const timer of this.timers)
      if (timer.every !== null && timer.at < to) timer.at += Math.ceil((to - timer.at) / timer.every) * timer.every
  }

  private set(timer: Timer): NodeJS.Timeout {
    this.timers.add(timer)
    return timer as unknown as NodeJS.Timeout
  }
}

// The run

export const READ_MS = 500                                   // about what a channel's page takes

export interface Sent extends EmailRequest { at: number; report: AnswerRow | undefined }   // report: the answer that sent it
export interface Run {
  span: Span
  emails: Sent[]
  answers: { row: AnswerRow; post: Post; seenAt: number }[]
  asked: Record<EngineName, number>                          // how often each engine was asked, saved answers included
  unreadable: number                                         // questions whose answer couldn't be read
  stopped: { at: number; why: string } | null
}

export const onlyEngine = (name: EngineName, config: JudgeConfig): JudgeConfig => {
  const other = name === 'claude' ? 'gemini' : 'claude'
  return { ...config, [other]: { ...config[other], dial: 0 } }
}

export const unpaced = (config: JudgeConfig): JudgeConfig => {
  const noCap = { dailyCalls: Infinity, slowAfterCalls: Infinity }
  return { ...config, claude: { ...config.claude, ...noCap }, gemini: { ...config.gemini, ...noCap }, openEventGapSeconds: 0 }
}

// The posts of the span arrive one by one, and those of the hour before it are only background. The run ends an hour after
// the span, when no post can be asked about any more.
export async function simulate(o: {
  posts: Post[]; span: Span; sources: Source[]; config: JudgeConfig; ask: Ask
  groupMinutes?: number                                      // read all sources together, this far apart
}): Promise<Run> {
  const { posts, span, sources, config, ask, groupMinutes } = o
  const time = new SimulatedTime(span.from), store = new Store(':memory:')
  const queue = makeQueueEmail(store, sources, time)
  const emails: Omit<Sent, 'report'>[] = []
  const asked = { claude: 0, gemini: 0 }, unreadable = new Set<Saved>()
  let stopped: Run['stopped'] = null
  let fault: { error: unknown } | undefined

  // Answers after the time the real call took.
  const engine = (name: EngineName): Engine => ({
    name,
    ask: (input, signal) => new Promise((resolve, reject) => {
      signal.addEventListener('abort', () => reject(new EngineError('other', 'the call was aborted')))
      asked[name]++
      time.hold(ask(name, input).then(saved => {
        if (saved.raw === null) unreadable.add(saved)
        time.setTimeout(() => resolve(saved), saved.ms)
      }, error => {
        if (error instanceof NoAnswer) stopped ??= { at: time.now(), why: error.message }
        else fault ??= { error }
      }))
    }),
  })

  const workers = new Workers({
    store, clock: time, timers: time, config, engines: ENGINES.map(engine), onCapReached: () => {},
    memory: {
      store, now: () => time.now(), onCap: () => {},
      queueEmail: request => {
        queue(request)
        emails.push({ ...request, at: time.now() })
      },
    },
    // The live service goes on after a fault. A result with one in it would be worth nothing.
    log: (_, { error } = {}) => { if (error && !(error instanceof EngineError)) fault ??= { error } },
  })

  // The same as the live reader's rows.
  const add = (posts: Post[]) => {
    const rows = posts.map(post => ({ post, queue: time.now() - post.at <= HOUR && worthJudging(post.text) }))
    store.addPosts(rows, time.now())
    return rows.some(row => row.queue)
  }

  const background = posts.filter(post => post.at >= span.from - HOUR && post.at < span.from).sort((a, b) => a.at - b.at)
  add(background)
  for (const name of ENGINES) store.leaveQueue(name, background, 'answered')
  // With an answer to each, the words don't decide about them either.
  for (const post of background) {
    store.logAnswer({
      by: 'words', source: post.source, postId: post.id, kind: null, area: 'unknown', when: 'unclear', sure: 0, title: '',
      official: false, eventId: null, outcome: 'none', askedAt: span.from - 1, answeredAt: span.from - 1,
    })
  }

  const reads = readsOf(posts.filter(post => post.at >= span.from && post.at < span.to), sources, span.from, groupMinutes)
  const readNext = (i: number) => {
    const read = reads[i]
    if (!read) return
    time.setTimeout(() => {
      readNext(i + 1)
      if (add(read.posts)) workers.kick()
    }, read.at - time.now())
  }
  readNext(0)
  workers.start()

  // All that the workers' tick can act on: a post nobody has answered, or an all-clear that waits for the other engine.
  // Both begin with a read or an answer, never with time alone.
  const hasTicks = () => store.unanswered(time.now() - HOUR).length > 0
    || store.openEvents(time.now()).some(event => event.clearedAt !== null && event.secondKind === null)
  await time.run(span.to + HOUR, hasTicks, () => stopped !== null || fault !== undefined)
  await workers.stop()
  if (fault) throw fault.error

  const answers = store.answersBetween(span.from, Infinity)
  store.close()
  const reportOf = (email: Omit<Sent, 'report'>) => answers.find(({ row, post }) =>
    row.outcome === 'email' && row.eventId === email.eventId && row.answeredAt === email.at && samePost(post, email.post))?.row
  return {
    span, emails: emails.map(email => ({ ...email, report: reportOf(email) })), answers, asked, unreadable: unreadable.size, stopped,
  }
}

// When each post is first seen. The live reader starts its sources a second apart, and each waits its interval from the
// end of one read to the start of the next. If the reads were exactly 15 seconds apart, the workers' waits of a minute,
// which mostly start at a read, would end at the same moment as another, and take its posts along.
function readsOf(posts: Post[], sources: Source[], start: number, groupMinutes?: number): { at: number; posts: Post[] }[] {
  const reads = new Map<number, Post[]>()
  for (const post of posts.toSorted((a, b) => a.at - b.at)) {
    const i = sources.findIndex(source => source.id === post.source)
    const [first, every, took] = groupMinutes ? [start, groupMinutes * MINUTE, 0]
      : [start + i * 1000, sources[i]!.intervalSeconds * 1000 + READ_MS, READ_MS]
    const at = first + Math.max(0, Math.ceil((post.at - first) / every)) * every + took
    reads.set(at, [...reads.get(at) ?? [], post])
  }
  return [...reads].map(([at, posts]) => ({ at, posts })).sort((a, b) => a.at - b.at)
}

export function samePost(a: Post, b: Post): boolean {
  return a.source === b.source && a.id === b.id
}
