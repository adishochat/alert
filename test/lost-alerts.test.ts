// What the owner hears when alerts don't go out: the whole service in simulated time, with every outside service faked.
import { mkdtempSync, rmSync } from 'node:fs'
import { request } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { HOUR, MINUTE, systemClock } from '../src/clock.ts'
import { readJudgeConfig, type Engine } from '../src/judge.ts'
import { buildService } from '../src/main.ts'
import type { FetchText } from '../src/reader.ts'
import { ResendError, type BroadcastStatus, type Resend } from '../src/resend.ts'
import { readSettings } from '../src/settings.ts'
import type { Source } from '../src/sources.ts'

const TEN = Date.parse('2026-12-22T08:00:00Z')               // 10:00 in Israel
const LOST = 'Alert: an email could not be sent', CHECK = 'Alert: Resend failed its check'
const NOT_OUT = 'an alert has not gone out', NOT_TOLD = 'a notice to the owner has not gone out'
const REFUSED = 'the mail service refused the last check'
const CONFIG = readJudgeConfig(fileURLToPath(new URL('../config/judge.json', import.meta.url)))
const SOURCES: Source[] = [{ id: 'a', name: 'channel a', kind: 'telegram', url: 'https://t.me/s/a', intervalSeconds: 60 }]

type Service = ReturnType<typeof buildService>

let dir: string
let service: Service
let attacks: { at: number; area: string }[]
let resend: FakeResend
let pings: number[]
let postsAt: (now: number) => number                         // the time on the page, by the server's clock
let stopped: Service[]

// Each kind of request is answered, or refused with this status, or gets no clear answer (0).
class FakeResend {
  broadcasts: number | 'ok' = 'ok'
  emails: number | 'ok' = 'ok'
  checks: number | 'ok' = 'ok'
  sent: string[] = []
  notices: { at: number; subject: string; text: string }[] = []
  checkedAt: number[] = []
  afterSend: () => void = () => {}
  private drafts: string[] = []

  private answer(status: number | 'ok', what: string): void {
    if (status !== 'ok') throw new ResendError(status || null, `could not ${what}: ${status ? `HTTP ${status}` : 'no clear answer'}`)
  }
  asResend(): Resend {
    return {
      createBroadcast: async ({ subject }) => {
        this.answer(this.broadcasts, 'create the broadcast')
        return `b${this.drafts.push(subject)}`
      },
      sendBroadcast: async id => {
        this.answer(this.broadcasts, 'send the broadcast')
        this.sent.push(id)
        this.afterSend()
      },
      broadcastStatus: async (id): Promise<BroadcastStatus> => {
        this.answer(this.broadcasts, 'read the status of the broadcast')
        return this.sent.includes(id) ? 'sent' : 'draft'
      },
      sendEmail: async ({ subject, text }) => {
        this.answer(this.emails, 'send the email')
        this.notices.push({ at: Date.now(), subject, text })
      },
      domainStatus: async () => {
        this.checkedAt.push(Date.now())
        this.answer(this.checks, 'read the status of the domain')
        return 'verified'
      },
      contact: async () => ({ id: 'c', unsubscribed: false }),
      segmentSize: async () => 1,
    }
  }
  refuseAll(status: number | 'ok'): void {
    this.broadcasts = this.emails = this.checks = status
  }
  get told(): string[] { return this.notices.map(notice => notice.subject) }
}

// Every half hour somebody posts something, and an attack is a post of its own.
const fetchText: FetchText = async () => {
  const now = postsAt(Date.now())
  const last = now - now % (30 * MINUTE)
  const posts = [last - 30 * MINUTE, last].map(at => ({ id: at / 1000, at, text: 'סתם הודעה' }))
  for (const { at, area } of attacks)
    if (at > last - HOUR) posts.push({ id: Math.floor(at / 1000) + 1, at, text: `דיווח על חמושים ${area}` })
  return posts.map(({ id, at, text }) => `<div data-post="a/${id}"><div class="tgme_widget_message_text js-message_text">`
    + `${text}</div><time datetime="${new Date(at).toISOString()}" class="time">x</time></div>`).join('')
}

const claude: Engine = {
  name: 'claude',
  async ask(input) {
    const hits = JSON.parse(input).posts.filter((post: any) => post.text.includes('חמושים')).map((post: any) => ({
      id: post.id, kind: 'new', event: null, area: post.text.split(' ').at(-1), when: 'now', sure: 80, title: post.text, official: false,
    }))
    return { raw: { hits }, tokensIn: 10, tokensOut: 5 }
  },
}

async function start(): Promise<void> {
  service = buildService({
    settings: {
      ...readSettings({
        MAIL_MODE: 'resend', MAIL_FROM: 'Alert <alert@example.com>', OWNER_EMAIL: 'owner@example.com',
        RESEND_API_KEY: 'made-up-key', RESEND_DOMAIN_ID: 'made-up-domain', RESEND_SEGMENT_ID: 'made-up-segment',
        ALERT_DB: join(dir, 'alert.db'), MONITOR_URL: 'https://monitor.example.com/made-up', CLAUDE_BIN: '/nonexistent/claude',
      }),
      port: 0,
    },
    judge: CONFIG, sources: SOURCES, clock: systemClock, fetchText, engines: [claude], resend: resend.asResend(),
    ping: async () => { pings.push(Date.now()) }, log: () => {},
  })
  await service.start()
}

const wait = (ms: number) => vi.advanceTimersByTimeAsync(ms)
const until = (at: number) => wait(at - Date.now())

async function stop(): Promise<void> {
  if (stopped.includes(service)) return
  stopped.push(service)
  const stopping = service.stop()
  await wait(5000)
  await stopping
}

async function restart(): Promise<void> {
  await stop()
  await start()
  await wait(1000)
}

function health(): Promise<{ status: number; reasons: string[] }> {
  const { port } = service.server.address() as AddressInfo
  return new Promise((resolve, reject) => {
    request({ host: '127.0.0.1', port, path: '/health', agent: false }, res => {
      let text = ''
      res.setEncoding('utf8').on('data', chunk => { text += chunk })
      res.on('end', () => resolve({ status: res.statusCode!, reasons: JSON.parse(text).reasons }))
    }).on('error', reject).end()
  })
}

const attack = (area = 'north') => { attacks.push({ at: Date.now(), area }) }
const pingsSince = (at: number) => pings.filter(ping => ping > at).length

beforeEach(async () => {
  vi.useFakeTimers()
  vi.setSystemTime(TEN)
  dir = mkdtempSync(join(tmpdir(), 'alert-'))
  attacks = []
  pings = []
  postsAt = now => now
  stopped = []
  resend = new FakeResend()
  await start()
})

afterEach(async () => {
  await stop()
  vi.useRealTimers()
  rmSync(dir, { recursive: true, force: true })
})

describe.each([['', async () => {}], [', with a restart in the middle', restart]])('Resend refuses%s', (_, inTheMiddle) => {
  test('everything: the pings stop within minutes, and /health says why', async () => {
    await until(TEN + HOUR)
    resend.refuseAll(401)
    await until(TEN + 5 * HOUR)
    expect(pingsSince(TEN + HOUR)).toBeGreaterThan(230)      // nobody could know yet
    attack()
    await wait(2 * MINUTE)
    await inTheMiddle()
    const from = Date.now()
    await wait(MINUTE)
    expect(await health()).toEqual({ status: 503, reasons: [REFUSED, NOT_OUT] })
    await wait(10 * MINUTE)
    expect(await health()).toEqual({ status: 503, reasons: [REFUSED, NOT_OUT, NOT_TOLD] })
    await wait(3 * HOUR)
    expect((await health()).status).toBe(503)
    expect(pingsSince(from)).toBe(0)
    expect(resend.notices).toEqual([])
  })

  test('broadcasts only: three attacks give three notices', async () => {
    resend.broadcasts = 403
    for (const area of ['north', 'west_bank', 'gaza_border']) {
      attack(area)
      await wait(5 * MINUTE)
      expect(await health()).toEqual({ status: 503, reasons: [NOT_OUT] })
      await inTheMiddle()
      expect(await health()).toEqual({ status: 503, reasons: [NOT_OUT] })
      await wait(5 * MINUTE)
      expect(await health()).toEqual({ status: 503, reasons: [NOT_OUT] })
    }
    await wait(HOUR)
    expect(resend.told).toEqual([LOST, LOST, LOST])
    ;['north', 'west_bank', 'gaza_border'].forEach((area, i) => {
      expect(resend.notices[i]!.text).toContain(`חמושים ${area}`)
      expect(resend.notices[i]!.text).toContain(`email ${i + 1},`)
      expect(resend.notices[i]!.text).toContain('HTTP 403')
      expect(resend.notices[i]!.text).toContain('until 30 minutes after it was made')
    })
    // They were given up by now, and the owner knows.
    expect(await health()).toEqual({ status: 200, reasons: [] })
  })

  test('everything for an hour: then each notice goes out, and all is good again', async () => {
    resend.refuseAll(401)
    attack('north')
    await wait(10 * MINUTE)
    attack('west_bank')
    await wait(10 * MINUTE)
    await inTheMiddle()
    await until(TEN + 45 * MINUTE)
    await inTheMiddle()
    await until(TEN + HOUR)
    expect(resend.notices).toEqual([])
    expect((await health()).reasons).toEqual([REFUSED, NOT_OUT, NOT_TOLD])
    resend.refuseAll('ok')
    await wait(3 * MINUTE)
    expect(resend.told.filter(subject => subject === LOST)).toHaveLength(2)
    expect(await health()).toEqual({ status: 200, reasons: [] })
    const from = Date.now(), { length } = resend.notices
    await wait(5 * HOUR)
    expect(resend.notices).toHaveLength(length)
    expect(pingsSince(from)).toBeGreaterThan(295)
  })

  test('a broadcast that had already gone out: no notice', async () => {
    resend.afterSend = () => { throw new ResendError(409, 'could not send the broadcast: HTTP 409') }
    attack()
    while (!resend.sent.length) await wait(1000)
    await inTheMiddle()
    await wait(HOUR)
    expect(resend.sent).toEqual(['b1'])
    expect(resend.notices).toEqual([])
    expect(service.store.unsentEmails()).toEqual([])
    expect((await health()).status).toBe(200)
  })

  test('with a 500 for two minutes: no notice, and never unhealthy', async () => {
    await wait(HOUR)
    resend.refuseAll(500)
    attack()
    await wait(MINUTE)
    await inTheMiddle()
    await wait(MINUTE)
    resend.refuseAll('ok')
    await wait(3 * MINUTE)
    expect(resend.sent).toEqual(['b1'])
    await wait(55 * MINUTE)
    expect(resend.notices).toEqual([])
    expect(pings.length).toBeGreaterThanOrEqual(119)         // one a minute, and at a start none is read yet
    expect((await health()).status).toBe(200)
  })
})

// From before the second refusal to after the end.
test.each([0.5, 1.5, 2.5, 10, 60, 29 * 60 + 59, 30 * 60 + 1, 31 * 60])(
  'a restart %s seconds after the attack: still one notice', async seconds => {
    resend.broadcasts = 403
    attack()
    while (!service.store.unsentEmails().length) await wait(100)
    await wait(seconds * 1000)
    await restart()
    await wait(5 * MINUTE)
    if (seconds < 29 * 60) expect(await health()).toEqual({ status: 503, reasons: [NOT_OUT] })
    await wait(30 * MINUTE)
    expect(resend.told).toEqual([LOST])
    expect(await health()).toEqual({ status: 200, reasons: [] })
  })

test('no clear answer for an hour: unhealthy after 5 minutes, and one notice', async () => {
  resend.refuseAll(0)
  attack()
  await wait(4.9 * MINUTE)
  expect((await health()).status).toBe(200)
  await wait(MINUTE)
  expect(await health()).toEqual({ status: 503, reasons: [NOT_OUT] })
  await wait(54.1 * MINUTE)
  resend.refuseAll('ok')
  await wait(3 * MINUTE)
  expect(resend.told.filter(subject => subject === LOST)).toHaveLength(1)
  expect(resend.notices.find(({ subject }) => subject === LOST)!.text).toContain('no clear answer')
  expect(await health()).toEqual({ status: 200, reasons: [] })
})

test('a refusal asks for a check in the next minute, once for each email', async () => {
  await wait(5 * HOUR)
  expect(resend.checkedAt).toEqual([TEN])
  resend.broadcasts = 403
  attack()
  await wait(2 * MINUTE)
  expect(resend.checkedAt).toHaveLength(2)
  await wait(20 * MINUTE)
  expect(resend.checkedAt).toHaveLength(2)
  await restart()
  expect(resend.checkedAt).toHaveLength(3)                   // that one is for the start
  await wait(5 * HOUR)
  expect(resend.checkedAt).toHaveLength(3)
})

test('the notice about an alert that went out after all is dropped, and the one before it stays', async () => {
  resend.refuseAll(403)
  attack('north')
  await wait(35 * MINUTE)                                    // given up
  attack('west_bank')
  await wait(5 * MINUTE)
  resend.broadcasts = 'ok'
  await wait(2 * MINUTE)
  expect(resend.sent).toHaveLength(1)
  resend.refuseAll('ok')
  await wait(2 * MINUTE)
  const lost = resend.notices.filter(({ subject }) => subject === LOST)
  expect(lost).toHaveLength(1)
  expect(lost[0]!.text).toContain('חמושים north')
  expect(resend.told.filter(subject => subject !== LOST && subject !== CHECK)).toEqual([])
})

// The page has a new post every half hour, and nobody else notices that something is wrong.
test.each([
  ['the pages stand still', () => TEN],
  ["the server's clock is 35 minutes ahead", (now: number) => now - 35 * MINUTE],
  ["the server's clock is 35 minutes behind", (now: number) => now + 35 * MINUTE],
])('%s: unhealthy after 4 hours, with one notice, until it is over', async (_, time) => {
  await wait(MINUTE)
  postsAt = time
  await wait(3.9 * HOUR)
  expect((await health()).status).toBe(200)
  await wait(0.2 * HOUR)
  expect(await health()).toEqual({ status: 503, reasons: ['no fresh post for 4 hours'] })
  await restart()
  await wait(HOUR)
  expect(await health()).toEqual({ status: 503, reasons: ['no fresh post for 4 hours'] })
  expect(resend.told).toEqual(['Alert: no fresh posts'])
  postsAt = now => now
  await wait(HOUR)
  expect(await health()).toEqual({ status: 200, reasons: [] })
  expect(resend.told).toHaveLength(1)
})
