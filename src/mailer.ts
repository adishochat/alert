// Sends the stored emails, each as one broadcast. Resend has no idempotency keys for broadcasts, so the id of the draft is
// saved before anyone is asked to send it, and from then on its status is read before every further try.
import { MINUTE, type Clock } from './clock.ts'
import type { Resend } from './resend.ts'
import type { Settings } from './settings.ts'
import type { EmailRow, Store } from './store.ts'

const WAITS_MS = [2_000, 5_000, 15_000, 30_000, MINUTE]   // between tries; the last one repeats
// How long Resend gets until a send shows in the broadcast's status.
const SETTLE_MS = 3_000
const GIVE_UP_AFTER_MS = 30 * MINUTE
const STORE_PAUSE_MS = 5_000

interface Deps {
  store: Store; clock: Clock; resend: Resend | null; settings: Settings
  // Should also end when the signal aborts, or its timer stays behind. By default a timer that does.
  sleep?: (ms: number, signal: AbortSignal) => Promise<void>
  onFailed: (e: EmailRow) => void
  onSent?: (e: EmailRow) => void
  log?: (event: string, fields?: Record<string, unknown>) => void
}

interface Turn { failures: number; next: number }          // next: when the email's next try is due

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
    while (!this.stopped) {
      let first: { email: EmailRow; turn: Turn } | undefined
      try {
        first = this.firstDue()
      } catch (error) {
        this.log('store failing', { error })
        await this.pause(STORE_PAUSE_MS)
        continue
      }
      if (!first) break
      const wait = first.turn.next - this.deps.clock.now()
      if (wait > 0) await this.pause(wait)
      else await this.handle(first.email, first.turn)
    }
    // In one go with the last look at the store, so that a flush() for a newer email starts a new run.
    this.running = undefined
  }

  // The email whose next try is due first. A new email has been due since it was written.
  private firstDue(): { email: EmailRow; turn: Turn } | undefined {
    const now = this.deps.clock.now()
    return this.deps.store.unsentEmails().map(email => {
      const turn = this.turns.get(email.id)
        // A draft from before a restart may have been sent just before it.
        ?? { failures: 0, next: email.broadcastId ? now + SETTLE_MS : Math.min(email.createdAt, now) }
      // The machine's clock may have been set back meanwhile.
      turn.next = Math.min(turn.next, now + MINUTE)
      this.turns.set(email.id, turn)
      return { email, turn }
    }).sort((a, b) => a.turn.next - b.turn.next)[0]
  }

  private async handle(email: EmailRow, turn: Turn): Promise<void> {
    try {
      const end = await this.attempt(email)
      if (end) this.finish(email, end)
    } catch (error) {
      this.log('email not sent yet', { email: email.id, error })
      const now = this.deps.clock.now(), deadline = email.createdAt + GIVE_UP_AFTER_MS
      turn.next = now + (WAITS_MS[turn.failures++] ?? WAITS_MS.at(-1)!)
      if (email.broadcastId) turn.next = Math.max(turn.next, now + SETTLE_MS)
      // The end doesn't wait for the next try.
      if (now < deadline) turn.next = Math.min(turn.next, Math.max(deadline, now + SETTLE_MS))
    }
  }

  // Returns how the email ended. Undefined when the mailer was stopped on the way; an error means another try.
  private async attempt(email: EmailRow): Promise<'sent' | 'failed' | undefined> {
    const { resend, deps: { clock, settings } } = this
    if (clock.now() - email.createdAt >= GIVE_UP_AFTER_MS) return this.lastLook(email)
    this.save(email, { attempts: email.attempts + 1 })

    if (!resend) {
      this.log('email printed, not sent', { subject: email.subject })
      return 'sent'
    }
    if (email.broadcastId) {
      const status = await resend.broadcastStatus(email.broadcastId)
      if (status === 'canceled') return 'failed'
      if (status !== 'draft') return 'sent'
    } else {
      // If this answer is lost, the next try makes another draft. One that nobody sends reaches no one.
      const id = await resend.createBroadcast({
        segmentId: settings.resendSegmentId, from: settings.mailFrom, name: `alert ${email.id}`,
        subject: email.subject, html: email.html, text: email.text,
      })
      this.save(email, { state: 'drafted', broadcastId: id })
    }
    if (this.stopped) return undefined
    await resend.sendBroadcast(email.broadcastId!)
    return 'sent'
  }

  // Too late to send, but a broadcast may have gone out with every answer about it lost.
  private async lastLook({ broadcastId }: EmailRow): Promise<'sent' | 'failed'> {
    const status = broadcastId && this.resend ? await this.resend.broadcastStatus(broadcastId).catch(() => 'draft') : 'draft'
    return status === 'draft' || status === 'canceled' ? 'failed' : 'sent'
  }

  private finish(email: EmailRow, state: 'sent' | 'failed'): void {
    const { clock, onSent, onFailed } = this.deps
    this.save(email, { state, sentAt: state === 'sent' ? clock.now() : null })
    this.turns.delete(email.id)
    const tell = state === 'sent' ? onSent : onFailed
    // The callback may be async, and a rejection nobody handles ends the process. Nothing here waits for it.
    new Promise(resolve => resolve(tell?.(email))).catch(error => this.log('mail callback failing', { error }))
  }

  private save(email: EmailRow, change: Partial<EmailRow>): void {
    this.deps.store.updateEmail(email.id, change)
    Object.assign(email, change)
  }

  private async pause(ms: number): Promise<void> {
    const { sleep = realSleep } = this.deps
    const ending = new AbortController()
    const woken = new Promise<void>(resolve => {
      this.wake = () => {
        ending.abort()
        resolve()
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

const realSleep = (ms: number, signal: AbortSignal) => new Promise<void>(resolve => {
  const timer = setTimeout(resolve, ms)
  signal.addEventListener('abort', () => {
    clearTimeout(timer)
    resolve()
  })
})
