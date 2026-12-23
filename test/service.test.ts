// The whole service, with every outside service faked.
import { spawn, spawnSync, type ChildProcess } from 'node:child_process'
import { once } from 'node:events'
import { existsSync, mkdtempSync, rmSync, statSync } from 'node:fs'
import { request } from 'node:http'
import { createServer } from 'node:net'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, expect, onTestFinished, test, vi } from 'vitest'
import { MINUTE, systemClock } from '../src/clock.ts'
import type { Engine, JudgeConfig } from '../src/judge.ts'
import { readJudgeConfig } from '../src/judge.ts'
import { buildService, makeEngines } from '../src/main.ts'
import type { FetchText } from '../src/reader.ts'
import { ResendError, type Resend } from '../src/resend.ts'
import { readSettings, type Settings } from '../src/settings.ts'
import type { Source } from '../src/sources.ts'
import type { EngineName } from '../src/store.ts'

const NOW = Date.parse('2026-12-22T12:00:00Z')
const TITLE = '4 חמושים ליד גבול סוריה, כוחות הוקפצו'
const REPORT = 'לפני זמן קצר זוהו 4 חשודים חמושים באזור גבול סוריה-ישראל'
// For wherever an engine might be built from the settings: nothing is there to run, so no test can call a real one.
const NO_CLAUDE = '/nonexistent/claude'
const CONFIG = readJudgeConfig(fileURLToPath(new URL('../config/judge.json', import.meta.url)))

type Service = ReturnType<typeof buildService>

let dir: string
let services: Service[]
let pages: Record<string, string[]>          // the posts on each channel's page
let logged: string[]

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(NOW)
  dir = mkdtempSync(join(tmpdir(), 'alert-'))
  services = []
  pages = {}
  logged = []
})

afterEach(async () => {
  if (vi.isFakeTimers()) {
    const stopping = Promise.all(services.map(s => s.stop()))
    await vi.advanceTimersByTimeAsync(5000)
    await stopping
  }
  vi.useRealTimers()
  rmSync(dir, { recursive: true, force: true })
})

const never = () => new Promise<never>(() => {})
const sources = (...ids: string[]): Source[] =>
  ids.map(id => ({ id, name: `channel ${id}`, kind: 'telegram', url: `https://t.me/s/${id}`, intervalSeconds: 15 }))

const fetchPages: FetchText = async url => {
  const id = url.split('/s/')[1]!.split('?')[0]!
  const time = new Date(NOW - 60_000).toISOString()
  return (pages[id] ?? []).map((text, i) => `<div data-post="${id}/${i + 1}"><div class="tgme_widget_message_text js-message_text">`
    + `${text}</div><time datetime="${time}" class="time">x</time></div>`).join('')
}

// Says "new" about the first report it sees, and "same" about the ones after it.
function engine(name: EngineName = 'claude'): Engine & { inputs: any[] } {
  const inputs: any[] = []
  return {
    name, inputs,
    async ask(input) {
      const asked = JSON.parse(input)
      inputs.push(asked)
      const open = asked.open_events[0]?.event ?? null
      const hits = asked.posts.filter((post: any) => post.text.includes('חמושים')).map((post: any, i: number) => ({
        id: post.id, kind: open || i ? 'same' : 'new', event: open ?? (i ? `p${asked.posts[0].id}` : null),
        area: 'north', when: 'now', sure: 80, title: TITLE, official: false,
      }))
      return { raw: { hits }, tokensIn: 10, tokensOut: 5 }
    },
  }
}

function fakeResend(change: Partial<Resend> = {}) {
  const broadcasts: { subject: string; html: string }[] = [], sends: string[] = [], notices: string[] = []
  const resend: Resend = {
    createBroadcast: async b => `b${broadcasts.push(b)}`,
    sendBroadcast: async id => { sends.push(id) },
    broadcastStatus: async id => sends.includes(id) ? 'sent' : 'draft',
    sendEmail: async e => { notices.push(e.subject) },
    domainStatus: async () => 'verified',
    contact: async () => ({ id: 'c', unsubscribed: false }),
    segmentSize: async () => 1,
    ...change,
  }
  return { resend, broadcasts, sends, notices }
}

const settings = (change: Partial<Settings> = {}): Settings => ({
  ...readSettings({
    MAIL_MODE: 'resend', MAIL_FROM: 'Alert <alert@example.com>', OWNER_EMAIL: 'owner@example.com',
    RESEND_API_KEY: 'made-up-key', RESEND_DOMAIN_ID: 'made-up-domain', RESEND_SEGMENT_ID: 'made-up-segment',
    ALERT_DB: join(dir, 'alert.db'),
  }),
  port: 0, claudeBin: NO_CLAUDE, ...change,
})

interface Parts {
  sources?: Source[]; engines?: Engine[]; resend?: Resend | null; fetchText?: FetchText; judge?: JudgeConfig
  settings?: Partial<Settings>; ping?: (url: string) => Promise<void>
}

async function start(parts: Parts = {}): Promise<Service> {
  const service = buildService({
    settings: settings(parts.settings), judge: parts.judge ?? CONFIG, sources: parts.sources ?? sources('a'),
    clock: systemClock, fetchText: parts.fetchText ?? fetchPages, engines: parts.engines ?? [engine()],
    resend: parts.resend === undefined ? fakeResend().resend : parts.resend,
    ping: parts.ping ?? (async () => {}), log: (event, fields) => { logged.push(JSON.stringify({ event, ...fields })) },
  })
  services.push(service)
  await service.start()
  return service
}

const wait = (ms: number) => vi.advanceTimersByTimeAsync(ms)

async function stop(service: Service) {
  const stopping = service.stop()
  await wait(5000)
  await stopping
}

function get(service: Service, path: string) {
  const { port } = service.server.address() as AddressInfo
  return new Promise<{ status: number; body: any; headers: Record<string, unknown> }>((resolve, reject) => {
    request({ host: '127.0.0.1', port, path, agent: false }, res => {
      let text = ''
      res.setEncoding('utf8').on('data', chunk => { text += chunk })
      res.on('end', () => resolve({ status: res.statusCode!, body: JSON.parse(text), headers: res.headers }))
    }).on('error', reject).end()
  })
}

test('a post on a page becomes one broadcast', async () => {
  pages.a = [REPORT]
  const mail = fakeResend()
  await start({ resend: mail.resend })
  await wait(5 * MINUTE)
  expect(mail.broadcasts.map(b => b.subject)).toEqual([`🔴 דיווח: ${TITLE}`])
  expect(mail.sends).toEqual(['b1'])
})

test('in log mode the email is printed, and nothing is asked of Resend', async () => {
  pages.a = [REPORT]
  const service = await start({ resend: null, settings: { mailMode: 'log' } })
  await wait(MINUTE)
  expect(logged.filter(line => line.includes('email printed'))).toHaveLength(1)
  expect(service.store.unsentEmails()).toEqual([])
})

test('what the service prints has the time of its own clock', async () => {
  const printed = vi.spyOn(console, 'log').mockImplementation(() => {})
  onTestFinished(() => { printed.mockRestore() })
  pages.a = [REPORT]
  const later = 90 * MINUTE
  const service = buildService({
    settings: settings({ mailMode: 'log' }), judge: CONFIG, sources: sources('a'), engines: [engine()], resend: null,
    clock: { now: () => Date.now() + later }, fetchText: async url => (await fetchPages(url)).replaceAll(
      new Date(NOW - MINUTE).toISOString(), new Date(NOW + later - MINUTE).toISOString()),
  })
  services.push(service)
  await service.start()
  await wait(MINUTE)
  expect(printed.mock.calls).toEqual([
    [expect.stringMatching(/^\{"time":"2026-12-22T15:30:\d\d\+02:00","event":"email printed, not sent",/)]])
})

test('three sources with the same event make one broadcast', async () => {
  pages = { a: [REPORT], b: [`${REPORT}, כוחות בדרך`], c: [`דיווח: ${REPORT}`] }
  const mail = fakeResend(), claude = engine(), gemini = engine('gemini')
  const service = await start({ sources: sources('a', 'b', 'c'), engines: [claude, gemini], resend: mail.resend })
  await wait(5 * MINUTE)
  expect(service.store.queued('claude')).toEqual([])
  expect(service.store.queued('gemini')).toEqual([])
  expect(claude.inputs.flatMap(i => i.posts).filter(p => p.source !== 'test')).toHaveLength(3)
  expect(mail.broadcasts).toHaveLength(1)
})

// Such as its Telegram channel and its site.
test.each([['two sources of one channel are', 'one', 0, 1], ['two channels are not', 'two', 1, 2]])(
  '%s one voice, for a weak report and for an all-clear', async (_, name, weak, cleared) => {
    const pair = sources('a', 'b')
    pair[1]!.name = name === 'one' ? pair[0]!.name : name
    const claude: Engine = {
      name: 'claude',
      async ask(input) {
        const { posts, open_events: [open] } = JSON.parse(input)
        const hits = posts.map(({ id, text }: { id: number; text: string }) => ({
          id, area: 'north', when: 'now', title: TITLE, official: false, event: open?.event ?? null,
          ...(text.includes('הוסר') ? { kind: 'cleared', sure: 90 } : { kind: open ? 'same' : 'new', sure: text.includes('ודאי') ? 90 : 40 }),
        }))
        return { raw: { hits }, tokensIn: 10, tokensOut: 5 }
      },
    }
    const mail = fakeResend()
    await start({ sources: pair, engines: [claude], resend: mail.resend })
    const say = async (text: string, ...ids: string[]) => {
      for (const id of ids) pages[id] = [...pages[id] ?? [], `${text} ${id}`]
      await wait(3 * MINUTE)
    }
    await say('חשש לירי', 'a', 'b')
    expect(mail.broadcasts).toHaveLength(weak)
    await say('ירי ודאי', 'a')
    expect(mail.broadcasts).toHaveLength(1)
    await say('הוסר החשש לירי', 'a', 'b')
    expect(mail.broadcasts).toHaveLength(cleared)
  })

test('a restart with a waiting post judges it', async () => {
  pages.a = [REPORT]
  let aborted = false
  const stuck: Engine = {
    name: 'claude',
    ask: (_input, signal) => new Promise((_, reject) => signal.addEventListener('abort', () => { aborted = true; reject(new Error('off')) })),
  }
  const mail = fakeResend()
  const first = await start({ engines: [stuck], resend: mail.resend })
  await wait(100)
  expect(first.store.queued('claude')).toHaveLength(1)
  await stop(first)
  expect(aborted).toBe(true)
  expect(mail.broadcasts).toEqual([])
  pages = {}                                       // nothing to read again: the post comes from the database
  await start({ resend: mail.resend })
  await wait(5 * MINUTE)
  expect(mail.broadcasts).toHaveLength(1)
})

test('a restart with an unsent email sends it', async () => {
  pages.a = [REPORT]
  const down = fakeResend({
    createBroadcast: async () => { throw new ResendError(null, 'could not create the broadcast: no clear answer') },
  })
  const first = await start({ resend: down.resend })
  await wait(5000)
  expect(first.store.unsentEmails()).toHaveLength(1)
  await stop(first)
  const mail = fakeResend()
  await start({ resend: mail.resend })
  await wait(MINUTE)
  expect(mail.broadcasts).toHaveLength(1)
  expect(mail.sends).toEqual(['b1'])
})

test('a stop while Resend is answering a send does not send twice', async () => {
  pages.a = [REPORT]
  const sends: string[] = []
  // It carries the send out, and the answer never comes.
  const mail = fakeResend({
    sendBroadcast: id => { sends.push(id); return never() },
    broadcastStatus: async id => sends.includes(id) ? 'sent' : 'draft',
  })
  const first = await start({ resend: mail.resend })
  await wait(5000)
  await stop(first)
  const second = await start({ resend: mail.resend })
  await wait(5 * MINUTE)
  expect(sends).toEqual(['b1'])
  expect(mail.broadcasts).toHaveLength(1)
  expect(second.store.unsentEmails()).toEqual([])
})

test('ready is 200 when every outside service fails', async () => {
  const fail = async () => { throw new Error('down') }
  const mail = fakeResend({
    createBroadcast: fail, sendBroadcast: fail, broadcastStatus: fail, sendEmail: fail, domainStatus: fail, contact: fail,
  })
  const service = await start({ fetchText: fail, engines: [{ name: 'claude', ask: fail }], resend: mail.resend })
  await wait(15 * MINUTE)
  expect(await get(service, '/ready')).toMatchObject({ status: 200, body: { ready: true } })
  const health = await get(service, '/health')
  expect(health).toMatchObject({ status: 503, body: { healthy: false, mailMode: 'resend' } })
  expect(health.headers['cache-control']).toBe('no-store')
})

test('health is 200 once a source was read and an engine has answered', async () => {
  const pinged: string[] = []
  pages.a = ['סתם הודעה']
  const service = await start({
    settings: { monitorUrl: 'https://monitor.example.com/made-up' }, ping: async url => { pinged.push(url) },
  })
  await wait(2 * MINUTE)
  expect(await get(service, '/health')).toMatchObject({ status: 200, body: { healthy: true, reasons: [] } })
  expect(pinged.length).toBeGreaterThan(0)
})

test('stop ends within 5 seconds and leaves no timers', async () => {
  pages.a = [REPORT]
  const fetchText: FetchText = url => url.includes('/b') ? never() : fetchPages(url)
  const mail = fakeResend({ createBroadcast: never })
  const service = await start({
    sources: sources('a', 'b'), fetchText, resend: mail.resend, ping: never,
    engines: [engine(), { name: 'gemini', ask: never }], settings: { monitorUrl: 'https://monitor.example.com/made-up' },
  })
  await wait(5000)
  expect(service.store.unsentEmails()).toHaveLength(1)
  let ended = false
  const stopping = service.stop().then(() => { ended = true })
  expect(service.stop()).toBeInstanceOf(Promise)
  await wait(4900)
  expect(ended).toBe(true)
  await stopping
  expect(vi.getTimerCount()).toBe(0)
  expect(service.server.listening).toBe(false)
  expect(() => service.store.unsentEmails()).toThrow()
})

test('after a stop nothing is read, asked or sent', async () => {
  let reads = 0
  const claude = engine(), mail = fakeResend()
  const service = await start({ fetchText: async url => (reads++, fetchPages(url)), engines: [claude], resend: mail.resend })
  await wait(5000)
  await stop(service)
  const before = [reads, claude.inputs.length, mail.notices.length]
  pages.a = [REPORT]
  await wait(60 * MINUTE)
  expect([reads, claude.inputs.length, mail.notices.length]).toEqual(before)
})

test('an alert that could not be sent is told to the owner', async () => {
  pages.a = [REPORT]
  const refuse = async () => { throw new ResendError(422, 'could not create the broadcast: HTTP 422') }
  const mail = fakeResend({ createBroadcast: refuse })
  await start({ resend: mail.resend })
  await wait(32 * MINUTE)
  expect(mail.notices).toContain('Alert: an email could not be sent')
})

test('an engine at its cap is told to the owner', async () => {
  pages.a = [REPORT]
  const mail = fakeResend()
  const judge = { ...CONFIG, claude: { ...CONFIG.claude, dailyCalls: 1 } }
  await start({ judge, resend: mail.resend })
  await wait(2 * MINUTE)
  pages.a.push(`${REPORT} שוב`)
  await wait(2 * MINUTE)
  expect(mail.notices).toContain('Alert: Claude reached its daily cap')
})

test('the held back alert of a full cap is told to the owner', async () => {
  const mail = fakeResend()
  const service = buildService({
    settings: settings(), judge: CONFIG, sources: sources('a'), clock: systemClock, fetchText: fetchPages, engines: [engine()],
    resend: mail.resend, log: () => {},
  })
  services.push(service)
  for (let i = 0; i < 5; i++) {
    const id = service.store.insertEmail({ eventId: 100 + i, kind: 'first', subject: 's', html: 'h', text: 't', createdAt: NOW })
    service.store.updateEmail(id, { state: 'sent', sentAt: NOW })
  }
  pages.a = [REPORT]
  await service.start()
  await wait(MINUTE)
  expect(mail.broadcasts).toEqual([])
  expect(mail.notices).toContain('Alert: the email cap was reached')
})

test('old rows are pruned at the start and once a day', async () => {
  const service = await start({ sources: [], engines: [] })
  const old = () => service.store.logCall({
    engine: 'gemini', at: Date.now() - 91 * 24 * 60 * MINUTE, ms: 0, error: null, posts: 0, tokensIn: 0, tokensOut: 0, test: false,
  })
  old()
  await wait(24 * 60 * MINUTE)
  expect(service.store.callsSince('gemini', 0)).toEqual([])
  old()
  await stop(service)
  const second = await start({ sources: [], engines: [] })
  expect(second.store.callsSince('gemini', 0)).toEqual([])
}, 120_000)

test('nothing secret and no address is logged', async () => {
  pages.a = [REPORT]
  await start()
  await wait(10 * MINUTE)
  expect(logged.join('\n')).not.toMatch(/made-up|@example\.com/)
})

test('an engine without access is not built', () => {
  const data = join(dir, 'data')
  const at = (change: Partial<Settings>) => makeEngines(settings({ dbPath: join(data, 'alert.db'), ...change }), CONFIG)
  expect(at({ claudeBin: '', geminiMcpUrl: '' })).toEqual([])
  expect(at({ claudeBin: NO_CLAUDE, geminiMcpUrl: 'https://mcp.example.com/x' }).map(e => e.name)).toEqual(['claude', 'gemini'])
  expect(existsSync(join(data, 'empty'))).toBe(true)
  expect(statSync(data).mode & 0o777).toBe(0o700)
  expect(statSync(join(data, 'empty')).mode & 0o777).toBe(0o700)
})

test('a bad setting ends the program with one line and no stack', () => {
  const main = fileURLToPath(new URL('../src/main.ts', import.meta.url))
  const run = spawnSync(process.execPath, ['--import', preload(), main], {
    encoding: 'utf8', timeout: 30_000,
    env: { PATH: process.env.PATH, MAIL_MODE: 'post', ALERT_DB: join(dir, 'x.db'), CLAUDE_BIN: NO_CLAUDE },
  })
  expect(run.status).toBe(1)
  expect(run.stdout).toMatch(/^\{"time":"\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\+0[23]:00","event":"not started","reason":"MAIL_MODE must be log or resend"\}\n$/)
  expect(existsSync(join(dir, 'x.db'))).toBe(false)
})

// The program itself, in a process of its own. Its fetch never answers, so nothing leaves the machine.
const MAIN = fileURLToPath(new URL('../src/main.ts', import.meta.url))
const preload = (code = '') => `data:text/javascript,${encodeURIComponent(`globalThis.fetch = () => new Promise(() => {}); ${code}`)}`

async function freePort(): Promise<number> {
  const probe = createServer().listen(0, '127.0.0.1')
  await once(probe, 'listening')
  const { port } = probe.address() as AddressInfo
  probe.close()
  return port
}

function run(port: number, code = '', claudeBin = '') {
  const child: ChildProcess = spawn(process.execPath, ['--import', preload(code), MAIN], {
    env: { PATH: process.env.PATH, PORT: String(port), ALERT_DB: join(dir, 'alert.db'), CLAUDE_BIN: claudeBin },
    stdio: ['ignore', 'pipe', 'ignore'],
  })
  let printed = ''
  const started = new Promise<void>(resolve => child.stdout!.on('data', chunk => {
    printed += chunk
    if (printed.includes('"started"')) resolve()
  }))
  const ended = once(child, 'close').then(([code]) => ({ code, events: printed.trim().split('\n').map(line => JSON.parse(line).event) }))
  return { child, started, ended }
}

test('a signal stops the program, and a second one changes nothing', async () => {
  vi.useRealTimers()
  const program = run(await freePort())
  await program.started
  program.child.kill('SIGTERM')
  program.child.kill('SIGINT')
  expect(await program.ended).toEqual({ code: 0, events: ['started', 'stopping', 'stopped'] })
}, 120_000)

test('an unhandled rejection is logged and ends the program with code 1', async () => {
  vi.useRealTimers()
  const program = run(await freePort(), `process.on('SIGUSR2', () => { Promise.reject(new Error('boom')) })`)
  await program.started
  program.child.kill('SIGUSR2')
  expect(await program.ended).toEqual({ code: 1, events: ['started', 'crashed'] })
}, 120_000)

test('a port that is taken ends the program with one line', async () => {
  vi.useRealTimers()
  const holder = createServer().listen(0, '127.0.0.1')
  await once(holder, 'listening')
  // With an engine on, so that there would be something to leave behind.
  const program = run((holder.address() as AddressInfo).port, '', NO_CLAUDE)
  expect(await program.ended).toEqual({ code: 1, events: ['not started'] })
  holder.close()
}, 120_000)

test('a second copy on the same port and database does nothing, and leaves nothing', async () => {
  pages.a = [REPORT]
  let release = () => {}
  const held = new Promise<void>(resolve => { release = resolve })
  const broadcasts: string[] = []
  const mail = fakeResend({
    createBroadcast: async b => {
      await held
      return `b${broadcasts.push(b.subject)}`
    },
  })
  const first = await start({ resend: mail.resend })
  await wait(5000)
  expect(first.store.unsentEmails()).toHaveLength(1)
  const timers = vi.getTimerCount()

  let asked = 0
  const count = async () => { asked++; throw new Error('not to be called') }
  const second = buildService({
    settings: settings({ port: (first.server.address() as AddressInfo).port }), judge: CONFIG, sources: sources('a'),
    clock: systemClock, fetchText: count, engines: [{ name: 'claude', ask: count }],
    resend: fakeResend({ createBroadcast: count, sendBroadcast: count, broadcastStatus: count, domainStatus: count }).resend,
    log: () => {},
  })
  await expect(second.start()).rejects.toThrow('EADDRINUSE')
  expect(vi.getTimerCount()).toBe(timers)
  expect(() => second.store.unsentEmails()).toThrow()
  await wait(5 * MINUTE)
  expect(asked).toBe(0)

  release()
  await wait(MINUTE)
  expect(broadcasts).toHaveLength(1)
})

// Through npm, as the README starts it. The settings are all given, so that a .env file changes none of them.
test.each([
  ['SIGTERM to npm alone', 'SIGTERM', 1],
  ['Ctrl-C, which reaches npm and the program', 'SIGINT', -1],
] as const)('npm start ends with nothing left: %s', async (_, signal, sign) => {
  vi.useRealTimers()
  const port = await freePort()
  const npm = spawn('npm', ['start'], {
    cwd: fileURLToPath(new URL('..', import.meta.url)), detached: true, stdio: ['ignore', 'pipe', 'ignore'],
    env: {
      PATH: process.env.PATH, HOME: dir, npm_config_update_notifier: 'false', NODE_OPTIONS: `--import=${preload()}`,
      MAIL_MODE: 'log', HOST: '127.0.0.1', PORT: String(port), ALERT_DB: join(dir, 'alert.db'), CLAUDE_BIN: '',
      GEMINI_MCP_URL: '', MONITOR_URL: '',
    },
  })
  // npm leads a process group of its own, which everything it starts belongs to.
  const left = () => {
    try {
      return process.kill(-npm.pid!, 0)
    } catch {
      return false
    }
  }
  let printed = ''
  npm.stdout!.on('data', chunk => { printed += chunk })
  try {
    await vi.waitFor(() => expect(printed).toContain('"started"'), { timeout: 10_000 })
    process.kill(sign * npm.pid!, signal)
    await vi.waitFor(() => expect(left()).toBe(false), { timeout: 20_000, interval: 50 })
    expect(printed.match(/"stopp(ing|ed)"/g)).toEqual(['"stopping"', '"stopped"'])
    const again = createServer().listen(port, '127.0.0.1')
    await once(again, 'listening')
    again.close()
  } finally {
    if (left()) process.kill(-npm.pid!, 'SIGKILL')
  }
}, 120_000)
