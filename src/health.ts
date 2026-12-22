// Decides whether the service is healthy, tests an engine that no real call has shown to work, and tells the owner once
// about each problem.
import { HOUR, israelDay, MINUTE, type Clock } from './clock.ts'
import type { Reader, SourceStatus } from './reader.ts'
import { ResendError, type Resend } from './resend.ts'
import type { Settings } from './settings.ts'
import type { EngineErrorReason, EngineName, Store } from './store.ts'
import type { EngineStatus, Workers } from './workers.ts'

const ENGINES = ['claude', 'gemini'] as const
const NAMES = { claude: 'Claude', gemini: 'Gemini' }
const DAY = 24 * HOUR
const READ_WITHIN_MS = 3 * MINUTE
const SOURCE_AFTER_MS = HOUR, TELEGRAM_AFTER_MS = 10 * MINUTE
const ENGINE_AFTER = { claude: [10 * MINUTE, '10 minutes'], gemini: [6 * HOUR, '6 hours'] } as const
// Timers don't ring to the millisecond. Without this, a test due every minute could run every second minute.
const SLACK_MS = 5_000
const PING_LIMIT_MS = 10_000
const TROUBLE_LOGGED_MS = 10 * MINUTE

// Anyone may read these, so they name no source and repeat no error.
const NOT_READ = 'no source read for 3 minutes'
const NO_ENGINE = 'no engine is answering'
const REFUSED = 'the mail service refused the last check'

export interface HealthAnswer { healthy: boolean; reasons: string[]; lastReadAt: number | null; mailMode: 'log' | 'resend' }
export type NoticeKey = `source:${string}` | 'telegram' | 'claude' | 'gemini' | 'claude-cap' | 'gemini-cap' | 'email-cap'
  | 'resend' | 'send-failed'

interface Notice { since: number; sent: boolean; text: string }
interface Check { at: number; ok: boolean }

interface Deps {
  reader: Pick<Reader, 'status'>; workers: Pick<Workers, 'status' | 'test'>; resend: Resend | null
  store: Store; settings: Settings; clock: Clock; ping: (url: string) => Promise<void>
  log?: (event: string, fields?: Record<string, unknown>) => void
}

export class Health {
  private deps: Deps
  private startedAt: number
  private running = false
  // All notices, by key. Kept as one stored value; this copy is the one that counts once it has been read.
  private notices = new Map<NoticeKey, Notice>()
  private loaded = false
  private unsaved = false
  private recoveredUnread = new Set<NoticeKey>()         // recovered before the stored notices could be read
  private sending = new Set<Notice>()
  private check: Check | undefined                       // the last Resend check
  private called = new Set<EngineName>()                 // engines with a call logged since the start
  private failing = new Map<string, { raw: number; at: number }>()
  private telegramDown = false
  private telegramBackAt = 0
  private toldAt = new Map<string, number>()

  constructor(deps: Deps) {
    this.deps = deps
    this.startedAt = deps.clock.now()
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
    if (this.resend() && this.lastCheck()?.ok === false) reasons.push(REFUSED)
    return { healthy: !reasons.length, reasons, lastReadAt, mailMode: this.deps.settings.mailMode }
  }

  async minute(): Promise<void> {
    if (this.running) return
    this.running = true
    try {
      this.load()
      this.expire()
      if (this.unsaved) this.save()
      // Those made during this minute have had their try.
      const waiting = [...this.notices].filter(([, notice]) => !notice.sent)
      await this.step('engine tests failing', () => this.testEngines())
      await this.step('source notices failing', () => this.watchSources())
      await this.step('engine notices failing', () => this.watchEngines())
      await this.step('Resend check failing', () => this.checkResend())
      await this.step('notices failing', async () => {
        for (const [key, notice] of waiting) if (this.notices.get(key) === notice) await this.send(key, notice)
      })
      await this.step('monitor ping failed', () => this.ping())
    } finally {
      this.running = false
    }
  }

  async notice(key: NoticeKey, text: string): Promise<void> {
    await this.step('notices failing', async () => {
      this.load()
      this.expire()
      if (this.notices.has(key)) return
      const notice = { since: this.now(), sent: false, text }
      this.notices.set(key, notice)
      this.save()
      await this.send(key, notice)
    })
  }

  recovered(key: NoticeKey): void {
    this.guarded('notices failing', () => {
      this.load()
      if (!this.loaded) this.recoveredUnread.add(key)
      if (this.notices.delete(key)) this.save()
    })
  }

  // Engines

  private async testEngines(): Promise<void> {
    await Promise.all(ENGINES.map(engine => this.step('engine test failing', async () => {
      const status = this.engineStatus(engine)
      if (status?.on && !status.capped && this.testIsDue(engine, status)) await this.deps.workers.test(engine)
    })))
  }

  private testIsDue(engine: EngineName, status: EngineStatus): boolean {
    // Also after a restart that cut a call off: the engine shows as failing, and with nothing queued nobody else asks it.
    if (!this.calledSinceStart(engine)) return true
    const now = this.now()
    let every = HOUR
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
    const failedFor = ({ id, failingSince }: SourceStatus) => now - this.since(`source:${id}`, failingSince!)
    const works = (source: SourceStatus) => source.failingSince === null && source.lastOkAt !== null
    const telegram = sources.filter(source => source.kind === 'telegram')
    const allDown = telegram.length > 0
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
        if (works(source)) this.recovered(key)
        continue
      }
      const isTelegram = source.kind === 'telegram'
      if (isTelegram && allDown) continue
      const long = isTelegram ? Math.min(failedFor(source), now - this.telegramBackAt) : failedFor(source)
      if (long >= SOURCE_AFTER_MS)
        await this.notice(key, `The source ${source.id} has failed for an hour. Open its address from `
          + 'config/sources.json and see whether it still shows posts; the log has the error.')
    }
  }

  // Since when something has been failing. A start ahead of the clock, which was set back, counts from when it was seen.
  private since(key: string, raw: number): number {
    let seen = this.failing.get(key)
    if (seen?.raw !== raw) this.failing.set(key, seen = { raw, at: Math.min(raw, this.now()) })
    return seen.at
  }

  // Resend

  // Null when nothing is sent, so there is nothing to check.
  private resend(): Resend | null {
    return this.deps.settings.mailMode === 'resend' ? this.deps.resend : null
  }

  private lastCheck(): Check | undefined {
    if (!this.check) this.guarded('store failing', () => {
      const stored = this.deps.store.getValue('health:resend')
      if (stored !== null) this.check = JSON.parse(stored)
    })
    return this.check
  }

  private async checkResend(): Promise<void> {
    const resend = this.resend()
    if (!resend) return
    const last = this.lastCheck(), now = this.now()
    // A check ahead of the clock is from before it was set back.
    if (last && last.at <= now + MINUTE && now - last.at < (last.ok ? DAY : HOUR)) return
    const problem = await findProblem(resend, this.deps.settings)
    const check = this.check = { at: now, ok: problem === null }
    this.guarded('store failing', () => this.deps.store.setValue('health:resend', JSON.stringify(check)))
    if (problem === null) return this.recovered('resend')
    this.log('Resend check failed', { problem })
    await this.notice('resend', problem)
  }

  // Notices

  private load(): void {
    if (this.loaded) return
    this.guarded('store failing', () => {
      const stored = parse(this.deps.store.getValue('health:notices'))
      for (const key of this.recoveredUnread) delete stored[key]
      // What was stored wins: it may say that the owner has been told.
      for (const [key, notice] of Object.entries(stored))
        if (Number.isFinite(notice?.since)) this.notices.set(key as NoticeKey, notice)
      this.loaded = true
      this.unsaved = this.unsaved || this.recoveredUnread.size > 0 || this.notices.size > 0
      this.recoveredUnread.clear()
    })
  }

  private save(): void {
    this.unsaved = true
    if (!this.loaded) return                             // it would overwrite what hasn't been read
    this.guarded('store failing', () => {
      this.deps.store.setValue('health:notices', JSON.stringify(Object.fromEntries(this.notices)))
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
      if (over) this.recovered(key)
    }
  }

  private async send(key: NoticeKey, notice: Notice): Promise<void> {
    // Before the stored notices are read, nobody knows whether this one was sent already.
    if (!this.loaded || notice.sent || this.sending.has(notice)) return
    this.sending.add(notice)
    try {
      const { mailFrom: from, ownerEmail: to } = this.deps.settings
      const email = { subject: subjectOf(key), text: notice.text }
      const resend = this.resend()
      if (resend && to) await resend.sendEmail({ from, to, ...email }, `notice/${key}/${notice.since}`)
      else this.log('notice', email)
      notice.sent = true
      this.save()
    } catch (error) {
      this.trouble(`notice not sent: ${key}`, { error: error instanceof ResendError ? error.message : 'unknown' })
    } finally {
      this.sending.delete(notice)
    }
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

// What keeps the owner from getting alerts, or null. Made of fixed words and a status, never of an answer's text.
async function findProblem(resend: Resend, { resendDomainId, ownerEmail }: Settings): Promise<string | null> {
  try {
    if (await resend.domainStatus(resendDomainId) !== 'verified')
      return "The sending domain is not verified, so alerts may not go out. Check the domain's records in Resend."
    const contact = await resend.contact(ownerEmail)
    if (!contact) return "Your address is not among the contacts in Resend, so you won't get alerts. Add it again."
    if (contact.unsubscribed)
      return "Your address is unsubscribed in Resend, so you won't get alerts. Subscribe it again there."
    return null
  } catch (error) {
    const status = error instanceof ResendError && error.status !== null ? `HTTP ${error.status}` : 'no clear answer'
    return `Resend could not be checked (${status}). Check the API key and the domain in Resend.`
  }
}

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
  const subjects: Record<string, string> = {
    telegram: "Alert: Telegram isn't answering",
    claude: "Alert: Claude isn't answering",
    gemini: "Alert: Gemini isn't answering",
    'claude-cap': 'Alert: Claude reached its daily cap',
    'gemini-cap': 'Alert: Gemini reached its daily cap',
    'email-cap': 'Alert: the email cap was reached',
    resend: 'Alert: Resend failed its check',
    'send-failed': 'Alert: an email could not be sent',
  }
  return subjects[key]!
}

// The stored notices. Anything that isn't a list of them counts as none.
function parse(stored: string | null): Record<string, Notice> {
  try {
    const value: unknown = JSON.parse(stored ?? '{}')
    return typeof value === 'object' && value !== null ? value as Record<string, Notice> : {}
  } catch {
    return {}
  }
}
