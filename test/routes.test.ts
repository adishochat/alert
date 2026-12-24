// The page's addresses, through the real service. Only Resend and Cloudflare are faked.
import { request } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterEach, beforeEach, expect, test } from 'vitest'
import { fileURLToPath } from 'node:url'
import { systemClock } from '../src/clock.ts'
import { readJudgeConfig } from '../src/judge.ts'
import { buildService } from '../src/main.ts'
import { escapeHtml } from '../src/html.ts'
import { readSettings } from '../src/settings.ts'
import type { Source } from '../src/sources.ts'
import { MAX_CONTACTS } from '../src/subscribers.ts'
import { COPY } from '../src/web/copy.ts'

const CONFIG = readJudgeConfig(fileURLToPath(new URL('../config/judge.json', import.meta.url)))
const FORM = 'id="join"'
const YNET: Source = { id: 'ynetalerts', name: 'ynet', kind: 'telegram', url: 'https://t.me/s/ynetalerts', intervalSeconds: 15 }

let service: ReturnType<typeof buildService> | undefined, port: number
let mails: { to: string; text: string }[], added: string[], logged: string[], checked: [string, string][], isPerson: boolean, used: number

beforeEach(() => { mails = []; added = []; logged = []; checked = []; isPerson = true; used = 1 })
afterEach(async () => {
  await service?.stop()
  service = undefined
})

async function start(env: Record<string, string> = {}) {
  const settings = {
    ...readSettings({
      MAIL_MODE: 'resend', MAIL_FROM: 'Alert <alert@example.com>', OWNER_EMAIL: 'owner@example.com', RESEND_API_KEY: 'made-up-key',
      RESEND_DOMAIN_ID: 'made-up-domain', RESEND_SEGMENT_ID: 'made-up-list', RESEND_PUBLIC_SEGMENT_ID: 'made-up-list', ALERT_DB: ':memory:',
      PUBLIC_URL: 'https://alert.example.com', REDIRECT_HOSTS: 'alerts.example.com', TURNSTILE_SITE_KEY: 'site-key', TURNSTILE_SECRET: 'made-up-secret',
      SIGNUP_OPEN: '1', CLAUDE_BIN: '', ...env,
    }),
    port: 0,
  }
  service = buildService({
    settings, judge: CONFIG, sources: [YNET], clock: systemClock, fetchText: async () => '', engines: [],
    resend: {
      createBroadcast: async () => 'b', sendBroadcast: async () => {}, broadcastStatus: async () => 'sent', domainStatus: async () => 'verified',
      sendEmail: async mail => { mails.push(mail) }, contact: async email => email === 'known@example.com' ? { id: 'k', unsubscribed: false } : email === 'elsewhere@example.com' ? { id: 'e', unsubscribed: false } : email.startsWith('owner') ? { id: 'o', unsubscribed: false } : null,
      segmentSize: async () => 1,
    },
    list: {
      createContact: async email => { added.push(email) }, resubscribe: async () => {}, addToSegment: async email => { added.push(email) },
      removeContact: async () => {}, contactsIn: async () => ({ contacts: [], more: false }), contactsUsed: async () => used,
      segmentsOf: async id => id === 'k' ? ['made-up-list'] : ['another-list'],
    },
    checkPerson: async (token, ip) => { checked.push([token, ip]); return isPerson },
    log: (event, fields) => { logged.push(JSON.stringify({ event, ...fields })) },
  })
  await service.start()
  port = (service.server.address() as AddressInfo).port
}

function ask(path: string, { method = 'GET', body, headers = {} }: { method?: string; body?: string; headers?: Record<string, string> } = {}) {
  return new Promise<{ status: number; headers: Record<string, any>; body: string }>((resolve, reject) => {
    const sent = request({ host: '127.0.0.1', port, path, method, agent: false, headers }, res => {
      let text = ''
      res.setEncoding('utf8').on('data', chunk => { text += chunk })
      res.on('end', () => resolve({ status: res.statusCode!, headers: res.headers, body: text }))
    })
    sent.on('error', reject)
    sent.end(body)
  })
}
const post = (path: string, fields: Record<string, string>, headers = {}) =>
  ask(path, { method: 'POST', body: String(new URLSearchParams(fields)), headers })
const join = (email: string, headers = {}) => post('/subscribe', { email, 'cf-turnstile-response': 'tt' }, headers)
const lastToken = () => /\?t=([\w-]+)/.exec(mails.at(-1)!.text)![1]!

test('a whole sign-up, with no address and no token in the log', async () => {
  await start()
  expect((await ask('/')).body).toContain(FORM)
  const sent = await join(' reader@Example.com ')
  expect([sent.status, sent.body.includes(COPY.cards.sent.heading)]).toEqual([200, true])
  expect(checked).toEqual([['tt', '127.0.0.1']])
  expect(mails.map(mail => mail.to)).toEqual(['reader@example.com'])
  const token = lastToken()
  const opened = await ask(`/confirm?t=${token}`)
  expect(opened.body).toContain(COPY.cards.confirm.heading)
  expect(opened.body).toContain(`value="${token}"`)
  expect(added).toEqual([])
  for (let i = 0; i < 2; i++) expect((await post('/confirm', { t: token })).body).toContain(COPY.cards.ok.heading)
  expect(added).toEqual(['reader@example.com'])
  expect(logged.join('\n')).not.toMatch(/reader|@example/i)
  expect(logged.join('\n')).not.toContain(token)
})

test('an address on the list is sent on to a page that says so, and gets no email', async () => {
  await start()
  const known = await join('known@example.com')
  expect([known.status, known.headers.location, mails]).toEqual([303, '/already-subscribed', []])
  const page = await ask('/already-subscribed')
  expect([page.status, page.body.includes(COPY.cards.already.heading)]).toEqual([200, true])
  // In the account, but not on this list.
  expect((await join('elsewhere@example.com')).body).toContain(COPY.cards.sent.heading)
  expect(mails.map(mail => mail.to)).toEqual(['elsewhere@example.com'])
  expect(logged.join()).not.toMatch(/known@|elsewhere@/)
})

test('whether an address is on the list is told only after the check of the person', async () => {
  await start()
  isPerson = false
  expect((await join('known@example.com')).status).toBe(403)
})

test('a bad address comes back in the form, and goes no further', async () => {
  await start()
  for (let i = 0; i < 7; i++) {
    const answer = await join('nope"<')
    expect(answer.status).toBe(400)
    expect(answer.body).toContain(COPY.errors.address)
    expect(answer.body).toContain('value="nope&quot;&lt;"')
  }
  expect(checked).toEqual([])
  expect((await join('a@example.com')).status).toBe(200)
})

test('many people behind one IP can sign up', async () => {
  await start({ CLIENT_IP_HEADER: 'X-Visitor' })
  for (let i = 0; i < 20; i++) expect((await join(`p${i}@example.com`, { 'x-visitor': '192.0.2.1' })).status).toBe(200)
  expect(mails).toHaveLength(20)
})

test('the IP comes from the named header only, and from the connection when that holds none', async () => {
  await start({ CLIENT_IP_HEADER: 'X-Visitor' })
  await join('a@example.com', { 'x-visitor': '192.0.2.7', 'x-forwarded-for': '192.0.2.8' })
  await join('b@example.com', { 'x-visitor': 'nonsense' })
  expect(checked.map(([, ip]) => ip)).toEqual(['192.0.2.7', '127.0.0.1'])
  await service!.stop()
  await start()
  await join('c@example.com', { 'x-visitor': '192.0.2.7' })
  expect(checked.at(-1)![1]).toBe('127.0.0.1')
})

test('a failed person check keeps the typed address and sends nothing', async () => {
  await start()
  isPerson = false
  const answer = await join('a@example.com')
  expect(answer.status).toBe(403)
  expect(answer.body).toContain(COPY.errors.person)
  expect(answer.body).toContain('value="a@example.com"')
  expect(mails).toEqual([])
})

test('with sign-up closed nothing is sent, and the page says so', async () => {
  await start({ SIGNUP_OPEN: '0' })
  for (const { body } of [await ask('/'), await join('a@example.com')]) {
    expect(body).toContain(COPY.cards.busy.heading)
    expect(body).not.toContain(FORM)
  }
  expect([mails, checked]).toEqual([[], []])
})

test('alerts going to another list keep sign-up closed, and the log says why', async () => {
  await start({ RESEND_PUBLIC_SEGMENT_ID: 'another-list' })
  expect((await ask('/')).body).toContain(COPY.cards.busy.heading)
  expect(logged.join()).toContain('sign-up stays closed')
})

test('a full list shows on the first page', async () => {
  used = MAX_CONTACTS
  await start()
  expect((await ask('/')).body).toContain(COPY.cards.full.lines[0])
})

test('an alert that was sent shows on the first page, with the name of its source', async () => {
  await start()
  const { store } = service!, post = { source: 'ynetalerts', id: '1', at: Date.now(), text: 'x', url: 'https://t.me/ynetalerts/1' }
  store.addPosts([{ post, queue: true }], post.at)
  store.logAnswer({
    by: 'claude', source: post.source, postId: post.id, kind: 'new', area: 'north', when: 'now', sure: 90, title: 'x', official: false,
    eventId: 1, outcome: 'email', askedAt: post.at, answeredAt: post.at,
  })
  const id = store.insertEmail({ eventId: 1, kind: 'first', subject: 'a new alert', html: '', text: '', createdAt: post.at })
  expect((await ask('/')).body).not.toContain('a new alert')
  store.updateEmail(id, { state: 'sent' })
  expect((await ask('/')).body).toMatch(/a new alert.*? · ynet</)
})

test('the page shows the earlier cases when the alerts cannot be read', async () => {
  await start()
  service!.store.lastAlerts = () => { throw new Error('locked') }
  expect((await ask('/')).body).toContain(COPY.alerts.earlier[0].subject)
})

test('without PUBLIC_URL there is no page', async () => {
  await start({ PUBLIC_URL: '', SIGNUP_OPEN: '0' })
  expect((await ask('/')).status).toBe(404)
  expect((await ask('/ready')).status).toBe(200)
})

test('alerts. forwards to alert. and keeps the path and query', async () => {
  await start()
  const answer = await ask('/confirm?t=x', { headers: { host: 'Alerts.example.com:443' } })
  expect([answer.status, answer.headers.location]).toEqual([301, 'https://alert.example.com/confirm?t=x'])
  expect((await ask('//evil.example', { headers: { host: 'alerts.example.com' } })).headers.location).toBe('https://alert.example.com//evil.example')
})

test('a body over 4 KB gets 413', async () => {
  await start()
  expect((await join('a'.repeat(5000))).status).toBe(413)
  expect((await post('/confirm', { t: 'a'.repeat(5000) })).status).toBe(413)
  expect((await ask('/')).status).toBe(200)
})

test('a bad link says so', async () => {
  await start()
  for (const path of ['/confirm', '/confirm?t=', '/confirm?t=%00', `/confirm?t=${'x'.repeat(43)}`]) {
    const answer = await ask(path)
    expect([answer.status, answer.body.includes(COPY.cards.badLink.heading)]).toEqual([404, true])
  }
})

test('the statement about accessibility has the address from the settings, also with sign-up closed', async () => {
  await start({ SIGNUP_OPEN: '0', ACCESSIBILITY_EMAIL: 'access@example.com' })
  const { status, body } = await ask('/accessibility')
  expect([status, body.includes(escapeHtml(COPY.accessibility.intro)), body.includes('mailto:access@example.com')]).toEqual([200, true, true])
})

test('every page has the safety headers, with a nonce of its own', async () => {
  await start()
  const pages = [await ask('/'), await ask('/confirm?t=x'), await join('x'), await join('a@example.com')]
  for (const { headers, body } of pages) {
    const policy = headers['content-security-policy']
    const nonce = /nonce="([^"]+)"/.exec(body)![1]
    expect(policy).toContain("default-src 'none'")
    expect(policy).toContain(`script-src 'nonce-${nonce}'`)
    expect(policy).toContain("form-action 'self'")
    expect(policy).toContain("frame-ancestors 'none'")
    expect(policy).not.toMatch(/unsafe|\*/)
    expect(headers).toMatchObject({ 'cache-control': 'no-store, no-transform', 'x-content-type-options': 'nosniff' })
  }
  expect(new Set(pages.map(page => page.headers['content-security-policy'])).size).toBe(4)
  expect(pages[1]!.headers['referrer-policy']).toBe('no-referrer')
})

test('the status says only two things', async () => {
  await start()
  expect(JSON.parse((await ask('/status.json')).body)).toEqual({ healthy: false, lastReadSecondsAgo: null })
})
