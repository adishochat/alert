// Looks now and then whether Resend still takes our mail, and whether the owner is on the list that gets it.
import { HOUR, MINUTE, type Clock } from './clock.ts'
import { ResendError, type Resend } from './resend.ts'
import type { Settings } from './settings.ts'

const DAY = 24 * HOUR
const BLIP_COUNTS_AFTER_MS = 10 * MINUTE
// Timers don't ring to the millisecond.
const SLACK_MS = 5_000

export type ResendTrouble = 'unreachable' | 'key or domain' | 'contact missing' | 'unsubscribed' | 'segment empty'
export interface Problem { kind: ResendTrouble; text: string; blip?: boolean }
// `kind` is what counts as wrong; `blipSince` is since when there has been no clear answer.
export interface Check { at: number; kind: ResendTrouble | null; blipSince: number | null }

interface Deps { resend: Resend; settings: Settings; clock: Clock; save: (check: Check) => void }

export class ResendCheck {
  private deps: Deps
  private last: Check | undefined
  private due = true                                     // at a start, whatever the age of the stored check

  constructor(deps: Deps) {
    this.deps = deps
  }

  get failed(): boolean {
    return !!this.last?.kind
  }

  restore(stored: Partial<Check>): void {
    if (Number.isFinite(stored.at)) this.last ??= stored as Check
  }

  // The next run() looks, however short ago the last one was.
  soon(): void {
    this.due = true
  }

  // Returns the problem, or null if there is none; undefined if it wasn't time to look, or if there is no clear answer yet.
  async run(): Promise<Problem | null | undefined> {
    const { last, deps: { save } } = this
    const now = this.deps.clock.now()
    if (!this.due && !this.isTime(now)) return undefined
    this.due = false
    const found = await this.look()
    const blipSince = found?.blip ? Math.min(last?.blipSince ?? now, now) : null
    const counts = blipSince === null || now - blipSince >= BLIP_COUNTS_AFTER_MS
    this.last = { at: now, kind: (counts ? found?.kind : last?.kind) ?? null, blipSince }
    save(this.last)
    return counts ? found : undefined
  }

  private isTime(now: number): boolean {
    const { last } = this
    if (!last) return true
    // A blip is asked about again at once, until it has lasted long enough to count.
    const counted = last.blipSince === null || last.kind === 'unreachable'
    const every = !counted ? MINUTE : last.kind ? HOUR : DAY
    // A check ahead of the clock is from before it was set back.
    return last.at > now + MINUTE || now - last.at >= every - SLACK_MS
  }

  // What keeps alerts from getting out. Made of fixed words and a status, never of an answer's text.
  private async look(): Promise<Problem | null> {
    const { resend, settings: { resendDomainId, resendSegmentId, ownerEmail } } = this.deps
    try {
      if (await resend.domainStatus(resendDomainId) !== 'verified') return { kind: 'key or domain',
        text: "The sending domain is not verified, so alerts may not go out. Check the domain's records in Resend." }
      const contact = await resend.contact(ownerEmail)
      if (!contact) return { kind: 'contact missing',
        text: "Your address is not among the contacts in Resend, so you won't get alerts. Add it again." }
      if (contact.unsubscribed) return { kind: 'unsubscribed',
        text: "Your address is unsubscribed in Resend, so you won't get alerts. Subscribe it again there." }
      if (!await resend.segmentSize(resendSegmentId)) return { kind: 'segment empty',
        text: 'The segment that gets the alerts has no contacts in Resend, so nobody gets them. Add your address to it again.' }
      return null
    } catch (error) {
      const known = error instanceof ResendError ? error : null
      if (known?.refused) return { kind: 'key or domain',
        text: `Resend refused the check (HTTP ${known.status}). Check the API key, the domain and the segment in Resend.` }
      const answer = known?.status ? `HTTP ${known.status}` : 'no clear answer'
      return { kind: 'unreachable', blip: true,
        text: `Resend could not be checked for 10 minutes (${answer}). Look at Resend's status page.` }
    }
  }
}
