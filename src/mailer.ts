// Sends the stored emails, each as one broadcast. Resend has no idempotency keys for broadcasts, so the id of the draft is
// saved before anyone is asked to send it, and from then on its status is read before every further try.
import { MINUTE, type Clock } from './clock.ts'
import { ResendError, TIMEOUT_MS, type BroadcastStatus, type Resend } from './resend.ts'
import type { Settings } from './settings.ts'
import type { EmailRow, Store } from './store.ts'

const WAITS_MS = [2_000, 5_000, 15_000, 30_000]            // between tries, then a minute
// How long Resend gets until a send shows in the broadcast's status.
const SETTLE_MS = 3_000
// The same, counted from when the send was asked: Resend may still carry it out after its answer was lost.
const UNSURE_MS = TIMEOUT_MS + SETTLE_MS
const GIVE_UP_AFTER_MS = 30 * MINUTE
const MORE_LOOKS = 5                                      // after that, a minute apart, while the status can't be read
const STORE_PAUSE_MS = 5_000

interface Deps {
  store: Store; clock: Clock; resend: Resend | null; settings: Settings
  // Should also end when the signal aborts, or its timer stays behind. By default a timer that does.
  sleep?: (ms: number, signal: AbortSignal) => Promise<void>
  // Milliseconds from any start. All waits and ages use it, because the clock may be set while the service runs.
  elapsed?: () => number
  // `answer` is what Resend last said about the email, in fixed words and a status.
  onFailed: (e: EmailRow, answer: string) => void
  onRefused?: (e: EmailRow, answer: string) => void        // at the second clear refusal in a row; it's still tried
  onSent?: (e: EmailRow) => void
  log?: (event: string, fields?: Record<string, unknown>) => void
}

// What this process knows about an unsent email. Its times are in elapsed time.
interface Turn {
  deadline: number                                         // when the email is 30 minutes old
  next: number                                             // when it's due; -Infinity if it was never tried
  failures: number
  refusals: number                                         // clear ones in a row
  answer: string                                           // what Resend last said
  moreLooks: number
  unsureUntil: number                                      // until then, a draft may still go out by itself
  draftId?: string
  end?: Pick<EmailRow, 'state' | 'sentAt'>
}

export class Mailer {
  private deps: Deps
  private resend: Resend | null                            // null = only print
  private turns = new Map<number, Turn>()                  // of the unsent emails, by id
  private running: Promise<void> | undefined
  private stopped = false
  private wake = () => {}                                  // ends the sleep in progress

  constructor(deps: Deps) {
    this.deps = deps
    this.resend = deps.settings.mailMode === 'log' ? null : deps.resend
  }

  // Sends every unsent email, one at a time. Safe to call at any moment.
  flush(): Promise<void> {
    this.wake()
    return this.running ??= this.run()
  }

  // No request starts after this. Waits for the one under way.
  async stop(): Promise<void> {
    this.stopped = true
    this.wake()
    await this.running
  }

  private async run(): Promise<void> {
    await null                                             // so that `running` is set before this can end
    try {
      while (!this.stopped) {
        let unsent: EmailRow[]
        try {
          unsent = this.deps.store.unsentEmails()
        } catch (error) {
          this.log('store failing', { error })
          await this.pause(STORE_PAUSE_MS)
          continue
        }
        if (!unsent.length) break
        const { email, turn } = this.firstDue(unsent)
        const wait = turn.next - this.elapsed()
        if (wait > 0) await this.pause(wait)
        else await this.handle(email, turn)
      }
    } catch (error) {
      this.log('mailer failing', { error })                // the next flush() goes on from here
    }
    // In one go with the last look at the store, so that a flush() for a newer email starts a new run.
    this.running = undefined
  }

  // Emails that were never tried come first, oldest first, and then the one that has been due longest.
  private firstDue(unsent: EmailRow[]): { email: EmailRow; turn: Turn } {
    return unsent.map(email => {
      const turn = this.turns.get(email.id) ?? this.newTurn(email)
      this.turns.set(email.id, turn)
      return { email, turn }
    }).reduce((first, other) => other.turn.next < first.turn.next ? other : first)
  }

  private newTurn({ broadcastId, attempts, createdAt }: EmailRow): Turn {
    const now = this.elapsed(), age = Math.max(0, this.deps.clock.now() - createdAt)
    // The send of a draft found at start may have been under way when the process ended.
    const unsureUntil = now + UNSURE_MS
    return {
      deadline: now + GIVE_UP_AFTER_MS - age, failures: 0, refusals: 0, answer: 'none since the start', moreLooks: MORE_LOOKS,
      unsureUntil,
      next: broadcastId ? unsureUntil : attempts ? now : -Infinity,
    }
  }

  private async handle(email: EmailRow, turn: Turn): Promise<void> {
    const isLate = this.elapsed() >= turn.deadline
    try {
      if (!turn.end) {
        const state = await this.attempt(email, turn, isLate)
        if (!state) return
        // Kept until it's saved. Whatever the store does, nothing more is asked or told about this email.
        turn.end = { state, sentAt: state === 'sent' ? this.deps.clock.now() : null }
        const { onSent, onFailed } = this.deps, ended = { ...email, ...turn.end }
        this.tell(() => state === 'sent' ? onSent?.(ended) : onFailed(ended, turn.answer))
      }
      this.save(email, turn.end)
      this.turns.delete(email.id)
    } catch (error) {
      this.log(turn.end ? 'email state not saved' : 'email not sent yet', { email: email.id, error })
      this.noteAnswer(email, turn, error)
      const now = this.elapsed(), usual = WAITS_MS[turn.failures++] ?? MINUTE
      const next = now + Math.max(usual, email.broadcastId ? SETTLE_MS : 0)
      // The end doesn't wait for the next try.
      turn.next = isLate ? now + MINUTE : Math.min(next, Math.max(turn.deadline, now + SETTLE_MS))
    }
  }

  // One refusal may only mean that the broadcast has already gone out. The next try reads its status first, so a second
  // one in a row doesn't mean that.
  private noteAnswer(email: EmailRow, turn: Turn, error: unknown): void {
    const { onRefused } = this.deps
    if (error instanceof ResendError) turn.answer = error.status === null ? 'no clear answer' : `HTTP ${error.status}`
    turn.refusals = error instanceof ResendError && error.refused ? turn.refusals + 1 : 0
    if (turn.refusals === 2) this.tell(() => onRefused?.({ ...email }, turn.answer))
  }

  // Returns how the email ended, or undefined if it's too early to say or the mailer was stopped. An error means another try.
  private async attempt(email: EmailRow, turn: Turn, isLate: boolean): Promise<'sent' | 'failed' | undefined> {
    const { resend, deps: { settings } } = this
    if (resend && email.broadcastId && this.elapsed() < turn.unsureUntil) return this.earlyLook(resend, email.broadcastId, turn)
    if (resend && isLate) return this.lastLook(resend, email, turn)
    try {
      this.save(email, { attempts: email.attempts + 1 })
    } catch (error) {
      this.log('try not counted', { email: email.id, error })
    }

    if (!resend) {
      this.log('email printed, not sent', { subject: email.subject })
      return 'sent'
    }
    if (email.broadcastId) {
      const end = endOf(turn, await resend.broadcastStatus(email.broadcastId))
      if (end) return end
    } else {
      // If this answer is lost, the next try makes another draft. One that nobody sends reaches no one.
      turn.draftId ??= await resend.createBroadcast({
        segmentId: settings.resendSegmentId, from: settings.mailFrom, name: `alert ${email.id}`,
        subject: email.subject, html: email.html, text: email.text,
      })
      turn.refusals = 0
      this.save(email, { state: 'drafted', broadcastId: turn.draftId })
    }
    if (this.stopped) return undefined
    turn.unsureUntil = this.elapsed() + UNSURE_MS
    try {
      await resend.sendBroadcast(email.broadcastId!)
      return 'sent'
    } catch (error) {
      // After a clear refusal, nothing goes out any more.
      if (error instanceof ResendError && error.status !== null && error.status < 500) turn.unsureUntil = this.elapsed()
      throw error
    }
  }

  // Shows only whether the broadcast went out. If not, or if the status can't be read, the send may still be under way.
  private async earlyLook(resend: Resend, broadcastId: string, turn: Turn): Promise<'sent' | 'failed' | undefined> {
    turn.next = turn.unsureUntil
    return endOf(turn, await resend.broadcastStatus(broadcastId).catch(() => 'draft' as const))
  }

  // Too late to send, but a broadcast may have gone out with every answer about it lost.
  private async lastLook(resend: Resend, { broadcastId }: EmailRow, turn: Turn): Promise<'sent' | 'failed'> {
    if (!broadcastId) return 'failed'
    try {
      return endOf(turn, await resend.broadcastStatus(broadcastId)) ?? 'failed'
    } catch (error) {
      if (turn.moreLooks-- > 0) throw error
      return 'failed'
    }
  }

  // The callback may be async, and a rejection nobody handles ends the process. Nothing waits for it.
  private tell(callback: () => unknown): void {
    new Promise(resolve => resolve(callback())).catch(error => this.log('mail callback failing', { error }))
  }

  private save(email: EmailRow, change: Partial<EmailRow>): void {
    this.deps.store.updateEmail(email.id, change)
    Object.assign(email, change)
  }

  private elapsed(): number {
    return this.deps.elapsed?.() ?? performance.now()
  }

  private async pause(ms: number): Promise<void> {
    const { sleep = realSleep } = this.deps
    const ending = new AbortController()
    const woken = new Promise<void>(resolve => {
      this.wake = () => {
        resolve()                                          // first, because a sleep may reject when it's aborted
        ending.abort()
      }
    })
    await Promise.race([woken, sleep(ms, ending.signal)])
    this.wake = () => {}
  }

  private log(event: string, fields?: Record<string, unknown>): void {
    try {
      this.deps.log?.(event, fields)
    } catch {
      // The mail goes out without the line.
    }
  }
}

// How an email whose broadcast has this status ended. Undefined while it can still be sent.
function endOf(turn: Turn, status: BroadcastStatus): 'sent' | 'failed' | undefined {
  if (status !== 'canceled') return status === 'draft' ? undefined : 'sent'
  turn.answer = 'the broadcast was canceled'
  return 'failed'
}

const realSleep = (ms: number, signal: AbortSignal) => new Promise<void>(resolve => {
  const timer = setTimeout(resolve, ms)
  signal.addEventListener('abort', () => {
    clearTimeout(timer)
    resolve()
  })
})
