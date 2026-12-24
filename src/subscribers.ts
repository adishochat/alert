// The public list, which lives in Resend.
import { MINUTE, within, type Clock } from './clock.ts'
import type { ContactList, Resend } from './resend.ts'

// Over 1,000 contacts in the account, Resend's free plan refuses every broadcast, so that nobody would get an alert. This
// leaves room for contacts that are added some other way.
export const MAX_CONTACTS = 990
const COUNT_AGAIN_MS = 5 * MINUTE
const MOST_PAGES = 20
const FIRST_COUNT_MS = 2000                                // a visitor waits no longer for the first count

interface Deps { resend: Pick<Resend, 'contact'> & ContactList; segmentId: string; ownerEmail: string; clock: Clock }

export class Subscribers {
  private deps: Deps
  private count: number | null = null                      // null = never read
  private countedAt = -Infinity
  private counting: Promise<void> = Promise.resolve()

  constructor(deps: Deps) {
    this.deps = deps
  }

  // By the last known count, while a new one is on its way, so that a slow Resend doesn't hold up the page. Without any
  // count joining goes on: Resend itself doesn't refuse contacts.
  async isFull(): Promise<boolean> {
    const now = this.deps.clock.now()
    if (Math.abs(now - this.countedAt) >= COUNT_AGAIN_MS) {
      this.countedAt = now
      this.counting = this.recount()
    }
    if (this.count === null) await within(FIRST_COUNT_MS, this.counting, undefined)
    return this.count !== null && this.count >= MAX_CONTACTS
  }

  private async recount(): Promise<void> {
    try {
      this.count = await this.deps.resend.contactsUsed()
    } catch {
      // The last known one stands.
    }
  }

  // Whether alerts go to this address. The account may hold it for another list only.
  async has(email: string): Promise<boolean> {
    const { resend, segmentId } = this.deps
    const known = await resend.contact(email)
    return known !== null && !known.unsubscribed && (await resend.segmentsOf(known.id)).includes(segmentId)
  }

  // Resend's documentation doesn't say what creating a contact that exists does, so each is looked up first.
  async add(email: string): Promise<void> {
    const { resend, segmentId } = this.deps
    const known = await resend.contact(email)
    if (!known) {
      await resend.createContact(email, segmentId)
      if (this.count !== null) this.count++
      return
    }
    // The list first: if the second call fails, the person isn't told that it worked and tries again.
    await resend.addToSegment(email, segmentId)
    if (known.unsubscribed) await resend.resubscribe(email)
  }

  // Removes those who unsubscribed, because they too count toward the limit. Only from this list, as the account may have
  // others. The owner stays: the daily mail check looks for that contact.
  async tidy(): Promise<number> {
    const { resend, segmentId, ownerEmail } = this.deps
    const gone: string[] = []
    let after: string | null = null
    for (let page = 0; page < MOST_PAGES; page++) {
      const { contacts, more } = await resend.contactsIn(segmentId, after)
      for (const { id, email, unsubscribed } of contacts)
        if (unsubscribed && email.toLowerCase() !== ownerEmail.toLowerCase()) gone.push(id)
      if (!more || !contacts.length) break
      after = contacts.at(-1)!.id
    }
    for (const id of gone) await resend.removeContact(id)
    this.countedAt = -Infinity
    return gone.length
  }
}
