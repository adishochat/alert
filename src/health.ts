// Decides whether the service is healthy, tests an engine that no real call has shown to work, and tells the owner once
// about each problem.
import { hhmm, HOUR, israelDay, MINUTE, type Clock } from './clock.ts'
import type { Reader, SourceStatus } from './reader.ts'
import { ResendCheck, type ResendTrouble } from './resend-check.ts'
import { ResendError, type Resend } from './resend.ts'
import type { Settings } from './settings.ts'
import type { EmailRow, EngineErrorReason, EngineName, Store } from './store.ts'
import type { EngineStatus, Workers } from './workers.ts'

const ENGINES = ['claude', 'gemini'] as const
const NAMES = { claude: 'Claude', gemini: 'Gemini' }
const DAY = 24 * HOUR
const READ_WITHIN_MS = 3 * MINUTE
const SOURCE_AFTER_MS = HOUR, TELEGRAM_AFTER_MS = 10 * MINUTE
const SOURCE_RECOVERED_AFTER_MS = DAY
// The reader counts a post it can't save as a failed source. It may wait this long before its next read.
const AFTER_DATABASE_MS = 5 * MINUTE
const ENGINE_AFTER = { claude: [10 * MINUTE, '10 minutes'], gemini: [6 * HOUR, '6 hours'] } as const
// Timers don't ring to the millisecond. Without this, a test due every minute could run every second minute.
const SLACK_MS = 5_000
const PING_LIMIT_MS = 10_000
const DATABASE_AFTER_MS = 10 * MINUTE, DATABASE_RECOVERED_AFTER_MS = 10 * MINUTE
const NOT_OUT_AFTER_MS = 5 * MINUTE                      // for an alert and for a notice
const STALE_AFTER_MS = 4 * HOUR, LONGEST_LOOK_MS = 5 * MINUTE
// These come and go, so there are at least 3 hours between two notices for one of them.
const HELD_BACK = new Set<NoticeKey>(['telegram', 'stale', 'claude', 'gemini', 'resend', 'database'])
const AGAIN_AFTER_MS = 3 * HOUR
const TROUBLE_LOGGED_MS = 10 * MINUTE

// Anyone may read these, so they name no source and repeat no error.
const NOT_READ = 'no source read for 3 minutes'
const NO_ENGINE = 'no engine is answering'
const REFUSED = 'the mail service refused the last check'
const NO_DATABASE = 'the database is not working'
const NOT_FRESH = 'no fresh post for 4 hours'
const ALERT_NOT_OUT = 'an alert has not gone out'
const NOTICE_NOT_OUT = 'a notice to the owner has not gone out'

export interface HealthAnswer { healthy: boolean; reasons: string[]; lastReadAt: number | null; mailMode: 'log' | 'resend' }
export type NoticeKey = `source:${string}` | `send-failed:${number}` | 'telegram' | 'stale' | 'claude' | 'gemini'
  | 'claude-cap' | 'gemini-cap' | 'email-cap' | 'resend' | 'database' | 'confirmations-cap' | 'list-full'

interface Notice { since: number; sent: boolean; text: string; kind?: ResendTrouble }
interface Told { at: number; kind?: ResendTrouble }      // the last notice sent for a key

interface Deps {
  reader: Pick<Reader, 'status' | 'lastFreshAt'>; workers: Pick<Workers, 'status' | 'test'>; resend: Resend | null
  store: Store; settings: Settings; clock: Clock; ping: (url: string) => Promise<void>
  log?: (event: string, fields?: Record<string, unknown>) => void
}

export class Health {
  private deps: Deps
  private resend: Resend | null                          // null when nothing is sent, so there is nothing to check
  private resendCheck: ResendCheck | null
  private startedAt: number
  private running = false
  // The open notices, and the last one sent for each key. Kept as one stored value; once that has been read, this copy
  // is the one that counts.
  private notices = new Map<NoticeKey, Notice>()
  private told = new Map<NoticeKey, Told>()
  private loaded = false
  private unsaved = false
  private recoveredUnread = new Set<NoticeKey>()         // recovered before the stored notices could be read
  private sending = new Set<Notice>()
  private unsent = new Map<number, number>()             // the alerts that wait to be sent, by id: when each was made
  private freshAt: number | null = null                  // the last fresh post that a look has seen
  private postsLookedAt: number
  private withoutFreshMs = 0
  private databaseFailingSince: number | null = null     // until it has worked for 10 minutes in a row
  private databaseWorksSince: number | null              // null = the last look failed
  private outages: [number, number][] = []               // when sources couldn't be judged because of the database
  private goodSince = new Map<NoticeKey, number>()       // since when a source hasn't been seen failing
  private atStart = true                                 // until the first engine tests
  private called = new Set<EngineName>()                 // engines with a call logged since the start
  private failing = new Map<string, { raw: number; at: number }>()
  private telegramDown = false
  private telegramBackAt = 0
  private toldAt = new Map<string, number>()

  constructor(deps: Deps) {
    this.deps = deps
    const { resend, settings, clock, store } = deps
    this.startedAt = this.postsLookedAt = this.databaseWorksSince = clock.now()
    this.resend = settings.mailMode === 'resend' ? resend : null
    this.resendCheck = this.resend && new ResendCheck({
      resend: this.resend, settings, clock,
      save: check => this.guarded('store failing', () => store.setValue('health:resend', JSON.stringify(check))),
    })
    this.load()
  }

  answer(): HealthAnswer {
    const now = this.now()
    let lastReadAt: number | null = null
    this.guarded('reader failing', () => {
      for (const { lastOkAt } of this.deps.reader.status())
        // A time ahead of the clock is from before it was set back, and says nothing about now.
        if (lastOkAt !== null && lastOkAt <= now + MINUTE) lastReadAt = Math.max(lastOkAt, lastReadAt ?? 0)
    })
    const reasons: string[] = []
    if (lastReadAt === null || now - lastReadAt > READ_WITHIN_MS) reasons.push(NOT_READ)
    const answering = ENGINES.some(engine => {
      const status = this.engineStatus(engine)
      return status?.on && !status.capped && status.lastOkAt !== null && status.failingSince === null
    })
    if (!answering) reasons.push(NO_ENGINE)
    if (this.notices.has('stale')) reasons.push(NOT_FRESH)
    if (this.resendCheck?.failed) reasons.push(REFUSED)
    if (this.databaseWorksSince === null || this.notices.has('database')) reasons.push(NO_DATABASE)
    // Then the monitor's pings stop, which is the only way to tell the owner without Resend.
    const isLate = (since: number) => Math.abs(now - since) >= NOT_OUT_AFTER_MS
    if ([...this.notices.keys()].some(isLostAlert) || [...this.unsent.values()].some(isLate)) reasons.push(ALERT_NOT_OUT)
    // One that was held back has its 5 minutes from when it may go out.
    const isStuck = ([key, notice]: [NoticeKey, Notice]) => !notice.sent && isLate(notice.since)
      && !this.heldBack(key, notice, AGAIN_AFTER_MS + NOT_OUT_AFTER_MS)
    if ([...this.notices].some(isStuck)) reasons.push(NOTICE_NOT_OUT)
    return { healthy: !reasons.length, reasons, lastReadAt, mailMode: this.deps.settings.mailMode }
  }

  async minute(): Promise<void> {
    if (this.running) return
    this.running = true
    try {
      await this.step('database notice failing', () => this.watchDatabase())
      this.load()
      this.guarded('store failing', () => this.watchAlerts())
      this.expire()
      if (this.unsaved) this.save()
      // Those made during this minute have had their try.
      const waiting = [...this.notices].filter(([, notice]) => !notice.sent)
      await this.step('engine tests failing', () => this.testEngines())
      this.atStart = false
      await this.step('source notices failing', () => this.watchSources())
      await this.step('source notices failing', () => this.watchPosts())
      await this.step('engine notices failing', () => this.watchEngines())
      await this.step('Resend check failing', () => this.checkResend())
      await this.step('notices failing', async () => {
        // When one goes out at last, Resend may be well again.
        for (const [key, notice] of waiting)
          if (this.notices.get(key) === notice && await this.send(key, notice)) this.resendCheck?.soon()
      })
      await this.step('monitor ping failed', () => this.ping())
    } finally {
      this.running = false
    }
  }

  async notice(key: NoticeKey, text: string): Promise<void> {
    await this.step('notices failing', () => this.raise(key, text))
  }

  recovered(key: NoticeKey): void {
    this.guarded('notices failing', () => {
      this.load()
      if (!this.loaded) this.recoveredUnread.add(key)
      if (this.notices.delete(key)) this.save()
    })
  }

  // Alerts

  // Resend has refused it twice in a row. `answer` is what it said, in fixed words.
  async alertRefused(email: EmailRow, answer: string): Promise<void> {
    if (!this.notices.has(lostAlert(email.id))) this.resendCheck?.soon()
    await this.notice(lostAlert(email.id), `Resend refused an alert, so it may not have gone out: ${named(email)}. Resend's answer: `
      + `${answer}. It is tried again until 30 minutes after it was made. ${WHERE_TO_LOOK}`)
  }

  async alertFailed(email: EmailRow, answer: string): Promise<void> {
    await this.notice(lostAlert(email.id), `An alert may not have gone out, and was given up: ${named(email)}. Resend's last `
      + `answer: ${answer}. ${WHERE_TO_LOOK}`)
  }

  alertSent({ id }: EmailRow): void {
    this.unsent.delete(id)
    this.recovered(lostAlert(id))
  }

  // A notice about a lost alert stays open until it has gone out and the alert has ended. So there is never a second one,
  // and all that time the service is unhealthy.
  private watchAlerts(): void {
    this.unsent = new Map(this.deps.store.unsentEmails().map(({ id, createdAt }) => [id, createdAt]))
    const waiting = new Set([...this.unsent.keys()].map(lostAlert))
    for (const [key, { sent }] of this.notices) if (isLostAlert(key) && sent && !waiting.has(key)) this.recovered(key)
  }

  // Engines

  private async testEngines(): Promise<void> {
    await Promise.all(ENGINES.map(engine => this.step('engine test failing', async () => {
      const status = this.engineStatus(engine)
      if (status?.on && !status.capped && this.testIsDue(engine, status)) await this.deps.workers.test(engine)
    })))
  }

  // By the call log alone, also at a start: a service that restarts in a loop mustn't use up a cap with tests.
  private testIsDue(engine: EngineName, status: EngineStatus): boolean {
    const now = this.now()
    let every = this.atStart ? 10 * MINUTE : HOUR
    if (status.failingSince !== null) {
      const failedFor = now - this.since(engine, status.failingSince)
      every = engine === 'claude' && failedFor < 10 * MINUTE ? MINUTE : 10 * MINUTE
    }
    return !this.calledSince(engine, now - every + SLACK_MS)
  }

  private calledSinceStart(engine: EngineName): boolean {
    this.startedAt = Math.min(this.startedAt, this.now())
    if (!this.called.has(engine) && this.calledSince(engine, this.startedAt)) this.called.add(engine)
    return this.called.has(engine)
  }

  // Calls ahead of the clock are from before it was set back.
  private calledSince(engine: EngineName, since: number): boolean {
    const latest = this.now() + SLACK_MS
    return this.deps.store.callsSince(engine, since).some(call => call.at <= latest)
  }

  private async watchEngines(): Promise<void> {
    for (const engine of ENGINES) {
      const status = this.engineStatus(engine)
      if (!status) continue
      if (!status.on || status.failingSince === null) {
        this.failing.delete(engine)
        this.recovered(engine)
        continue
      }
      // A failure from before the start may be nothing but a call that a stop cut off.
      if (status.capped || !this.calledSinceStart(engine)) continue
      const [limit, long] = ENGINE_AFTER[engine]
      if (this.now() - this.since(engine, status.failingSince) < limit) continue
      const reason = status.reason as EngineErrorReason
      await this.notice(engine, `${NAMES[engine]} hasn't answered for ${long} (${reason}). ${advice(engine, reason)}`)
    }
  }

  private engineStatus(engine: EngineName): EngineStatus | undefined {
    let status: EngineStatus | undefined
    this.guarded('engine status failing', () => { status = this.deps.workers.status(engine) })
    return status
  }

  // Sources

  private async watchSources(): Promise<void> {
    const sources = this.deps.reader.status()
    const now = this.now()
    const suspended = now < (this.outages.at(-1)?.[1] ?? 0)
    // The time of an outage doesn't count.
    const failedFor = ({ id, failingSince }: SourceStatus) => {
      const since = this.since(`source:${id}`, failingSince!)
      return this.outages.reduce((long, [from, to]) => long - Math.max(0, Math.min(to, now) - Math.max(from, since)), now - since)
    }
    const works = (source: SourceStatus) => source.failingSince === null && source.lastOkAt !== null
    const telegram = sources.filter(source => source.kind === 'telegram')
    const allDown = !suspended && telegram.length > 0
      && telegram.every(source => source.failingSince !== null && failedFor(source) >= TELEGRAM_AFTER_MS)
    if (allDown) {
      this.telegramDown = true
      await this.notice('telegram', 'Every Telegram source has failed for 10 minutes. Check from the server that t.me '
        + 'opens: Telegram may be blocking it, or may have changed its pages.')
    } else if (telegram.some(works)) {
      if (this.telegramDown) this.telegramBackAt = now
      this.telegramDown = false
      this.recovered('telegram')
    }
    this.telegramBackAt = Math.min(this.telegramBackAt, now)
    for (const source of sources) {
      const key = `source:${source.id}` as const
      // Before its first read after a start, a source neither works nor fails.
      if (source.failingSince === null) {
        if (!works(source)) continue
        // One that comes and goes is one problem: it has recovered only after a whole day without a failure.
        const good = Math.min(this.goodSince.get(key) ?? now, now)
        this.goodSince.set(key, good)
        if (now - good >= SOURCE_RECOVERED_AFTER_MS) this.recovered(key)
        continue
      }
      this.goodSince.delete(key)
      const isTelegram = source.kind === 'telegram'
      if (suspended || (isTelegram && allDown)) continue
      const long = isTelegram ? Math.min(failedFor(source), now - this.telegramBackAt) : failedFor(source)
      if (long >= SOURCE_AFTER_MS)
        await this.notice(key, `The source ${source.id} has failed for an hour. Open its address from `
          + 'config/sources.json and see whether it still shows posts; the log has the error.')
    }
  }

  // Pages that stand still, or a clock that is off, look like a quiet day.
  private async watchPosts(): Promise<void> {
    const { reader } = this.deps, { lastFreshAt } = reader
    const now = this.now(), passed = now - this.postsLookedAt
    this.postsLookedAt = now
    if (lastFreshAt !== this.freshAt) {
      this.freshAt = lastFreshAt
      this.withoutFreshMs = 0
      return this.recovered('stale')
    }
    // These have their own notice, and their time doesn't count.
    const telegram = reader.status().filter(source => source.kind === 'telegram')
    if (this.databaseFailingSince !== null || (telegram.length > 0 && telegram.every(source => source.failingSince !== null))) return
    // Added up look by look, so that setting the clock changes little.
    this.withoutFreshMs += Math.min(Math.max(passed, 0), LONGEST_LOOK_MS)
    if (this.withoutFreshMs >= STALE_AFTER_MS)
      await this.notice('stale', 'For 4 hours, no post was read within 5 minutes of its own time, so a new report would be missed. '
        + "Either the sources' pages stand still or the server's clock is off: check both. On Yom Kippur this is normal.")
  }

  // Since when something has been failing. A start ahead of the clock, which was set back, counts from when it was seen.
  private since(key: string, raw: number): number {
    let seen = this.failing.get(key)
    if (seen?.raw !== raw) this.failing.set(key, seen = { raw, at: Math.min(raw, this.now()) })
    return seen.at
  }

  // The database

  // One small read and write a minute show whether it works.
  private async watchDatabase(): Promise<void> {
    const now = this.now()
    try {
      this.deps.store.getValue('health:alive')
      this.deps.store.setValue('health:alive', String(now))
      const outage = this.outages.at(-1)
      // Also ends one that is still open, and one that a clock set back has left far ahead.
      if (outage) outage[1] = Math.min(outage[1], now + AFTER_DATABASE_MS)
      this.databaseWorksSince = Math.min(this.databaseWorksSince ?? now, now)
      if (now - this.databaseWorksSince >= DATABASE_RECOVERED_AFTER_MS) {
        this.databaseFailingSince = null
        this.recovered('database')
      }
    } catch (error) {
      this.trouble('store failing', { error })
      this.databaseWorksSince = null
      this.databaseFailingSince = Math.min(this.databaseFailingSince ?? now, now)
      const outage = this.outages.at(-1)
      // It may have begun just after the last look.
      if (outage && outage[1] >= now) outage[1] = Infinity
      else this.outages = [...this.outages.slice(-50), [now - MINUTE, Infinity]]
      if (now - this.databaseFailingSince >= DATABASE_AFTER_MS)
        await this.raise('database', 'The database has been failing for 10 minutes, all the time or on and off, so alerts can '
          + 'be lost. The disk may be full: check it on the server, and the log.')
    }
  }

  // Resend

  private async checkResend(): Promise<void> {
    const problem = await this.resendCheck?.run()
    if (problem === undefined) return
    if (!problem) return this.recovered('resend')
    const { kind, text } = problem
    this.log('Resend check failed', { problem: text })
    if (this.notices.get('resend')?.kind !== kind) this.recovered('resend')
    await this.raise('resend', text, kind)
  }

  // Notices

  private async raise(key: NoticeKey, text: string, kind?: ResendTrouble): Promise<void> {
    this.load()
    this.expire()
    if (this.notices.has(key)) return
    const notice = { since: this.now(), sent: false, text, kind }
    this.notices.set(key, notice)
    this.save()
    await this.send(key, notice)
  }

  private load(): void {
    if (this.loaded) return
    this.guarded('store failing', () => {
      const { open, told } = parse(this.deps.store.getValue('health:notices'))
      this.resendCheck?.restore(parse(this.deps.store.getValue('health:resend')))
      for (const [key, notice] of Object.entries(open ?? {}) as [NoticeKey, Notice][]) {
        // What was stored wins, unless this one has been sent since.
        if (Number.isFinite(notice?.since) && !this.recoveredUnread.has(key) && !this.notices.get(key)?.sent)
          this.notices.set(key, notice)
      }
      for (const [key, last] of Object.entries(told ?? {}) as [NoticeKey, Told][])
        if (Number.isFinite(last?.at) && !this.told.has(key)) this.told.set(key, last)
      this.loaded = true
      this.unsaved ||= this.recoveredUnread.size > 0 || this.notices.size > 0
      this.recoveredUnread.clear()
    })
  }

  private save(): void {
    this.unsaved = true
    if (!this.loaded) return                             // it would overwrite what hasn't been read
    this.guarded('store failing', () => {
      const value = { open: Object.fromEntries(this.notices), told: Object.fromEntries(this.told) }
      this.deps.store.setValue('health:notices', JSON.stringify(value))
      this.unsaved = false
    })
  }

  // The caps end by themselves, and nobody calls recovered() for them.
  private expire(): void {
    const now = this.now()
    for (const [key, { since }] of this.notices) {
      let over = false
      if (key === 'claude-cap' || key === 'gemini-cap') {
        const { start, end } = israelDay(since)
        over = now >= end || now < start
      } else if (key === 'email-cap') over = Math.abs(now - since) >= DAY
      else if (key === 'confirmations-cap') over = Math.floor(now / DAY) !== Math.floor(since / DAY)   // Resend's day is UTC
      else if (key === 'list-full') over = Math.abs(now - since) >= 7 * DAY
      if (over) this.recovered(key)
    }
  }

  // True if it went out now.
  private async send(key: NoticeKey, notice: Notice): Promise<boolean> {
    // Also when the stored notices can't be read: better twice after a restart than not at all.
    if (notice.sent || this.sending.has(notice) || this.heldBack(key, notice)) return false
    this.sending.add(notice)
    try {
      const { mailFrom: from, ownerEmail: to } = this.deps.settings
      const email = { subject: subjectOf(key), text: notice.text }
      if (this.resend && to) await this.resend.sendEmail({ from, to, ...email }, `notice/${key}/${notice.since}`)
      else this.log('notice', email)
      notice.sent = true
      this.told.set(key, { at: this.now(), kind: notice.kind })
      this.save()
      return true
    } catch (error) {
      this.trouble(`notice not sent: ${key}`, { error: error instanceof ResendError ? error.message : 'unknown' })
      return false
    } finally {
      this.sending.delete(notice)
    }
  }

  // Something that comes and goes is told about once in a while. A changed Resend problem is something else.
  private heldBack(key: NoticeKey, { kind }: Notice, forMs = AGAIN_AFTER_MS): boolean {
    const last = this.told.get(key)
    return last !== undefined && HELD_BACK.has(key) && last.kind === kind && Math.abs(this.now() - last.at) < forMs
  }

  // The monitor

  private async ping(): Promise<void> {
    const { settings: { monitorUrl }, ping } = this.deps
    if (!monitorUrl || !this.answer().healthy) return
    let timer: NodeJS.Timeout | undefined
    const tooLong = new Promise<never>((_, reject) => { timer = setTimeout(reject, PING_LIMIT_MS) })
    try {
      await Promise.race([ping(monitorUrl), tooLong])
    } catch {
      // What failed may name the address, which is a secret.
      this.trouble('monitor ping failed')
    } finally {
      clearTimeout(timer)
    }
  }

  // Shared

  private now(): number {
    return this.deps.clock.now()
  }

  // One part's failure doesn't skip the others.
  private async step(event: string, run: () => Promise<void>): Promise<void> {
    try {
      await run()
    } catch (error) {
      this.trouble(event, { error })
    }
  }

  private guarded(event: string, run: () => void): void {
    try {
      run()
    } catch (error) {
      this.trouble(event, { error })
    }
  }

  // Trouble may come back every minute, or with every request for /health.
  private trouble(event: string, fields?: Record<string, unknown>): void {
    const now = this.now(), last = this.toldAt.get(event)
    if (last !== undefined && Math.abs(now - last) < TROUBLE_LOGGED_MS) return
    this.toldAt.set(event, now)
    this.log(event, fields)
  }

  private log(event: string, fields?: Record<string, unknown>): void {
    try {
      this.deps.log?.(event, fields)
    } catch {
      // The work goes on without the line.
    }
  }
}

const lostAlert = (emailId: number): NoticeKey => `send-failed:${emailId}`
const isLostAlert = (key: NoticeKey) => key.startsWith('send-failed:')
const named = ({ id, subject, createdAt }: EmailRow) => `"${subject}" (email ${id}, made at ${hhmm(createdAt)})`
const WHERE_TO_LOOK = 'Look at the API key and the broadcasts in Resend, at MAIL_FROM in the settings, and at the log.'

function advice(engine: EngineName, reason: EngineErrorReason): string {
  switch (reason) {
    case 'login': return "Sign in again as the service's user."
    case 'limit':
      return `${engine === 'claude' ? "The plan's" : "Google's"} limit was reached. It goes on by itself when the limit resets.`
    case 'busy': return "It is overloaded. Nothing to do yet; if it goes on, look at the provider's status page."
    case 'timeout': return 'It takes too long to answer. If it goes on, restart the service.'
    case 'bad_answer': return 'Its answers can\'t be read. Check the model in config/judge.json and the log.'
    default: return "The calls fail. Look at the service's log."
  }
}

function subjectOf(key: NoticeKey): string {
  if (key.startsWith('source:')) return `Alert: source ${key.slice('source:'.length)} is failing`
  if (isLostAlert(key)) return 'Alert: an email could not be sent'
  const subjects: Record<string, string> = {
    telegram: "Alert: Telegram isn't answering",
    stale: 'Alert: no fresh posts',
    claude: "Alert: Claude isn't answering",
    gemini: "Alert: Gemini isn't answering",
    'claude-cap': 'Alert: Claude reached its daily cap',
    'gemini-cap': 'Alert: Gemini reached its daily cap',
    'email-cap': 'Alert: the email cap was reached',
    resend: 'Alert: Resend failed its check',
    database: 'Alert: the database is not working',
    'confirmations-cap': 'Alert: sign-up is closed until tomorrow',
    'list-full': 'Alert: the list is full',
  }
  return subjects[key]!
}

// A stored value. Anything that isn't an object counts as one with nothing in it.
function parse(stored: string | null): Record<string, any> {
  try {
    const value: unknown = JSON.parse(stored ?? '{}')
    return typeof value === 'object' && value !== null ? value : {}
  } catch {
    return {}
  }
}
