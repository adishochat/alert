// Asks both engines about the queued posts, each at its own pace and under its own daily cap, and lets the words decide
// when no engine can answer.
import { HOUR, israelDay, MINUTE, type Clock } from './clock.ts'
import { applyAnswer, settleClears, type MemoryDeps } from './events.ts'
import { bar, buildInput, EngineError, oneLine, readHits, type CallResult, type Engine, type JudgeConfig } from './judge.ts'
import type { CallRow, EngineErrorReason, EngineName, Post, Store } from './store.ts'
import { hasAlarmPhrase, phraseAlert } from './words.ts'

const BATCH_POSTS = 20
// In longer batches the engines took a first report for old news, because later posts sat beside it.
const BATCH_SPAN_MS = 10 * MINUTE
const BUSY_PAUSE_MS = 5_000
const WORDS_AFTER_MS = 45_000, WORDS_TOO_OLD_MS = 30 * MINUTE, WORDS_QUIET_MS = HOUR, WORDS_TITLE = 40
const TROUBLE_PAUSE_MS = 5_000, TROUBLE_LOGGED_MS = 10 * MINUTE
// For an engine that should have ended its call by itself. Claude needs one second of it to end its program.
const GRACE_MS = 2_000

const STOPPED = Symbol('stopped')
type Failure = EngineErrorReason | typeof STOPPED

export interface EngineStatus {
  on: boolean; capped: boolean; lastOkAt: number | null; failingSince: number | null; reason: string | null
}

interface Deps {
  store: Store; clock: Clock; config: JudgeConfig; engines: Engine[]
  memory: Omit<MemoryDeps, 'bar' | 'available' | 'askNow'>
  onCapReached: (engine: EngineName) => void
  log?: (event: string, fields?: Record<string, unknown>) => void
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

export class Workers {
  private deps: Deps
  private memory: MemoryDeps
  private lanes: Record<EngineName, Lane>
  private running = false
  private ticking: NodeJS.Timeout | undefined
  private firstSeen = new Map<string, number>()          // phrase posts nobody has answered yet
  private toldAt = new Map<string, number>()             // when each kind of trouble was last logged

  constructor(deps: Deps) {
    this.deps = deps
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
    this.firstSeen.clear()
    this.ticking = setInterval(() => {
      settleClears(this.memory)
      this.decideByWords()
    }, 1000)
    this.kick()
  }

  async stop(): Promise<void> {
    this.running = false
    clearInterval(this.ticking)
    const lanes = Object.values(this.lanes)
    for (const lane of lanes) {
      clearTimeout(lane.timer)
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
    try {
      this.writeUnsaved(lane)
      if (!this.canAnswer(engine)) return
    } catch (error) {
      return this.trouble('store failing', error, engine)
    }
    const post = { source: 'test', id: '0', at: this.now(), text: 'בדיקת מערכת: אין אירוע ביטחוני', url: '' }
    await this.call(lane, async calling => { await this.ask(lane, [post], calling, true) })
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
    clearTimeout(lane.timer)
    if (!this.running || lane.calling) return
    let wait: number
    try {
      this.writeUnsaved(lane)
      wait = this.askIfDue(lane)
    } catch (error) {
      this.trouble('store failing', error, lane.name)
      wait = TROUBLE_PAUSE_MS
    }
    if (wait > 0 && wait < Infinity) lane.timer = setTimeout(() => this.look(lane), wait)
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
    lane.again = undefined
    // A second try skips the waits anyway, so askNow stays for the call after it.
    if (!secondTry) lane.hurried = false
    void this.call(lane, calling => this.askAbout(lane, posts, calling, secondTry))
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

  private call(lane: Lane, run: (calling: AbortController) => Promise<void>): Promise<void> {
    const calling = lane.calling = new AbortController()
    return lane.ended = run(calling).catch(error => this.trouble('engine failing', error, lane.name)).then(() => {
      lane.calling = undefined
      this.look(lane)
      this.decideByWords()
    })
  }

  private async askAbout(lane: Lane, posts: Post[], calling: AbortController, secondTry: boolean): Promise<void> {
    const failure = await this.ask(lane, posts, calling)
    if (failure === null || failure === STOPPED) return
    // After these two, a second try would only fail again.
    if (secondTry || failure === 'login' || failure === 'limit')
      return this.save(lane, () => this.deps.store.leaveQueue(lane.name, posts, 'failed'))
    lane.again = { keys: new Set(posts.map(keyOf)), from: this.now() + (failure === 'busy' ? BUSY_PAUSE_MS : 0) }
  }

  // One call, its answer applied and the call logged. Returns why it failed, or null; it never throws.
  private async ask(lane: Lane, posts: Post[], calling: AbortController, test = false): Promise<Failure | null> {
    const { store } = this.deps, { name } = lane
    const askedAt = this.now()
    let result: CallResult | undefined, failure: EngineErrorReason | null = null
    try {
      const input = test ? buildInput(askedAt, posts, [], [])
        : buildInput(askedAt, posts, store.openEvents(askedAt), store.background(askedAt - HOUR, posts))
      result = await this.answerInTime(lane, input, calling)
      const { hits, dropped } = readHits(result.raw, posts)
      if (dropped.length) this.log('answer entries dropped', { engine: name, dropped })
      // Not in a transaction of its own: askNow and onCap would run before the save.
      if (!test) applyAnswer(this.memory, { by: name, askedAt, posts, hits })
    } catch (error) {
      // The posts stay queued for the next start.
      if (calling.signal.reason === STOPPED) return STOPPED
      failure = this.reasonOf(lane, calling, error)
    }
    const call: CallRow = {
      engine: name, at: askedAt, ms: this.now() - askedAt, error: failure, posts: posts.length,
      tokensIn: whole(result?.tokensIn), tokensOut: whole(result?.tokensOut), test,
    }
    learn(lane, call)
    this.save(lane, () => store.logCall(call))
    return failure
  }

  // Engines end their own calls. One that doesn't is given up, so that it can't hold up its queue or a stop for good.
  private async answerInTime(lane: Lane, input: string, calling: AbortController): Promise<CallResult> {
    const { signal } = calling
    const limit = this.deps.config[lane.name].timeoutSeconds * 1000 + GRACE_MS
    const overdue = setTimeout(() => calling.abort(new EngineError('timeout')), limit)
    const { promise: givenUp, reject } = Promise.withResolvers<never>()
    let giveUp: NodeJS.Timeout | undefined
    const onAbort = () => { giveUp = setTimeout(() => reject(signal.reason), GRACE_MS) }
    signal.addEventListener('abort', onAbort)
    try {
      return await Promise.race([lane.engine!.ask(input, signal), givenUp])
    } finally {
      clearTimeout(overdue)
      clearTimeout(giveUp)
      signal.removeEventListener('abort', onAbort)
    }
  }

  private reasonOf(lane: Lane, calling: AbortController, error: unknown): EngineErrorReason {
    if (calling.signal.aborted) return 'timeout'
    if (error instanceof EngineError) return error.reason
    this.trouble('engine failing', error, lane.name)
    return 'other'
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
      this.firstSeen = new Map(waiting.map(({ post }) => [keyOf(post), this.firstSeen.get(keyOf(post)) ?? now]))
      if (!waiting.length) return
      const able = Object.values(this.lanes).map(lane => lane.name).filter(engine => this.canAnswer(engine))
      for (const { post, queuedFor } of waiting) {
        const inTime = now - this.firstSeen.get(keyOf(post))! < WORDS_AFTER_MS
        if (inTime && queuedFor.some(engine => able.includes(engine))) continue
        this.guarded(() => { if (!this.wordsAreQuiet(post)) this.sendByWords(post) })
      }
    })
  }

  // By the post's time and not by the time now: at the end of the quiet hour, the last posts in it would send after all.
  private wordsAreQuiet(post: Post): boolean {
    return this.deps.store.openEvents(this.now())
      .some(event => event.firstEmailAt !== null && post.at - event.lastRelatedAt < WORDS_QUIET_MS)
  }

  private sendByWords(post: Post): void {
    applyAnswer(this.memory, {
      by: 'words', askedAt: this.now(), posts: [post],
      hits: [{
        post, kind: 'new', event: null, area: 'unknown', when: 'now', sure: 100, title: oneLine(post.text, WORDS_TITLE),
        official: false,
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

  private trouble(event: string, error: unknown, engine?: EngineName): void {
    this.atMostEvery10Minutes(`${event} ${engine}`, () => this.log(event, { engine, error }))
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

const keyOf = (post: Post) => JSON.stringify([post.source, post.id])
