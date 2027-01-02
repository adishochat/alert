// Asks both engines about the queued posts, each at its own pace and under its own daily cap, and lets the words decide
// when no engine can answer.
import { HOUR, israelDay, MINUTE, type Clock } from './clock.ts'
import { applyAnswer, LIKE_MS, settleClears, type MemoryDeps } from './events.ts'
import { bar, buildInput, EngineError, oneLine, readHits, type CallResult, type Engine, type JudgeConfig } from './judge.ts'
import type { CallRow, EngineErrorReason, EngineName, EventRow, Post, RecentAlert, Store } from './store.ts'
import { hasAlarmPhrase, onlyMissiles, phraseAlert } from './words.ts'

const BATCH_POSTS = 20
// In longer batches the engines took a first report for old news, because later posts sat beside it.
const BATCH_SPAN_MS = 10 * MINUTE
const BUSY_PAUSE_MS = 5_000
const WORDS_AFTER_MS = 45_000, WORDS_TOO_OLD_MS = 30 * MINUTE, WORDS_QUIET_MS = HOUR, WORDS_TITLE = 40
// For this long after an engine last saw an operation under way, missiles from Iran are the answer to it.
const OPERATION_MS = 12 * HOUR
const TROUBLE_PAUSE_MS = 5_000, TROUBLE_LOGGED_MS = 10 * MINUTE
// For an engine that should have ended its call by itself. Claude needs one second of it to end its program.
const GRACE_MS = 2_000

const STOPPED = Symbol('stopped')
type Failure = EngineErrorReason | typeof STOPPED

export interface EngineStatus {
  on: boolean; capped: boolean; lastOkAt: number | null; failingSince: number | null; reason: string | null
}

// What the waits run on. The replay gives timers of its own, for simulated time.
export interface Timers {
  setTimeout(run: () => void, ms: number): NodeJS.Timeout
  setInterval(run: () => void, ms: number): NodeJS.Timeout
  clearTimeout(timer: NodeJS.Timeout | undefined): void
  clearInterval(timer: NodeJS.Timeout | undefined): void
}

interface Deps {
  store: Store; clock: Clock; config: JudgeConfig; engines: Engine[]
  memory: Omit<MemoryDeps, 'bar' | 'available' | 'askNow'>
  onCapReached: (engine: EngineName) => void
  log?: (event: string, fields?: Record<string, unknown>) => void
  timers?: Timers
}

interface Lane {
  name: EngineName
  engine: Engine | undefined
  calling: AbortController | undefined                   // set during a call
  ended: Promise<void>                                   // when the last call has ended; never rejects
  timer: NodeJS.Timeout | undefined                      // the next moment this engine can do something
  hurried: boolean                                       // askNow: the next call skips the waits
  again: { keys: Set<string>; from: number } | undefined // a batch that failed once, and when it may be tried again
  unsaved: (() => void)[]                                // see save()
  lastCallAt: number | null; lastOkAt: number | null; failingSince: number | null; reason: EngineErrorReason | null
}

// What one call is about. The note is how it's logged if it never ends.
interface Question { posts: Post[]; open: EventRow[]; background: Post[]; recent: RecentAlert[]; note: CallRow }

export class Workers {
  private deps: Deps
  private timers: Timers
  private memory: MemoryDeps
  private lanes: Record<EngineName, Lane>
  private running = false
  private ticking: NodeJS.Timeout | undefined
  // The phrase posts nobody has answered yet: since when, and whether the log says that the quiet hour holds them back.
  private seen = new Map<string, { at: number; heldBack: boolean }>()
  private toldAt = new Map<string, number>()             // when each kind of trouble was last logged

  constructor(deps: Deps) {
    this.deps = deps
    this.timers = deps.timers ?? globalThis
    const { config, memory } = deps
    const tellMemoryError = memory.onError ?? (error => this.log('event memory failing', { error }))
    this.memory = {
      ...memory,
      bar: engine => bar(config[engine].dial, config[engine].middle),
      available: engine => this.canAnswer(engine) && this.lanes[engine].failingSince === null,
      askNow: engine => this.askNow(engine),
      onError: error => this.atMostEvery10Minutes('event memory', () => tellMemoryError(error)),
    }
    this.lanes = { claude: this.makeLane('claude'), gemini: this.makeLane('gemini') }
  }

  start(): void {
    if (this.running) return
    this.running = true
    this.seen.clear()
    this.ticking = this.timers.setInterval(() => {
      settleClears(this.memory)
      this.decideByWords()
    }, 1000)
    this.kick()
  }

  async stop(): Promise<void> {
    this.running = false
    this.timers.clearInterval(this.ticking)
    const lanes = Object.values(this.lanes)
    for (const lane of lanes) {
      this.timers.clearTimeout(lane.timer)
      lane.calling?.abort(STOPPED)
    }
    await Promise.all(lanes.map(lane => lane.ended))
  }

  kick(): void {
    for (const lane of Object.values(this.lanes)) this.look(lane)
    this.decideByWords()
  }

  askNow(engine: EngineName): void {
    this.lanes[engine].hurried = true
    this.look(this.lanes[engine])
  }

  waitFor(engine: EngineName, posts: Post[]): number {
    const { store, config } = this.deps
    const lane = this.lanes[engine], { dailyCalls, slowAfterCalls } = config[engine]
    if (!this.isOn(engine)) return Infinity
    const now = this.now(), calls = this.callsToday(engine)
    if (calls >= dailyCalls) return israelDay(now).end - now
    if (lane.hurried || lane.lastCallAt === null || posts.some(post => hasAlarmPhrase(post.text))) return 0
    const eventOpen = store.openEvents(now).some(event => event.firstEmailAt !== null)
    const gap = 1000 * Math.max(eventOpen ? config.openEventGapSeconds : 0, calls >= slowAfterCalls ? config.slowGapSeconds : 0)
    return Math.max(0, lane.lastCallAt + gap - now)
  }

  async test(engine: EngineName): Promise<void> {
    const lane = this.lanes[engine]
    if (!this.running || lane.calling) return
    const post = { source: 'test', id: '0', at: this.now(), text: 'בדיקת מערכת: אין אירוע ביטחוני', url: '' }
    let question: Question
    try {
      this.settle(lane)
      if (!this.canAnswer(engine)) return
      question = this.prepare(lane, [post], true)
    } catch (error) {
      return this.trouble('store failing', error, engine)
    }
    await this.call(lane, async calling => { await this.ask(lane, question, calling) })
  }

  status(engine: EngineName): EngineStatus {
    const { lastOkAt, failingSince, reason } = this.lanes[engine]
    return { on: this.isOn(engine), capped: this.isCapped(engine), lastOkAt, failingSince, reason }
  }

  // An engine's queue

  private makeLane(name: EngineName): Lane {
    const { store, engines } = this.deps
    const lane: Lane = {
      name, engine: engines.find(engine => engine.name === name), calling: undefined, ended: Promise.resolve(),
      timer: undefined, hurried: false, again: undefined, unsaved: [],
      lastCallAt: null, lastOkAt: null, failingSince: null, reason: null,
    }
    for (const call of store.callsSince(name, 0)) learn(lane, call)
    return lane
  }

  private isOn(engine: EngineName): boolean {
    return this.lanes[engine].engine !== undefined && this.deps.config[engine].dial > 0
  }

  // Calls refused for the sign-in or a limit used nothing. If they counted, an engine whose sign-in was repaired at noon
  // would still stay off until midnight.
  private callsToday(engine: EngineName): number {
    return this.deps.store.callsSince(engine, israelDay(this.now()).start)
      .filter(call => call.error !== 'login' && call.error !== 'limit').length
  }

  private isCapped(engine: EngineName): boolean {
    return this.callsToday(engine) >= this.deps.config[engine].dailyCalls
  }

  private canAnswer(engine: EngineName): boolean {
    return this.isOn(engine) && !this.isCapped(engine)
  }

  // Starts the engine's next call, or sets its timer for when that may begin. Every change comes here, and nothing polls.
  private look(lane: Lane): void {
    this.timers.clearTimeout(lane.timer)
    if (!this.running || lane.calling) return
    let wait: number
    try {
      this.settle(lane)
      wait = this.askIfDue(lane)
    } catch (error) {
      this.trouble('store failing', error, lane.name)
      wait = TROUBLE_PAUSE_MS
    }
    if (wait > 0 && wait < Infinity) lane.timer = this.timers.setTimeout(() => this.look(lane), wait)
  }

  // Returns how long to wait before looking again; 0 when a call has begun, and Infinity when there's nothing to wait for.
  private askIfDue(lane: Lane): number {
    const now = this.now()
    // The machine's clock may have been set back meanwhile.
    if (lane.lastCallAt !== null) lane.lastCallAt = Math.min(lane.lastCallAt, now)
    if (lane.again) lane.again.from = Math.min(lane.again.from, now + BUSY_PAUSE_MS)
    // An engine that is off comes this far too, so that its queue can't grow for months.
    const queue = this.withoutExpired(lane)
    if (this.isOn(lane.name) && this.isCapped(lane.name)) {
      lane.again = undefined
      this.tellCapReached(lane.name)
    }
    // New posts don't join a second try. Its own may have expired meanwhile.
    const failedOnce = queue.filter(post => lane.again?.keys.has(keyOf(post)))
    if (!failedOnce.length) lane.again = undefined
    const secondTry = lane.again !== undefined
    const posts = secondTry ? failedOnce : nextBatch(queue)
    if (!posts.length) {
      lane.hurried = false
      return Infinity
    }
    // The whole queue counts, so that an alarm phrase also hurries the batches before its own.
    const wait = lane.again ? Math.max(0, lane.again.from - now) : this.waitFor(lane.name, queue)
    if (wait > 0) return wait
    const question = this.prepare(lane, posts, false)
    lane.again = undefined
    // A second try skips the waits anyway, so askNow stays for the call after it.
    if (!secondTry) lane.hurried = false
    void this.call(lane, calling => this.askAbout(lane, question, calling, secondTry))
    return 0
  }

  private withoutExpired(lane: Lane): Post[] {
    const { store } = this.deps
    const now = this.now()
    const isOld = (post: Post) => now - post.at > HOUR
    const queue = store.queued(lane.name)
    if (queue.some(isOld)) store.leaveQueue(lane.name, queue.filter(isOld), 'expired')
    return queue.filter(post => !isOld(post))
  }

  private tellCapReached(engine: EngineName): void {
    const { store, onCapReached } = this.deps
    const key = `cap:${engine}`, day = String(israelDay(this.now()).start)
    if (store.getValue(key) === day) return
    store.setValue(key, day)
    const failed = (error: unknown) => this.trouble('onCapReached failing', error, engine)
    try {
      // It may be async, and a rejection nobody handles ends the process.
      const result: unknown = onCapReached(engine)
      if (result instanceof Promise) result.catch(failed)
    } catch (error) {
      failed(error)
    }
  }

  // A call

  // All that a call needs from the store. If this throws, no call is made and no try is used up.
  private prepare(lane: Lane, posts: Post[], test: boolean): Question {
    const { store } = this.deps
    const at = this.now()
    const open = test ? [] : store.openEvents(at), background = test ? [] : store.background(at - HOUR, posts)
    const recent = test ? [] : store.recentAlerts(at - LIKE_MS)
    // A call counts from the moment it starts, also when a stop or a crash cuts it off.
    const note: CallRow = {
      engine: lane.name, at, ms: 0, error: 'other', posts: posts.length, tokensIn: 0, tokensOut: 0, test,
    }
    store.setValue(noteKey(lane), JSON.stringify(note))
    return { posts, open, background, recent, note }
  }

  private logCall(lane: Lane, call: CallRow): void {
    const { store } = this.deps
    store.tx(() => {
      store.logCall(call)
      store.setValue(noteKey(lane), null)
    })
  }

  // Before a call: everything about the calls before it goes into the log, or it throws.
  private settle(lane: Lane): void {
    this.writeUnsaved(lane)
    const note = this.deps.store.getValue(noteKey(lane))
    if (note === null) return
    const cutOff: CallRow = JSON.parse(note)
    this.logCall(lane, cutOff)
    learn(lane, cutOff)
  }

  private call(lane: Lane, run: (calling: AbortController) => Promise<void>): Promise<void> {
    const calling = lane.calling = new AbortController()
    return lane.ended = run(calling).catch(error => this.trouble('engine failing', error, lane.name)).then(() => {
      lane.calling = undefined
      this.look(lane)
      this.decideByWords()
    })
  }

  private async askAbout(lane: Lane, question: Question, calling: AbortController, secondTry: boolean): Promise<void> {
    const { posts } = question
    const failure = await this.ask(lane, question, calling)
    if (failure === null || failure === STOPPED) return
    // After these two, a second try would only fail again.
    if (secondTry || failure === 'login' || failure === 'limit')
      return this.save(lane, () => this.deps.store.leaveQueue(lane.name, posts, 'failed'))
    lane.again = { keys: new Set(posts.map(keyOf)), from: this.now() + (failure === 'busy' ? BUSY_PAUSE_MS : 0) }
  }

  // One call, its answer applied and the call logged. Returns why it failed, or null; it never throws.
  private async ask(lane: Lane, question: Question, calling: AbortController): Promise<Failure | null> {
    const { posts, open, background, recent, note } = question, { engine: name, at: askedAt } = note
    let result: CallResult | undefined, failure: EngineErrorReason | null = null
    try {
      result = await this.answerInTime(lane, buildInput(askedAt, posts, open, background, recent), calling)
      const { hits, dropped } = readHits(result.raw, posts)
      if (dropped.length) this.log('answer entries dropped', { engine: name, dropped })
      // Not in a transaction of its own: askNow and onCap would run before the save.
      if (!note.test) applyAnswer(this.memory, { by: name, askedAt, posts, hits })
    } catch (error) {
      // For the next start: the posts stay queued, and the note is logged.
      if (calling.signal.reason === STOPPED) return STOPPED
      failure = this.reasonOf(lane, calling, error)
    }
    const call: CallRow = {
      ...note, ms: this.now() - askedAt, error: failure,
      tokensIn: whole(result?.tokensIn), tokensOut: whole(result?.tokensOut),
    }
    learn(lane, call)
    this.save(lane, () => this.logCall(lane, call))
    return failure
  }

  // Engines end their own calls. One that doesn't is given up, so that it can't hold up its queue or a stop for good.
  private async answerInTime(lane: Lane, input: string, calling: AbortController): Promise<CallResult> {
    const { signal } = calling
    const limit = this.deps.config[lane.name].timeoutSeconds * 1000 + GRACE_MS
    const overdue = this.timers.setTimeout(() => calling.abort(new EngineError('timeout', 'the engine did not end its call')), limit)
    const { promise: givenUp, reject } = Promise.withResolvers<never>()
    let giveUp: NodeJS.Timeout | undefined
    const onAbort = () => { giveUp = this.timers.setTimeout(() => reject(signal.reason), GRACE_MS) }
    signal.addEventListener('abort', onAbort)
    try {
      return await Promise.race([lane.engine!.ask(input, signal), givenUp])
    } finally {
      this.timers.clearTimeout(overdue)
      this.timers.clearTimeout(giveUp)
      signal.removeEventListener('abort', onAbort)
    }
  }

  private reasonOf(lane: Lane, calling: AbortController, error: unknown): EngineErrorReason {
    const cause: unknown = calling.signal.aborted ? calling.signal.reason : error
    const known = cause instanceof EngineError
    // An engine has only a few messages, and each says something else about what's wrong.
    this.trouble('engine failing', cause, lane.name, known ? cause.message : '')
    return known ? cause.reason : 'other'
  }

  // What can't be written now is written before the engine is asked again: the cap counts the calls in the log, and a
  // batch that can't leave the queue would be asked about over and over.
  private save(lane: Lane, write: () => void): void {
    lane.unsaved.push(write)
    try {
      this.writeUnsaved(lane)
    } catch (error) {
      this.trouble('store failing', error, lane.name)
    }
  }

  private writeUnsaved(lane: Lane): void {
    for (let write; (write = lane.unsaved[0]); lane.unsaved.shift()) write()
  }

  // The words

  // Decides about the phrase posts that no engine can still answer, or that nobody has answered in time.
  private decideByWords(): void {
    if (!this.running) return
    this.guarded(() => {
      const now = this.now()
      const waiting = this.deps.store.unanswered(now - WORDS_TOO_OLD_MS).filter(({ post }) => phraseAlert(post.text))
      const before = this.seen
      this.seen = new Map()
      for (const { post } of waiting) {
        const seen = before.get(keyOf(post)) ?? { at: now, heldBack: false }
        // The machine's clock may have been set back meanwhile.
        seen.at = Math.min(seen.at, now)
        this.seen.set(keyOf(post), seen)
      }
      if (!waiting.length) return
      const able = Object.values(this.lanes).map(lane => lane.name).filter(engine => this.canAnswer(engine))
      for (const { post, queuedFor } of waiting) {
        const seen = this.seen.get(keyOf(post))!
        const inTime = now - seen.at < WORDS_AFTER_MS
        if (inTime && queuedFor.some(engine => able.includes(engine))) continue
        this.guarded(() => {
          if (!this.wordsAreQuiet(post)) return this.sendByWords(post)
          if (!seen.heldBack) this.log('words held back', { source: post.source, post: post.id })
          seen.heldBack = true
        })
      }
    })
  }

  // By the post's time and not by the time now: at the end of the quiet hour, the last posts in it would send after all.
  private wordsAreQuiet(post: Post): boolean {
    const { store } = this.deps
    if (onlyMissiles(post.text) && store.hasPlanned(post.at - OPERATION_MS)) return true
    return store.openEvents(this.now())
      .some(event => event.firstEmailAt !== null && post.at - event.lastRelatedAt < WORDS_QUIET_MS)
  }

  private sendByWords(post: Post): void {
    applyAnswer(this.memory, {
      by: 'words', askedAt: this.now(), posts: [post],
      hits: [{
        post, kind: 'new', event: null, area: 'unknown', when: 'now', sure: 100, title: oneLine(post.text, WORDS_TITLE),
        official: false, like: null, planned: false,
      }],
    })
  }

  private guarded(run: () => void): void {
    try {
      run()
    } catch (error) {
      this.trouble('words failing', error)
    }
  }

  // Shared

  private now(): number {
    return this.deps.clock.now()
  }

  private trouble(event: string, error: unknown, engine?: EngineName, message = ''): void {
    this.atMostEvery10Minutes(`${event} ${engine} ${message}`, () => this.log(event, { engine, error }))
  }

  // Some trouble comes back every second.
  private atMostEvery10Minutes(kind: string, tell: () => void): void {
    const now = this.now(), last = this.toldAt.get(kind)
    if (last !== undefined && now - last < TROUBLE_LOGGED_MS) return
    this.toldAt.set(kind, now)
    tell()
  }

  private log(event: string, fields?: Record<string, unknown>): void {
    try {
      this.deps.log?.(event, fields)
    } catch {
      // The work goes on without the line.
    }
  }
}

function learn(lane: Lane, call: CallRow): void {
  lane.lastCallAt = call.at
  lane.reason = call.error
  if (call.error === null) {
    lane.lastOkAt = call.at
    lane.failingSince = null
  } else lane.failingSince ??= call.at
}

function nextBatch(queue: Post[]): Post[] {
  return queue.filter(post => post.at - queue[0]!.at < BATCH_SPAN_MS).slice(0, BATCH_POSTS)
}

// The log takes nothing but whole numbers, and a call that can't be logged stops its engine.
const whole = (count: unknown) => Number.isSafeInteger(count) ? count as number : 0

const noteKey = (lane: Lane) => `call:${lane.name}`

const keyOf = (post: Post) => JSON.stringify([post.source, post.id])
