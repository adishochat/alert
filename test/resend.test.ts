import { inspect } from 'node:util'
import { afterEach, describe, expect, test, vi } from 'vitest'
import { makeResend, ResendError, type ContactList, type Resend } from '../src/resend.ts'

// Made up. No part of it may show up in an error.
const KEY = 're_MadeUp_key123'
const broadcast = {
  segmentId: 'segment-1', from: 'Alert <alert@example.com>', name: 'alert 7', subject: 'a subject', html: '<p>some html</p>', text: 'some text',
}
const email = { from: 'Alert <alert@example.com>', to: 'reader@example.com', subject: 'a subject', text: 'some text' }
const private_ = [KEY, 'MadeUp', 'segment-1', 'example.com', 'reader', 'a subject', 'some html', 'some text', 'free text']

type Reply = () => Response | Promise<Response>
const json = (body: unknown, status = 200): Reply => () => new Response(JSON.stringify(body), { status })
const refused = (status: number, name: unknown) => json({ statusCode: status, name, message: `free text ${KEY} reader@example.com` }, status)
const never: Reply = () => new Promise<Response>(() => {})

function resend(reply: Reply) {
  const calls: { method: string; url: string; headers: Record<string, string>; body: unknown; init: RequestInit }[] = []
  const client = makeResend(KEY, (async (url: string, init: RequestInit) => {
    calls.push({
      method: init.method!, url, headers: init.headers as Record<string, string>,
      body: init.body === undefined ? undefined : JSON.parse(init.body as string), init,
    })
    return reply()
  }) as typeof fetch)
  return { client, calls }
}

async function failure(call: Promise<unknown>): Promise<ResendError> {
  const error = await call.then(() => { throw new Error('the call did not fail') }, (error: unknown) => error) as ResendError
  expect(error).toBeInstanceOf(ResendError)
  expect(error.cause).toBeUndefined()
  const all = [String(error), error.stack, JSON.stringify(error), inspect(error, { showHidden: true, depth: 9 })].join('\n')
  for (const part of private_) expect(all).not.toContain(part)
  return error
}

afterEach(() => { vi.useRealTimers() })

const everyCall: [string, (r: Resend & ContactList) => Promise<unknown>][] = [
  ['createBroadcast', r => r.createBroadcast(broadcast)],
  ['sendBroadcast', r => r.sendBroadcast('b1')],
  ['broadcastStatus', r => r.broadcastStatus('b1')],
  ['sendEmail', r => r.sendEmail(email, 'notice/1')],
  ['domainStatus', r => r.domainStatus('d1')],
  ['contact', r => r.contact('reader@example.com')],
  ['segmentSize', r => r.segmentSize('segment-1')],
  ['createContact', r => r.createContact('reader@example.com', 'segment-1')],
  ['resubscribe', r => r.resubscribe('reader@example.com')],
  ['addToSegment', r => r.addToSegment('reader@example.com', 'segment-1')],
  ['removeContact', r => r.removeContact('c1')],
  ['contactsIn', r => r.contactsIn('segment-1', null)],
  ['contactsUsed', r => r.contactsUsed()],
  ['segmentsOf', r => r.segmentsOf('c1')],
]

describe('uses the documented paths and field names', () => {
  test('creates a draft, without "send"', async () => {
    const { client, calls } = resend(json({ object: 'broadcast', id: 'b1' }))
    expect(await client.createBroadcast(broadcast)).toBe('b1')
    expect(calls).toMatchObject([{ method: 'POST', url: 'https://api.resend.com/broadcasts' }])
    expect(calls[0]!.body).toEqual({
      segment_id: 'segment-1', from: 'Alert <alert@example.com>', name: 'alert 7', subject: 'a subject', html: '<p>some html</p>', text: 'some text',
    })
  })

  test('sends a broadcast', async () => {
    const { client, calls } = resend(json({ id: 'x' }))
    expect(await client.sendBroadcast('b1')).toBeUndefined()
    expect(calls).toMatchObject([{ method: 'POST', url: 'https://api.resend.com/broadcasts/b1/send', body: {} }])
  })

  test.each(['draft', 'scheduled', 'queued', 'sent', 'canceled'])('reads the status %s', async status => {
    const { client, calls } = resend(json({ object: 'broadcast', id: 'b1', html: '<p>…</p>', status }))
    expect(await client.broadcastStatus('b1')).toBe(status)
    expect(calls).toMatchObject([{ method: 'GET', url: 'https://api.resend.com/broadcasts/b1', body: undefined }])
  })

  test('sends an email with the idempotency key', async () => {
    const { client, calls } = resend(json({ id: 'e1' }))
    expect(await client.sendEmail({ ...email, html: '<p>some html</p>' }, 'notice/claude/1')).toBeUndefined()
    await client.sendEmail(email, 'notice/claude/2')
    expect(calls[0]).toMatchObject({ method: 'POST', url: 'https://api.resend.com/emails', headers: { 'Idempotency-Key': 'notice/claude/1' } })
    expect(calls[0]!.body).toEqual({ ...email, html: '<p>some html</p>' })
    expect(calls[1]!.headers['Idempotency-Key']).toBe('notice/claude/2')
    expect(calls[1]!.body).toEqual(email)
  })

  test('reads the status of a domain', async () => {
    const { client, calls } = resend(json({ object: 'domain', id: 'd1', status: 'verified', records: [{ status: 'failed' }] }))
    expect(await client.domainStatus('d1')).toBe('verified')
    expect(calls).toMatchObject([{ method: 'GET', url: 'https://api.resend.com/domains/d1' }])
  })

  test('the calls that change the list', async () => {
    const { client, calls } = resend(json({ object: 'contact', id: 'c1' }))
    await client.createContact('a+b/c@example.com', 'seg/1')
    await client.resubscribe('a+b/c@example.com')
    await client.addToSegment('a+b/c@example.com', 'seg/1')
    await client.removeContact('c1')
    const base = 'https://api.resend.com/contacts'
    expect(calls.map(({ method, url, body }) => [method, url, body])).toEqual([
      ['POST', base, { email: 'a+b/c@example.com', unsubscribed: false, segments: [{ id: 'seg/1' }] }],
      ['PATCH', `${base}/a%2Bb%2Fc%40example.com`, { unsubscribed: false }],
      ['POST', `${base}/a%2Bb%2Fc%40example.com/segments/seg%2F1`, {}],
      ['DELETE', `${base}/c1`, undefined],
    ])
  })

  test('reads one page of a list', async () => {
    const one = { id: 'c1', email: 'a@example.com', unsubscribed: false }
    const { client, calls } = resend(json({ object: 'list', has_more: true, data: [{ ...one, first_name: 'A' }] }))
    expect(await client.contactsIn('s1', null)).toEqual({ contacts: [one], more: true })
    await client.contactsIn('s1', 'c1')
    expect(calls.map(call => call.url)).toEqual(['', '&after=c1'].map(end => `https://api.resend.com/segments/s1/contacts?limit=100${end}`))
    await failure(resend(json({ data: [one, { id: 'c2' }] })).client.contactsIn('s1', null))
  })

  test('lists the segments of a contact', async () => {
    const { client, calls } = resend(json({ object: 'list', data: [{ id: 's1', name: 'A' }, { id: 's2', name: 'B' }], has_more: false }))
    expect(await client.segmentsOf('c1')).toEqual(['s1', 's2'])
    expect(calls).toMatchObject([{ method: 'GET', url: 'https://api.resend.com/contacts/c1/segments?limit=100' }])
    await failure(resend(json({ data: [{ name: 'A' }] })).client.segmentsOf('c1'))
  })

  test('counts the contacts of the account', async () => {
    const { client, calls } = resend(json({ object: 'usage', contacts: { used: 7, limit: 1000 } }))
    expect(await client.contactsUsed()).toBe(7)
    expect(calls).toMatchObject([{ method: 'GET', url: 'https://api.resend.com/usage' }])
    await failure(resend(json({ contacts: null })).client.contactsUsed())
  })

  test('finds a contact by address', async () => {
    const { client, calls } = resend(json({ object: 'contact', id: 'c1', email: 'a+b/c@example.com', first_name: 'A', unsubscribed: true }))
    expect(await client.contact('a+b/c@example.com')).toEqual({ id: 'c1', unsubscribed: true })
    expect(calls).toMatchObject([{ method: 'GET', url: 'https://api.resend.com/contacts/a%2Bb%2Fc%40example.com' }])
  })

  test('a contact that is not there is null', async () => {
    expect(await resend(refused(404, 'not_found')).client.contact('reader@example.com')).toBeNull()
  })

  test('counts the contacts on one page of a segment', async () => {
    const { client, calls } = resend(json({ object: 'list', has_more: false, data: [{ id: 'c1' }, { id: 'c2' }] }))
    expect(await client.segmentSize('segment-1')).toBe(2)
    expect(calls).toMatchObject([{ method: 'GET', url: 'https://api.resend.com/segments/segment-1/contacts?limit=100' }])
  })

  test('an id can not change the path', async () => {
    const { client, calls } = resend(json({ id: 'x', status: 'draft', data: [] }))
    await client.sendBroadcast('../a?b')
    await client.broadcastStatus('../a?b')
    await client.domainStatus('../a?b')
    await client.segmentSize('../a?b')
    for (const { url } of calls) expect(url).toContain('/..%2Fa%3Fb')
  })

  test('every request carries the key and the name of the program, and follows no redirect', async () => {
    for (const [, call] of everyCall) {
      const { client, calls } = resend(refused(500, 'application_error'))
      await failure(call(client))
      expect(calls[0]!.headers).toMatchObject({ Authorization: `Bearer ${KEY}`, 'User-Agent': 'alert' })
      expect(calls[0]!.headers['Content-Type']).toBe(calls[0]!.body ? 'application/json' : undefined)
      expect(calls[0]!.init.redirect).toBe('error')
    }
  })
})

describe('an error never contains the key', () => {
  test.each(everyCall)('nor anything that was sent: %s', async (_name, call) => {
    const { status, message } = await failure(call(resend(refused(422, 'validation_error')).client))
    expect(status).toBe(422)
    expect(message).toMatch(/^could not [a-z ]+: HTTP 422 validation_error$/)
  })

  test.each([
    KEY, `x${KEY}`, 'reader@example.com', 'free text', 'a'.repeat(100), '', 7, null, { a: 1 },
  ])('an odd error name is left out: %j', async name => {
    const { message } = await failure(resend(refused(401, name)).client.sendBroadcast('b1'))
    expect(message).toBe('could not send the broadcast: HTTP 401')
  })

  test('also when the key itself looks like an error name', async () => {
    const client = makeResend('re_made_up', (async () => refused(401, 'bad_re_made_up')()) as unknown as typeof fetch)
    const error = await client.sendBroadcast('b1').catch((error: unknown) => error)
    expect(String(error)).toBe('ResendError: could not send the broadcast: HTTP 401')
  })

  test('an error page without JSON still has its status', async () => {
    const error = await failure(resend(() => new Response('<h1>free text</h1>', { status: 502 })).client.sendBroadcast('b1'))
    expect(error).toMatchObject({ status: 502, message: 'could not send the broadcast: HTTP 502' })
  })

  test.each(everyCall)('nor what fetch said: %s', async (_name, call) => {
    const error = await failure(call(resend(() => { throw new TypeError(`free text ${KEY}`, { cause: new Error(KEY) }) }).client))
    expect(error.status).toBeNull()
    expect(error.message).toMatch(/^could not [a-z ]+: no clear answer$/)
  })

  test('nor when the key can not be sent as a header', async () => {
    const client = makeResend(`${KEY}\n${KEY}`, (async (_url: string, init: RequestInit) => {
      new Headers(init.headers)
      return json({ id: 'b1' })()
    }) as typeof fetch)
    expect((await failure(client.createBroadcast(broadcast))).status).toBeNull()
  })
})

describe('an answer that can not be used is no clear answer', () => {
  test.each([
    ['not JSON', () => new Response('ok')],
    ['empty', () => new Response('')],
    ['no field', json({ object: 'x' })],
    ['a list', json(['b1'])],
    ['null', json(null)],
    ['wrong types', json({ id: 7, status: 7, unsubscribed: 'no', data: {} })],
    ['empty fields', json({ id: '', status: '', unsubscribed: false })],
    ['a body that breaks off', () => new Response(new ReadableStream({ start: c => c.error(new Error(KEY)) }))],
  ] satisfies [string, Reply][])('%s', async (_name, reply) => {
    // The status alone says that these worked.
    const needNoAnswer = ['resubscribe', 'addToSegment', 'removeContact']
    for (const [name, call] of everyCall)
      if (!needNoAnswer.includes(name)) expect((await failure(call(resend(reply).client))).status).toBeNull()
  })

  test('a contact that does not say whether it is unsubscribed', async () => {
    expect((await failure(resend(json({ id: 'c1' })).client.contact('reader@example.com'))).status).toBeNull()
  })

  test('an unknown broadcast status', async () => {
    expect((await failure(resend(json({ id: 'b1', status: 'paused' })).client.broadcastStatus('b1'))).status).toBeNull()
  })
})

describe('the whole request has 10 seconds', () => {
  const stalled: Reply = () => new Response(new ReadableStream({ start: c => c.enqueue(new TextEncoder().encode('{"id":')) }))
  test.each([['no answer', never], ['a body that never ends', stalled]])('%s', async (_name, reply) => {
    vi.useFakeTimers()
    for (const [, call] of everyCall) {
      const { client, calls } = resend(reply)
      let error: unknown
      call(client).catch(e => { error = e })
      await vi.advanceTimersByTimeAsync(9_999)
      expect(error).toBeUndefined()
      expect(calls[0]!.init.signal!.aborted).toBe(false)
      await vi.advanceTimersByTimeAsync(1)
      expect(error).toMatchObject({ status: null })
      expect(calls[0]!.init.signal!.aborted).toBe(true)
      expect(vi.getTimerCount()).toBe(0)
    }
  })

  test('nothing is left behind after an answer or an error', async () => {
    vi.useFakeTimers()
    await resend(json({ id: 'b1' })).client.createBroadcast(broadcast)
    expect(vi.getTimerCount()).toBe(0)
    await failure(resend(refused(500, 'application_error')).client.createBroadcast(broadcast))
    expect(vi.getTimerCount()).toBe(0)
  })
})
