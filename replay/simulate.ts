// Runs the service's own workers and event memory over past posts, in simulated time. Nothing here can send mail: an
// email ends as a row in a database that is thrown away.
import { createHash } from 'node:crypto'
import { setTimeout as realSleep } from 'node:timers/promises'
import { HOUR, MINUTE, type Clock } from '../src/clock.ts'
import { makeQueueEmail } from '../src/email.ts'
import type { EmailRequest } from '../src/events.ts'
import { RETRY_BEFORE_MS } from '../src/gemini.ts'
import { answerSchema, EngineError, readHits, type CallResult, type Engine, type JudgeConfig } from '../src/judge.ts'
import { nameOf, type Source } from '../src/sources.ts'
import { Store, type AnswerRow, type EngineErrorReason, type EngineName, type Post } from '../src/store.ts'
import { worthJudging } from '../src/words.ts'
import { Workers, type Timers } from '../src/workers.ts'
import { appendRecord, readRecords, type Span } from './fetch.ts'

const ENGINES = ['claude', 'gemini'] as const
const NAMES = { claude: 'Claude', gemini: 'Gemini' }
const SETTINGS = { claude: 'CLAUDE_BIN', gemini: 'GEMINI_MCP_URL' }

// The answers

export interface FailedTry { reason: EngineErrorReason; ms: number }
// `raw` is null for an answer that couldn't be read. `ms` is the time of all the tries, and `failed` are those before it.
export interface Saved {
  raw: unknown; ms: number; tokensIn: number; tokensOut: number; failed: FailedTry[]
  isReplaced?: true                                          // not in the file: the first and the last answer differ
}
export type Ask = (engine: EngineName, input: string) => Promise<Saved>

// Why there is no answer. The run stops there.
export class NoAnswer extends Error {}

const PAUSES_MS = [5_000, 15_000, 30_000, 60_000]            // between the tries of a call that failed
// The service makes two tries as well.
const UNREADABLE_TRIES = 2

// Gives the saved answer to a question, or asks the engine if a new call is allowed. Every new call counts, also one that
// fails, and every answer and failed try is saved as soon as it's there. A clean answer is never asked for again.
export class Answers {
  readonly made: Record<EngineName, number> = { claude: 0, gemini: 0 }
  private o: {
    path: string; config: JudgeConfig; instructions: Record<EngineName, string>; engines: Engine[]; maxCalls: number
    askAgain?: string                                        // the command that asks doubtful questions once more
    stopping?: AbortSignal                                   // once aborted, no new call begins
    elapsed?: () => number; sleep?: (ms: number) => Promise<unknown>; print?: (line: string) => void
  }
  private saved = new Map<string, Saved>()                   // the last answer to each question
  private first = new Map<string, Saved>()
  private failed = new Map<string, FailedTry[]>()            // since the question's last answer
  private done = new Set<string>()                           // not to be asked again by this command
  private givenUp: Partial<Record<EngineName, string>> = {}
  private broken: { error: unknown } | undefined             // why nothing can be saved

  constructor(o: Answers['o']) {
    this.o = o
    for (const { key, engine, failedTry, stillDoubtful, finished, ...saved } of readRecords(o.path)) {
      if (finished) {
        if (finished === o.askAgain) this.done.clear()
      } else if (failedTry) this.failedTries(key).push(failedTry)
      else {
        this.failed.delete(key)
        if (!stillDoubtful) this.keep(key, saved)
        else if (stillDoubtful === o.askAgain) this.done.add(key)
      }
    }
  }

  // The last answers. A doubtful one is asked for once more, if the command does that.
  readonly ask: Ask = async (name, input) => {
    const key = this.keyOf(name, input), old = this.saved.get(key)
    if (old && !(this.o.askAgain && !this.done.has(key) && doubtsAbout(name, input, old).length)) return old
    const answer = await this.askNow(key, name, input, old)
    this.done.add(key)
    return answer
  }

  // The first answers, as if nothing had been asked again.
  readonly askFirst: Ask = async (name, input) => {
    const key = this.keyOf(name, input)
    return this.first.get(key) ?? this.askNow(key, name, input)
  }

  private async askNow(key: string, name: EngineName, input: string, old?: Saved): Promise<Saved> {
    const { sleep = realSleep } = this.o
    const failed = this.failedTries(key)
    // A doubtful answer never takes the place of another.
    const settle = (answer: Saved): Saved => {
      if (old && doubtsAbout(name, input, answer).length) {
        this.leave(key, name)
        return old
      }
      this.append({ key, engine: name, ...answer })
      this.keep(key, answer)
      this.failed.delete(key)
      return answer
    }
    for (let tries = 1; ; tries++) {
      let engine = this.engineFor(name)
      if (tries > 1) {
        await sleep(PAUSES_MS[tries - 2]!)
        engine = this.engineFor(name)
      }
      const tried = await this.call(engine, input)
      const ms = failed.reduce((sum, one) => sum + one.ms, tried.ms)
      if ('result' in tried) {
        const { raw, tokensIn, tokensOut } = tried.result
        return settle({ raw, ms, tokensIn, tokensOut, failed })
      }
      const { reason } = tried
      // A refusal is no failed try: the engine wasn't asked, and the replay needs far more calls a day than the service.
      const isRefused = reason === 'login' || reason === 'limit'
      if (!isRefused) {
        this.append({ key, engine: name, failedTry: tried })
        failed.push(tried)
      }
      // Saved too: the engine did answer, and without this the run might never get past the question.
      if (failed.filter(one => one.reason === 'bad_answer').length >= UNREADABLE_TRIES)
        return settle({ raw: null, ms, tokensIn: 0, tokensOut: 0, failed })
      if (isRefused || tries > PAUSES_MS.length) {
        this.givenUp[name] = `${NAMES[name]} can't answer now (${reason}). Run the same command again later.`
        // Or the next run would get no further than this question.
        if (old && !isRefused) this.leave(key, name)
      }
    }
  }

  private keep(key: string, answer: Saved): void {
    const first = this.first.get(key)
    if (first) first.isReplaced = answer.isReplaced = true
    else this.first.set(key, answer)
    this.saved.set(key, answer)
  }

  // The command got to its end. The next one like it may ask the questions that are still doubtful once more.
  finished(): void {
    if (this.o.askAgain) this.append({ finished: this.o.askAgain })
  }

  // Asked again, and as doubtful as before. Saved, because a command that was stopped goes on with the others.
  private leave(key: string, engine: EngineName): void {
    this.append({ key, engine, stillDoubtful: this.o.askAgain })
    this.done.add(key)
  }

  private async call(engine: Engine, input: string): Promise<{ result: CallResult; ms: number } | FailedTry> {
    const { elapsed = () => performance.now() } = this.o
    this.made[engine.name]++
    if ((this.made.claude + this.made.gemini) % 25 === 0)
      this.o.print?.(`  new calls so far: claude ${this.made.claude}, gemini ${this.made.gemini}`)
    const startedAt = elapsed()
    const took = () => Math.max(1, Math.round(elapsed() - startedAt))
    try {
      const result = await engine.ask(input, new AbortController().signal)
      readHits(result.raw, [])                               // throws if the workers couldn't read it
      return { result, ms: took() }
    } catch (error) {
      return { reason: error instanceof EngineError ? error.reason : 'other', ms: took() }
    }
  }

  // The engine, if it may be asked.
  private engineFor(name: EngineName): Engine {
    if (this.broken) throw this.broken.error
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

  // What can't be saved would be asked again, so then nothing more is asked at all.
  private append(record: object): void {
    try {
      appendRecord(this.o.path, record)
    } catch (error) {
      this.broken = { error }
      throw error
    }
  }

  private failedTries(key: string): FailedTry[] {
    if (!this.failed.has(key)) this.failed.set(key, [])
    return this.failed.get(key)!
  }

  // Everything that can change the answer. The dials aren't in it.
  private keyOf(name: EngineName, input: string): string {
    const { model, effort } = this.o.config[name]
    return createHash('sha256')
      .update(JSON.stringify([name, model, effort, this.o.instructions[name], answerSchema, input])).digest('hex')
  }
}

// Why the service couldn't have used this answer, or not all of it, or wouldn't have had it.
export type Doubt = 'unreadable' | 'dropped' | 'late'
function doubtsAbout(name: EngineName, input: string, { raw, failed }: Saved): Doubt[] {
  if (raw === null) return ['unreadable']
  const isWhole = !readHits(raw, JSON.parse(input).posts).dropped.length
  return [...(isWhole ? [] : ['dropped' as const]), ...(isInTime(name, failed) ? [] : ['late' as const])]
}

// Whether the service would have had this answer too. It asks at most twice, and its Gemini repeats a busy request once.
function isInTime(name: EngineName, failed: FailedTry[]): boolean {
  let tries = 0
  for (let call = 1; call <= 2; call++) {
    const first = failed[tries]
    if (name === 'gemini' && first?.reason === 'busy' && first.ms < RETRY_BEFORE_MS) tries++
    if (tries >= failed.length) return true
    tries++
  }
  return false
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

// About what a channel's page takes. Not a round number: with 500, a read could end just when a wait that began at
// another read is over, and which of the two comes first would be chance.
export const READ_MS = 617

export interface Sent extends EmailRequest { at: number; report: AnswerRow | undefined }   // report: the answer that sent it
// `at`: when the question was asked, or for dropped entries when the answer came.
export interface Problem { kind: Doubt; at: number }
export interface Run {
  span: Span
  emails: Sent[]
  answers: { row: AnswerRow; post: Post; seenAt: number }[]
  asked: Record<EngineName, number>                          // how many questions each engine got, saved answers included
  problems: Problem[]
  doubtful: Set<Saved>                                       // the answers with a problem, or two
  replaced: Record<EngineName, Set<string>>                  // the questions whose first answer another took the place of
  stopped: { at: number; why: string } | null
  // The same run with the first answers only, where some were replaced.
  first?: Run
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
  const asked = { claude: 0, gemini: 0 }, replaced = { claude: new Set<string>(), gemini: new Set<string>() }
  const given = new Map<Saved, Problem[]>()
  let stopped: Run['stopped'] = null
  let fault: { error: unknown } | undefined

  // Answers after the time that all the real tries took.
  const engine = (name: EngineName): Engine => ({
    name,
    ask: (input, signal) => new Promise((resolve, reject) => {
      signal.addEventListener('abort', () => reject(new EngineError('other', 'the call was aborted')))
      const at = time.now()
      time.hold(ask(name, input).then(saved => {
        // The workers ask again about an answer they can't read, so each time takes one try, and it's one question.
        time.setTimeout(() => resolve(saved), saved.raw === null ? saved.failed.at(-1)!.ms : saved.ms)
        if (given.has(saved)) return
        asked[name]++
        if (saved.isReplaced) replaced[name].add(input)
        given.set(saved, doubtsAbout(name, input, saved).map(kind => ({ kind, at: kind === 'dropped' ? at + saved.ms : at })))
      }, error => {
        if (error instanceof NoAnswer) stopped ??= { at: time.now(), why: error.message }
        else fault ??= { error }
      }))
    }),
  })

  // Each try has ended in time. Several together may take longer than the workers wait for one.
  const patient: JudgeConfig = {
    ...config, claude: { ...config.claude, timeoutSeconds: Infinity }, gemini: { ...config.gemini, timeoutSeconds: Infinity },
  }
  const workers = new Workers({
    store, clock: time, timers: time, config: patient, engines: ENGINES.map(engine), onCapReached: () => {},
    memory: {
      store, now: () => time.now(), channelOf: id => nameOf(sources, id), onCap: () => {},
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
    span, emails: emails.map(email => ({ ...email, report: reportOf(email) })), answers, asked,
    problems: [...given.values()].flat(), doubtful: new Set([...given.keys()].filter(saved => given.get(saved)!.length)), replaced, stopped,
  }
}

// When each post is first seen. The live reader starts its sources a second apart, and each waits its interval from the
// end of one read to the start of the next.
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
