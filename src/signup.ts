// Signing up. An address waits here only until its owner presses the button behind the link; then only Resend has it.
import { createHash, randomBytes } from 'node:crypto'
import { HOUR, within, type Clock } from './clock.ts'
import { renderConfirmation } from './email.ts'
import { ResendError, type Resend } from './resend.ts'
import type { Settings } from './settings.ts'
import type { PendingRow, Store } from './store.ts'
import type { Subscribers } from './subscribers.ts'

export const LINK_HOURS = 48, CONFIRMATIONS_PER_DAY = 80, PER_ADDRESS_PER_DAY = 3
const ANSWER_WITHIN_MS = 6000                              // the web server cuts a request off after 10 seconds
const LOOK_UP_WITHIN_MS = 3000                            // the check of the person before it may take 5
const WAITS_MS = [2_000, 10_000]                           // between the tries of one email

interface Deps {
  store: Store; clock: Clock; settings: Pick<Settings, 'publicUrl' | 'mailFrom' | 'signupOpen'>
  resend: Pick<Resend, 'sendEmail'>; subscribers: Pick<Subscribers, 'isFull' | 'has' | 'add'>
  notifyOwner: (key: 'confirmations-cap' | 'list-full') => void
  // Its fields never hold an address or a token.
  log?: (event: string, fields?: Record<string, unknown>) => void
  newToken?: () => string
  sleep?: (ms: number) => Promise<void>
}

export class Signup {
  private deps: Deps
  private confirming = new Map<string, Promise<'ok' | 'tryAgain'>>()   // by the token's hash

  constructor(deps: Deps) {
    this.deps = deps
  }

  // To be called only for a person, as it tells whether the address is on the list.
  async request(email: string): Promise<'sent' | 'already' | 'full' | 'busy'> {
    const { store, clock, settings, subscribers, notifyOwner, newToken = randomToken } = this.deps
    if (!settings.signupOpen) return 'busy'
    const [isOnList, isFull] = await Promise.all([this.isOnList(email), subscribers.isFull()])
    if (isOnList) return 'already'
    if (isFull) {
      notifyOwner('list-full')
      return 'full'
    }
    const now = clock.now()
    if (store.countPending(email, now - 24 * HOUR) >= PER_ADDRESS_PER_DAY) return 'sent'
    // Resend's day is UTC. Kept in the database, so that a restart doesn't begin it anew.
    const day = new Date(now).toISOString().slice(0, 10)
    const [storedDay, storedCount] = (store.getValue('signup:confirmations') ?? '').split(' ')
    const today = storedDay === day ? Number(storedCount) : 0
    if (today >= CONFIRMATIONS_PER_DAY) {
      notifyOwner('confirmations-cap')
      return 'busy'
    }
    const token = newToken(), tokenHash = hash(token)
    store.tx(() => {
      store.setValue('signup:confirmations', `${day} ${today + 1}`)
      store.addPending(tokenHash, email, now)
    })
    // Not waited for: the tries can take longer than the web server allows.
    void this.send(email, token, tokenHash)
    return 'sent'
  }

  // Changes nothing, because mail scanners open links too.
  linkIsGood(token: string): boolean {
    return this.find(token) !== null
  }

  async confirm(token: string): Promise<'ok' | 'badLink' | 'full' | 'tryAgain'> {
    const { settings, subscribers, notifyOwner } = this.deps
    const row = this.find(token)
    if (!row) return 'badLink'
    if (row.email === null) return 'ok'
    if (!settings.signupOpen) return 'tryAgain'
    if (await subscribers.isFull()) {
      notifyOwner('list-full')
      return 'full'
    }
    const { tokenHash, email } = row
    // The button pressed twice is one confirmation.
    let running = this.confirming.get(tokenHash)
    if (!running) {
      running = this.add(email).finally(() => this.confirming.delete(tokenHash))
      this.confirming.set(tokenHash, running)
    }
    // Whoever tries again after that finds it done, or still under way.
    return within(ANSWER_WITHIN_MS, running, 'tryAgain')
  }

  // To be called every hour.
  cleanUp(): void {
    this.deps.store.deletePending(this.deps.clock.now() - LINK_HOURS * HOUR)
  }

  // When Resend doesn't say, the link is sent: confirming again adds nobody twice.
  private isOnList(email: string): Promise<boolean> {
    const look = this.deps.subscribers.has(email).catch(error => {
      this.log('address not looked up', error)
      return false
    })
    return within(LOOK_UP_WITHIN_MS, look, false)
  }

  private find(token: string): PendingRow | null {
    if (!/^[\w-]{43}$/.test(token)) return null
    const row = this.deps.store.pending(hash(token))
    return row && this.deps.clock.now() - row.createdAt < LINK_HOURS * HOUR ? row : null
  }

  private async add(email: string): Promise<'ok' | 'tryAgain'> {
    const { store, clock, subscribers } = this.deps
    try {
      await subscribers.add(email)
    } catch (error) {
      this.log('sign-up not confirmed', error)
      return 'tryAgain'
    }
    store.confirmPending(email, clock.now())
    return 'ok'
  }

  private async send(email: string, token: string, tokenHash: string): Promise<void> {
    const { settings, resend, sleep = realSleep } = this.deps
    const mail = { from: settings.mailFrom, to: email, ...renderConfirmation(`${settings.publicUrl}/confirm?t=${token}`) }
    for (let tries = 0; ; tries++) {
      try {
        return await resend.sendEmail(mail, `confirm/${tokenHash}`)
      } catch (error) {
        // A clear no stays one.
        const wait = error instanceof ResendError && error.refused ? undefined : WAITS_MS[tries]
        if (wait === undefined) return this.log('confirmation not sent', error)
        await sleep(wait)
      }
    }
  }

  private log(event: string, error: unknown): void {
    // Only Resend's errors are known to hold nothing that was sent.
    this.deps.log?.(event, { error: error instanceof ResendError ? error.message : 'unknown' })
  }
}

const randomToken = () => randomBytes(32).toString('base64url')
const hash = (token: string) => createHash('sha256').update(token).digest('hex')
const realSleep = (ms: number) => new Promise<void>(resolve => { setTimeout(resolve, ms).unref() })

const LOCAL = /^[a-z0-9!#$%&'*+/=?^_`{|}~-]+(?:\.[a-z0-9!#$%&'*+/=?^_`{|}~-]+)*$/i
const DOMAIN = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+(?:[a-z]{2,63}|xn--[a-z0-9-]{1,59})$/

// One plain address, with its domain in lower case, or null.
export function cleanEmail(raw: string): string | null {
  // Copying from Hebrew text can bring direction marks along.
  const text = raw.replace(/[\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, '').trim()
  if (text.length > 254) return null
  const at = text.lastIndexOf('@')
  const local = text.slice(0, Math.max(at, 0)), domain = text.slice(at + 1).toLowerCase()
  return local.length <= 64 && LOCAL.test(local) && DOMAIN.test(domain) ? `${local}@${domain}` : null
}
