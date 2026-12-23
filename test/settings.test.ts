import { readFileSync } from 'node:fs'
import { parseEnv } from 'node:util'
import { expect, test } from 'vitest'
import { hhmm } from '../src/clock.ts'
import { makeLog } from '../src/log.ts'
import { readSettings, secretsOf } from '../src/settings.ts'

const resend = {
  MAIL_MODE: 'resend', MAIL_FROM: 'Alert <alert@example.com>', OWNER_EMAIL: 'owner@example.com',
  RESEND_API_KEY: 'k-123', RESEND_DOMAIN_ID: 'domain-1', RESEND_SEGMENT_ID: 'segment-1',
}

const clock = { now: () => Date.parse('2026-12-23T12:05:09Z') }
const time = '2026-12-23T14:05:09+02:00'

function logged(secrets: string[], fields: Record<string, unknown>): string {
  const lines: string[] = []
  makeLog(secrets, clock, l => lines.push(l))('read failed', fields)
  expect(lines).toHaveLength(1)
  return lines[0]!
}

test('an empty environment gives a safe local setup', () => {
  expect(readSettings({})).toMatchObject({ dbPath: 'data/alert.db', host: '127.0.0.1', port: 4400, mailMode: 'log', claudeBin: 'claude', geminiMcpUrl: '' })
})

test('every setting is read from its own name', () => {
  const env = { ...resend, ALERT_DB: 'x.db', HOST: '0.0.0.0', PORT: '8080', MONITOR_URL: 'https://monitor.example/ping', CLAUDE_BIN: '/opt/claude', GEMINI_MCP_URL: 'https://gemini.example/mcp',
    PUBLIC_URL: 'https://alert.example', REDIRECT_HOSTS: 'b.example', CLIENT_IP_HEADER: 'X-IP', RESEND_PUBLIC_SEGMENT_ID: 'segment-2',
    TURNSTILE_SITE_KEY: 'site', TURNSTILE_SECRET: 't-123', SIGNUP_OPEN: '0', ACCESSIBILITY_EMAIL: 'access@example.com' }
  expect(readSettings(env)).toEqual({
    dbPath: 'x.db', host: '0.0.0.0', port: 8080, mailMode: 'resend', mailFrom: 'Alert <alert@example.com>', ownerEmail: 'owner@example.com',
    resendApiKey: 'k-123', resendDomainId: 'domain-1', resendSegmentId: 'segment-1', monitorUrl: 'https://monitor.example/ping',
    claudeBin: '/opt/claude', geminiMcpUrl: 'https://gemini.example/mcp', publicUrl: 'https://alert.example', redirectHosts: ['b.example'],
    clientIpHeader: 'x-ip', publicSegmentId: 'segment-2', turnstileSiteKey: 'site', turnstileSecret: 't-123', signupOpen: false, signupHeld: false,
    accessibilityEmail: 'access@example.com',
  })
})

test('an empty value turns an engine off and is otherwise like unset', () => {
  expect(readSettings({ ALERT_DB: '', HOST: '', PORT: '', MAIL_MODE: '', CLAUDE_BIN: '', GEMINI_MCP_URL: '' }))
    .toMatchObject({ dbPath: 'data/alert.db', host: '127.0.0.1', port: 4400, mailMode: 'log', claudeBin: '', geminiMcpUrl: '' })
})

test('resend mode names every missing setting and no value', () => {
  expect(() => readSettings({ MAIL_MODE: 'resend', RESEND_API_KEY: 'k-123' }))
    .toThrow(/^Missing settings: MAIL_FROM, OWNER_EMAIL, RESEND_DOMAIN_ID, RESEND_SEGMENT_ID$/)
  expect(() => readSettings({ ...resend, RESEND_API_KEY: '' })).toThrow(/^Missing settings: RESEND_API_KEY$/)
})

test.each(['0', '65536', '80.5', '1e3', ' 80', 'http'])('the port %j is refused without showing it', port => {
  expect(() => readSettings({ PORT: port })).toThrow(/^PORT must be a whole number from 1 to 65535$/)
})

test('an accessibility address that is none is refused without showing it', () => {
  expect(() => readSettings({ ACCESSIBILITY_EMAIL: 'Name <a@example.com>' })).toThrow(/^ACCESSIBILITY_EMAIL must be an email address$/)
})

test('an unknown mail mode is refused without showing it', () => {
  expect(() => readSettings({ MAIL_MODE: 'send' })).toThrow(/^MAIL_MODE must be log or resend$/)
})

test('the example file reads like an empty environment', () => {
  const example = parseEnv(readFileSync(new URL('../.env.example', import.meta.url), 'utf8')) as Record<string, string>
  expect(readSettings(example)).toEqual(readSettings({}))
  // No sender that Resend would refuse.
  expect(() => readSettings({ ...resend, ...example, MAIL_MODE: 'resend' })).toThrow(/MAIL_FROM/)
  expect(Object.keys(example).sort()).toEqual(['ACCESSIBILITY_EMAIL', 'ALERT_DB', 'CLAUDE_BIN', 'CLIENT_IP_HEADER', 'GEMINI_MCP_URL', 'HOST', 'MAIL_FROM', 'MAIL_MODE', 'MONITOR_URL',
    'OWNER_EMAIL', 'PORT', 'PUBLIC_URL', 'REDIRECT_HOSTS', 'RESEND_API_KEY', 'RESEND_DOMAIN_ID', 'RESEND_PUBLIC_SEGMENT_ID', 'RESEND_SEGMENT_ID',
    'SIGNUP_OPEN', 'TURNSTILE_SECRET', 'TURNSTILE_SITE_KEY'])
})

test('keys, secret addresses and ids are secrets, the sender is not', () => {
  const settings = readSettings({ ...resend, MONITOR_URL: 'https://monitor.example/ping', GEMINI_MCP_URL: 'https://gemini.example/mcp',
    RESEND_PUBLIC_SEGMENT_ID: 'segment-2', TURNSTILE_SITE_KEY: 'site', TURNSTILE_SECRET: 't-123' })
  expect(secretsOf(settings).sort()).toEqual(['domain-1', 'https://gemini.example/mcp', 'https://monitor.example/ping', 'k-123', 'owner@example.com', 'segment-1', 'segment-2', 't-123'])
  expect(secretsOf(readSettings({}))).toEqual([])
})

test('hhmm is Israel time in winter and summer', () => {
  expect(hhmm(Date.parse('2026-12-04T11:49:00Z'))).toBe('13:49')
  expect(hhmm(Date.parse('2023-10-07T04:14:00Z'))).toBe('07:14')
  expect(hhmm(Date.parse('2026-12-03T22:05:00Z'))).toBe('00:05')
})

test('a log line is JSON with the event and its fields', () => {
  expect(JSON.parse(logged([], { source: 'n12', count: 2 }))).toEqual({ time, event: 'read failed', source: 'n12', count: 2 })
})

test('a log line begins with the time in Israel, by the clock it was given', () => {
  let now = clock.now()
  const lines: string[] = []
  const log = makeLog([], { now: () => now }, l => lines.push(l))
  log('one')
  now += 2_500
  log('two', { count: 2 })
  expect(lines).toEqual([
    '{"time":"2026-12-23T14:05:09+02:00","event":"one"}', '{"time":"2026-12-23T14:05:11+02:00","event":"two","count":2}'])
})

test('the log hides secrets anywhere in a line, also inside an error', () => {
  const line = logged(['s3cret-path'], { error: new Error('GET https://x/s3cret-path') })
  expect(line).toContain('[hidden]')
  expect(line).not.toContain('s3cret-path')
})

test('an error keeps its message, stack, cause and code', () => {
  const error = Object.assign(new Error('fetch failed', { cause: new Error('refused by s3cret') }), { code: 'E_NET' })
  const line = logged(['s3cret'], { tries: [{ error }] })
  const printed = JSON.parse(line).tries[0].error
  expect(printed).toMatchObject({ name: 'Error', message: 'fetch failed', code: 'E_NET', cause: { message: 'refused by [hidden]' } })
  expect(printed.stack).toContain('fetch failed')
  expect(line).not.toContain('s3cret')
})

test('the log hides a secret that JSON escapes, in values and in names', () => {
  const secret = 'pa"ss\\word'
  const line = logged([secret], { note: `got ${secret}`, [secret]: 1 })
  expect(JSON.parse(line)).toEqual({ time, event: 'read failed', note: 'got [hidden]', '[hidden]': 1 })
})

test('a secret inside a longer one does not leave the rest showing, and empty ones are ignored', () => {
  const line = logged(['', 'abc', 'abc-tail'], { note: 'abc-tail and abc' })
  expect(JSON.parse(line)).toEqual({ time, event: 'read failed', note: '[hidden] and [hidden]' })
})

test('a BigInt is printed as its digits', () => {
  expect(JSON.parse(logged([], { big: 12n }))).toEqual({ time, event: 'read failed', big: '12' })
})

test('an error that is its own cause is printed once', () => {
  const error = new Error('loop s3cret')
  error.cause = error
  const printed = JSON.parse(logged(['s3cret'], { error })).error
  expect(printed).toMatchObject({ message: 'loop [hidden]', cause: 'Error: loop [hidden]' })
})

test('fields that cannot be printed still leave a line with the event, redacted', () => {
  const cyclic: Record<string, unknown> = {}
  cyclic.self = cyclic
  const unreadable = { get boom(): never { throw new Error('no') } }
  for (const fields of [{ cyclic }, unreadable, { toJSON: { toJSON() { throw new Error('no') } } }]) {
    const lines: string[] = []
    makeLog(['s3cret'], clock, l => lines.push(l))('lost s3cret', fields)
    expect(lines.map(l => JSON.parse(l))).toEqual([{ time, event: 'lost [hidden]', unprintable: true }])
  }
})

test('an AggregateError keeps the errors inside it, as when fetch fails', () => {
  const inside = [new Error('connect ECONNREFUSED s3cret'), new Error('connect ENETUNREACH')]
  const error = new TypeError('fetch failed', { cause: new AggregateError(inside, 'all failed') })
  const printed = JSON.parse(logged(['s3cret'], { error })).error
  expect(printed.cause.errors.map((e: Error) => e.message)).toEqual(['connect ECONNREFUSED [hidden]', 'connect ENETUNREACH'])
})

test('CLAUDE_BIN with a slash must be absolute, and the error does not show it', () => {
  for (const bin of ['./claude', 'bin/claude', '../claude']) {
    expect(() => readSettings({ CLAUDE_BIN: bin })).toThrow(/^CLAUDE_BIN must be a command name or an absolute path$/)
  }
  expect(readSettings({ CLAUDE_BIN: 'claude-next' }).claudeBin).toBe('claude-next')
  expect(readSettings({ CLAUDE_BIN: '/opt/bin/claude' }).claudeBin).toBe('/opt/bin/claude')
  expect(readSettings({ CLAUDE_BIN: '' }).claudeBin).toBe('')
})

const OPEN = {
  SIGNUP_OPEN: '1', PUBLIC_URL: 'https://alert.example.com/', TURNSTILE_SITE_KEY: 'k', TURNSTILE_SECRET: 's',
  MAIL_MODE: 'resend', MAIL_FROM: 'f', OWNER_EMAIL: 'o', RESEND_API_KEY: 'k', RESEND_DOMAIN_ID: 'd', RESEND_SEGMENT_ID: 'list', RESEND_PUBLIC_SEGMENT_ID: 'list',
}

test('sign-up is closed unless asked for, and needs its settings only when open', () => {
  expect(readSettings({})).toMatchObject({ signupOpen: false, signupHeld: false, publicUrl: '', redirectHosts: [], clientIpHeader: '' })
  expect(() => readSettings({ SIGNUP_OPEN: '1' })).toThrow('Missing settings: PUBLIC_URL, TURNSTILE_SITE_KEY, TURNSTILE_SECRET')
  expect(() => readSettings({ ...OPEN, RESEND_PUBLIC_SEGMENT_ID: '' })).toThrow('Missing settings: RESEND_PUBLIC_SEGMENT_ID')
  expect(() => readSettings({ SIGNUP_OPEN: 'yes' })).toThrow('SIGNUP_OPEN must be 0 or 1')
  expect(readSettings({ ...OPEN, REDIRECT_HOSTS: 'Alerts.example.com, b.example', CLIENT_IP_HEADER: 'X-IP' })).toMatchObject({
    signupOpen: true, publicUrl: 'https://alert.example.com', redirectHosts: ['alerts.example.com', 'b.example'], clientIpHeader: 'x-ip',
  })
})

test('signup stays closed while alerts go to another list', () => {
  expect(readSettings({ ...OPEN, RESEND_SEGMENT_ID: 'trial' })).toMatchObject({ signupOpen: false, signupHeld: true })
})

test.each(['alert.example.com', 'https://alert.example.com/page', 'javascript:alert(1)', 'https://a@alert.example.com'])('PUBLIC_URL can not be %s', url => {
  expect(() => readSettings({ PUBLIC_URL: url })).toThrow('PUBLIC_URL must be')
})
