// The page's addresses, through the real service. Only Resend and Cloudflare are faked.
import { request } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterEach, beforeEach, expect, test } from 'vitest'
import { fileURLToPath } from 'node:url'
import { systemClock } from '../src/clock.ts'
import { readJudgeConfig } from '../src/judge.ts'
import { buildService } from '../src/main.ts'
import { readSettings } from '../src/settings.ts'
import { MAX_CONTACTS } from '../src/subscribers.ts'
import { COPY } from '../src/web/copy.ts'
import { networkOf } from '../src/web/routes.ts'

const CONFIG = readJudgeConfig(fileURLToPath(new URL('../config/judge.json', import.meta.url)))
const FORM = 'id="join"'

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
    settings, judge: CONFIG, sources: [], clock: systemClock, fetchText: async () => '', engines: [],
    resend: {
      createBroadcast: async () => 'b', sendBroadcast: async () => {}, broadcastStatus: async () => 'sent', domainStatus: async () => 'verified',
      sendEmail: async mail => { mails.push(mail) }, contact: async email => email === 'known@example.com' ? { id: 'k', unsubscribed: false } : email.startsWith('owner') ? { id: 'o', unsubscribed: false } : null,
      segmentSize: async () => 1,
    },
    list: {
      createContact: async email => { added.push(email) }, resubscribe: async () => {}, addToSegment: async email => { added.push(email) },
      removeContact: async () => {}, contactsIn: async () => ({ contacts: [], more: false }), contactsUsed: async () => used,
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

test('an address on the list gets the same answer and email as one that is not', async () => {
  await start()
  const [known, other] = [await join('known@example.com'), await join('other@example.com')]
  const plain = (html: string) => html.replaceAll(/nonce="[^"]*"/g, '').replace(/לפני [^<]*/, '')
  expect(plain(known.body)).toBe(plain(other.body))
  expect(mails).toHaveLength(2)
})

test('a bad address comes back in the form, and is neither checked nor counted', async () => {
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

test('the sixth sign-up from one IP within an hour is turned away', async () => {
  await start({ CLIENT_IP_HEADER: 'X-Visitor' })
  for (let i = 0; i < 5; i++) expect((await join(`p${i}@example.com`, { 'x-visitor': '192.0.2.1' })).status).toBe(200)
  const sixth = await join('p6@example.com', { 'x-visitor': '192.0.2.1' })
  expect([sixth.status, sixth.body.includes(COPY.cards.tryAgain.heading)]).toEqual([429, true])
  expect(mails).toHaveLength(5)
  expect((await join('p7@example.com', { 'x-visitor': '192.0.2.2' })).status).toBe(200)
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

test.each([
  ['2001:db8:1:2:3:4:5:6', '2001:db8:1:2'], ['2001:DB8:1:2::9', '2001:db8:1:2'], ['2001:db8::1', '2001:db8:0:0'], ['::1', '0:0:0:0'],
  ['fe80::1%eth0', 'fe80:0:0:0'], ['::ffff:192.0.2.1', '192.0.2.1'], ['192.0.2.1', '192.0.2.1'], ['64:ff9b::192.0.2.1', '64:ff9b:0:0'],
])('IPv6 addresses count by their first 64 bits: %s', (ip, network) => { expect(networkOf(ip)).toBe(network) })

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
