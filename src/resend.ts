// The calls to Resend. An error is made of fixed words, the status and Resend's own name for the error, and never of
// anything that was sent or of the free text in an answer.
const API = 'https://api.resend.com'
export const TIMEOUT_MS = 10_000                    // for a whole request

export class ResendError extends Error {
  status: number | null                             // null = no clear answer: Resend may or may not have done it
  constructor(status: number | null, message: string) {
    super(message)
    this.name = 'ResendError'
    this.status = status
  }
  // A clear no. 429 only says to come back later.
  get refused(): boolean {
    return this.status !== null && this.status < 500 && this.status !== 429
  }
}

const STATUSES = ['draft', 'scheduled', 'queued', 'sent', 'canceled'] as const
export type BroadcastStatus = typeof STATUSES[number]

export interface Resend {
  createBroadcast(b: { segmentId: string; from: string; name: string; subject: string; html: string; text: string }): Promise<string>
  sendBroadcast(id: string): Promise<void>
  broadcastStatus(id: string): Promise<BroadcastStatus>
  sendEmail(e: { from: string; to: string; subject: string; html?: string; text: string }, idempotencyKey: string): Promise<void>
  domainStatus(id: string): Promise<string>         // 'verified' when good
  contact(email: string): Promise<{ id: string; unsubscribed: boolean } | null>
  segmentSize(id: string): Promise<number>          // stops counting at 100
}

// The list of subscribers. The account may hold other contacts too: what lists or counts says which it means.
export interface ContactList {
  createContact(email: string, segmentId: string): Promise<void>
  resubscribe(email: string): Promise<void>
  addToSegment(email: string, segmentId: string): Promise<void>
  removeContact(id: string): Promise<void>
  segmentsOf(contactId: string): Promise<string[]>  // their ids, 100 at most
  // One page of a segment's contacts, after the one with this id.
  contactsIn(segmentId: string, after: string | null): Promise<{ contacts: { id: string; email: string; unsubscribed: boolean }[]; more: boolean }>
  contactsUsed(): Promise<number>                   // in the whole account, which is what the free plan limits
}

type Answer = Record<string, unknown>
interface Request<T> {
  what: string                                      // for the error
  path: string
  method?: 'PATCH' | 'DELETE'
  post?: object                                     // the body; without it and a method, the request is a GET
  headers?: Record<string, string>
  read: (answer: Answer) => T | undefined           // undefined = the answer can't be used
}

export function makeResend(apiKey: string, fetchImpl: typeof fetch = fetch): Resend & ContactList {
  async function exchange<T>({ what, path, method, post, headers, read }: Request<T>, signal: AbortSignal): Promise<T> {
    const response = await fetchImpl(API + path, {
      method: method ?? (post ? 'POST' : 'GET'),
      headers: {
        Authorization: `Bearer ${apiKey}`, 'User-Agent': 'alert', ...(post && { 'Content-Type': 'application/json' }), ...headers,
      },
      redirect: 'error',
      ...(post && { body: JSON.stringify(post) }),
      signal,
    })
    const answer = parse(await response.text())
    if (!response.ok) throw new ResendError(response.status, `could not ${what}: HTTP ${response.status}${errorName(answer.name)}`)
    const result = read(answer)
    if (result === undefined) throw unclear(what)
    return result
  }

  // One time limit for all of it, the body too.
  async function ask<T>(request: Request<T>): Promise<T> {
    const ending = new AbortController()
    let timer: NodeJS.Timeout | undefined
    const timedOut = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        ending.abort()
        reject(unclear(request.what))
      }, TIMEOUT_MS)
    })
    try {
      return await Promise.race([exchange(request, ending.signal), timedOut])
    } catch (error) {
      // What fetch says may hold the key.
      throw error instanceof ResendError ? error : unclear(request.what)
    } finally {
      clearTimeout(timer)
    }
  }

  // Resend's names are like rate_limit_exceeded. Anything else in that place isn't repeated.
  function errorName(name: unknown): string {
    const isName = typeof name === 'string' && /^[a-z_]{1,50}$/.test(name) && !name.includes(apiKey)
    return isName ? ` ${name}` : ''
  }

  return {
    createBroadcast: ({ segmentId, from, name, subject, html, text }) => ask({
      what: 'create the broadcast', path: '/broadcasts', post: { segment_id: segmentId, from, name, subject, html, text }, read: idOf,
    }),
    async sendBroadcast(id) {
      await ask({ what: 'send the broadcast', path: `/broadcasts/${encodeURIComponent(id)}/send`, post: {}, read: idOf })
    },
    broadcastStatus: id => ask({
      what: 'read the status of the broadcast', path: `/broadcasts/${encodeURIComponent(id)}`,
      read: ({ status }) => STATUSES.find(known => known === status),
    }),
    async sendEmail({ from, to, subject, html, text }, idempotencyKey) {
      await ask({
        what: 'send the email', path: '/emails', post: { from, to, subject, html, text },
        headers: { 'Idempotency-Key': idempotencyKey }, read: idOf,
      })
    },
    domainStatus: id => ask({
      what: 'read the status of the domain', path: `/domains/${encodeURIComponent(id)}`, read: ({ status }) => filled(status),
    }),
    async contact(email) {
      try {
        return await ask({
          what: 'read the contact', path: `/contacts/${encodeURIComponent(email)}`,
          read(answer) {
            const id = idOf(answer), { unsubscribed } = answer
            return id && typeof unsubscribed === 'boolean' ? { id, unsubscribed } : undefined
          },
        })
      } catch (error) {
        if (error instanceof ResendError && error.status === 404) return null
        throw error
      }
    },
    segmentSize: id => ask({
      what: 'count the contacts', path: `/segments/${encodeURIComponent(id)}/contacts?limit=100`,
      read: ({ data }) => Array.isArray(data) ? data.length : undefined,
    }),
    async createContact(email, segmentId) {
      await ask({
        what: 'create the contact', path: '/contacts', post: { email, unsubscribed: false, segments: [{ id: segmentId }] }, read: idOf,
      })
    },
    async resubscribe(email) {
      await ask({
        what: 'subscribe the contact again', path: `/contacts/${encodeURIComponent(email)}`, method: 'PATCH', post: { unsubscribed: false },
        read: done,
      })
    },
    async addToSegment(email, segmentId) {
      await ask({
        what: 'add the contact to the list', path: `/contacts/${encodeURIComponent(email)}/segments/${encodeURIComponent(segmentId)}`,
        post: {}, read: done,
      })
    },
    async removeContact(id) {
      await ask({ what: 'remove the contact', path: `/contacts/${encodeURIComponent(id)}`, method: 'DELETE', read: done })
    },
    segmentsOf: contactId => ask({
      what: 'list the segments of the contact', path: `/contacts/${encodeURIComponent(contactId)}/segments?limit=100`,
      read({ data }) {
        if (!Array.isArray(data)) return undefined
        const ids = data.flatMap(segment => idOf(segment ?? {}) ?? [])
        return ids.length === data.length ? ids : undefined
      },
    }),
    contactsIn: (segmentId, after) => ask({
      what: 'list the contacts',
      path: `/segments/${encodeURIComponent(segmentId)}/contacts?limit=100${after ? `&after=${encodeURIComponent(after)}` : ''}`,
      read({ data, has_more: more }) {
        if (!Array.isArray(data)) return undefined
        const contacts = data.flatMap(({ id, email, unsubscribed }) =>
          filled(id) && filled(email) && typeof unsubscribed === 'boolean' ? [{ id, email, unsubscribed }] : [])
        // One that can't be read would end the pages early, or be passed over in silence.
        return contacts.length === data.length ? { contacts, more: more === true } : undefined
      },
    }),
    contactsUsed: () => ask({
      what: 'read the usage', path: '/usage',
      read({ contacts }) {
        const used = (contacts as { used?: unknown } | null | undefined)?.used
        return typeof used === 'number' && Number.isFinite(used) ? used : undefined
      },
    }),
  }
}

const unclear = (what: string) => new ResendError(null, `could not ${what}: no clear answer`)

const filled = (value: unknown) => typeof value === 'string' && value !== '' ? value : undefined
const idOf = ({ id }: Answer) => filled(id)
// What these answer isn't used, and the status already said that it worked.
const done = () => true

// Anything but an object counts as one with no fields.
function parse(text: string): Answer {
  try {
    const value: unknown = JSON.parse(text)
    return typeof value === 'object' && value !== null ? value as Answer : {}
  } catch {
    return {}
  }
}
