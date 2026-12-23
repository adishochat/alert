import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { HOUR, MINUTE, systemClock } from '../src/clock.ts'
import { Health, type NoticeKey } from '../src/health.ts'
import type { Engine, JudgeConfig } from '../src/judge.ts'
import { Mailer } from '../src/mailer.ts'
import { Reader, type SourceStatus } from '../src/reader.ts'
import { ResendError, type Resend } from '../src/resend.ts'
import { readSettings, type Settings } from '../src/settings.ts'
import type { Source } from '../src/sources.ts'
import { Store, type EmailRow, type EngineErrorReason, type EngineName } from '../src/store.ts'
import { Workers, type EngineStatus } from '../src/workers.ts'

const NOW = Date.parse('2026-12-22T12:00:00Z')               // 14:00 in Israel
const DAY = 24 * HOUR
const ENV = {
  MAIL_MODE: 'resend', MAIL_FROM: 'Alert <alert@example.com>', OWNER_EMAIL: 'owner@example.com',
  RESEND_API_KEY: 'made-up-key', RESEND_DOMAIN_ID: 'made-up-domain', RESEND_SEGMENT_ID: 'made-up-segment',
  MONITOR_URL: 'https://monitor.example.com/made-up-check', GEMINI_MCP_URL: 'https://mcp.example.com/made-up-password',
}
const SETTINGS = readSettings(ENV)
const LOG_MODE = readSettings({ ...ENV, MAIL_MODE: 'log' })

interface Mail { from: string; to: string; subject: string; text: string; key: string }

class FakeResend {
  mails: Mail[] = []
  tries: string[] = []
  down = false
  domain: string | Error = 'verified'
  owner: { id: string; unsubscribed: boolean } | null = { id: 'c1', unsubscribed: false }
  segment: number | Error = 1
  checks = 0
  asResend(): Resend {
    const unused = () => Promise.reject(new Error('not used'))
    return {
      createBroadcast: unused, sendBroadcast: unused, broadcastStatus: unused,
      sendEmail: async (e, key) => {
        this.tries.push(key)
        if (this.down) throw new ResendError(null, 'could not send the email: no clear answer')
        this.mails.push({ from: e.from, to: e.to, subject: e.subject, text: e.text, key })
      },
      domainStatus: async () => {
        this.checks++
        if (this.domain instanceof Error) throw this.domain
        return this.domain
      },
      contact: async () => this.owner,
      segmentSize: async () => {
        if (this.segment instanceof Error) throw this.segment
        return this.segment
      },
    }
  }
}

let store: Store
let resend: FakeResend
let sources: SourceStatus[]
let lastFreshAt: number | null
let engines: Record<EngineName, EngineStatus>
let tests: { engine: EngineName; at: number }[]
let fails: Record<EngineName, EngineErrorReason | null>      // how a test call of that engine ends
let pings: string[]
let pingFails: boolean
let logged: [string, Record<string, unknown> | undefined][]
let health: Health

const source = (id: string, kind: 'telegram' | 'rss' = 'telegram'): SourceStatus =>
  ({ id, kind, lastOkAt: NOW, failingSince: null })
const working = (): EngineStatus => ({ on: true, capped: false, lastOkAt: NOW, failingSince: null, reason: null })

// A call as Workers would log it and then show it.
function call(engine: EngineName, error: EngineErrorReason | null = null, test = false): void {
  const at = Date.now()
  store.logCall({ engine, at, ms: 0, error, posts: 1, tokensIn: 0, tokensOut: 0, test })
  const status = engines[engine]
  status.reason = error
  if (error === null) Object.assign(status, { lastOkAt: at, failingSince: null })
  else status.failingSince ??= at
}

const fakeReader = { status: () => sources.map(s => ({ ...s })), get lastFreshAt() { return lastFreshAt } }

function make(settings: Settings = SETTINGS, mail = resend.asResend()): Health {
  return health = new Health({
    reader: fakeReader,
    workers: {
      status: engine => ({ ...engines[engine] }),
      test: async engine => {
        tests.push({ engine, at: Date.now() })
        call(engine, fails[engine], true)
      },
    },
    resend: mail, store, settings, clock: systemClock,
    ping: async url => {
      pings.push(url)
      if (pingFails) throw new Error(`could not reach ${url}`)
    },
    log: (event, fields) => { logged.push([event, fields]) },
  })
}

// Sources that work keep being read, as the reader would, and one of them always has a fresh post.
function read(): void {
  for (const s of sources) if (s.failingSince === null) lastFreshAt = s.lastOkAt = Date.now()
}

// One minute() each minute, the first of them now.
async function run(minutes: number): Promise<void> {
  for (let i = 0; i < minutes; i++) {
    read()
    await health.minute()
    await vi.advanceTimersByTimeAsync(MINUTE)
  }
}

const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms)
const subjects = () => resend.mails.map(m => m.subject)
const testsOf = (engine: EngineName) => tests.filter(t => t.engine === engine).map(t => (t.at - NOW) / MINUTE)
const failSource = (...ids: string[]) => {
  for (const s of sources) if (ids.includes(s.id)) s.failingSince = Date.now()
}
const mend = (...ids: string[]) => {
  for (const s of sources) if (ids.includes(s.id)) Object.assign(s, { failingSince: null, lastOkAt: Date.now() })
}

beforeEach(() => {
  vi.useFakeTimers({ now: NOW })
  store = new Store(':memory:')
  resend = new FakeResend()
  sources = [source('a'), source('b'), source('site', 'rss')]
  lastFreshAt = null
  engines = { claude: working(), gemini: working() }
  tests = []
  fails = { claude: null, gemini: null }
  pings = []
  pingFails = false
  logged = []
  make()
})
afterEach(() => {
  expect(vi.getTimerCount()).toBe(0)
  vi.useRealTimers()
})

describe('answer', () => {
  test('healthy with one engine down', () => {
    expect(health.answer()).toEqual({ healthy: true, reasons: [], lastReadAt: NOW, mailMode: 'resend' })
    engines.claude.failingSince = NOW
    expect(health.answer().healthy).toBe(true)
    engines.gemini.failingSince = NOW
    expect(health.answer()).toMatchObject({ healthy: false, reasons: ['no engine is answering'] })
    engines = { claude: { ...working(), capped: true }, gemini: { ...working(), capped: true } }
    expect(health.answer().healthy).toBe(false)
    engines = { claude: { ...working(), on: false }, gemini: { ...working(), lastOkAt: null } }
    expect(health.answer().healthy).toBe(false)
    engines = { claude: working(), gemini: working() }
    vi.setSystemTime(NOW + 3 * MINUTE)
    expect(health.answer().healthy).toBe(true)
    vi.setSystemTime(NOW + 3 * MINUTE + 1)
    expect(health.answer()).toMatchObject({ healthy: false, reasons: ['no source read for 3 minutes'], lastReadAt: NOW })
  })

  test('a read from before the clock was set back does not count', () => {
    vi.setSystemTime(NOW - HOUR)
    expect(health.answer()).toMatchObject({ healthy: false, lastReadAt: null })
  })

  test('a throwing reader or workers make it unhealthy, not an error', () => {
    const broken = new Health({
      reader: { status: () => { throw new Error('broken') }, lastFreshAt: null },
      workers: { status: () => { throw new Error('broken') }, test: async () => {} },
      resend: null, store, settings: LOG_MODE, clock: systemClock, ping: async () => {},
    })
    expect(broken.answer()).toEqual({
      healthy: false, reasons: ['no source read for 3 minutes', 'no engine is answering'], lastReadAt: null, mailMode: 'log',
    })
  })
})

describe('engine tests', () => {
  test('real calls are the proof', async () => {
    await run(1)
    expect(testsOf('claude')).toEqual([0])                   // none since the start
    expect(testsOf('gemini')).toEqual([0])
    await pass(9 * MINUTE)
    call('claude')                                           // at minute 10
    await run(59)                                            // up to minute 68
    expect(testsOf('claude')).toEqual([0])
    expect(testsOf('gemini')).toEqual([0, 60])
    await run(3)
    expect(testsOf('claude')).toEqual([0, 70])
  })

  test('a real call since the start replaces the first test', async () => {
    call('claude')
    await run(1)
    expect(testsOf('claude')).toEqual([])
    expect(testsOf('gemini')).toEqual([0])
  })

  test('a timer that rings early does not halve the pace', async () => {
    fails.claude = 'busy'
    for (let i = 0; i < 3; i++) {
      await health.minute()
      await pass(MINUTE - 20)
    }
    expect(testsOf('claude')).toHaveLength(3)
  })

  test('after a failure it tries again on its own', async () => {
    fails = { claude: 'busy', gemini: 'busy' }
    await run(41)
    expect(testsOf('claude')).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 19, 29, 39])
    expect(testsOf('gemini')).toEqual([0, 10, 20, 30, 40])
  })

  test('an engine that is off or at its cap gets none', async () => {
    engines = { claude: { ...working(), on: false }, gemini: { ...working(), capped: true } }
    await run(70)
    expect(tests).toEqual([])
  })

  test('a clock set back does not stop the tests', async () => {
    await run(1)
    vi.setSystemTime(NOW - DAY)
    await run(1)
    expect(tests.filter(t => t.engine === 'claude')).toHaveLength(2)
  })

  test('a test that rejects skips nothing else', async () => {
    const broken = new Health({
      reader: fakeReader, store, settings: SETTINGS, clock: systemClock, resend: resend.asResend(),
      workers: { status: engine => engines[engine], test: async () => { throw new Error('broken') } },
      ping: async url => { pings.push(url) },
    })
    await broken.minute()
    expect(resend.checks).toBe(1)
    expect(pings).toHaveLength(1)
  })
})

describe('sources', () => {
  test('one source failing for 1 h', async () => {
    failSource('site')
    await run(60)                                            // the last at minute 59
    expect(resend.mails).toEqual([])
    await run(1)
    expect(subjects()).toEqual(['Alert: source site is failing'])
    await run(120)
    expect(resend.mails).toHaveLength(1)
  })

  test('all Telegram sources failing for 10 minutes', async () => {
    failSource('a', 'b')
    await run(10)
    expect(resend.mails).toEqual([])
    await run(1)
    expect(subjects()).toEqual(["Alert: Telegram isn't answering"])
    await run(120)
    expect(resend.mails).toHaveLength(1)                     // none for each source
  })

  test('a source still failing an hour after Telegram came back gets its own', async () => {
    failSource('a', 'b')
    await run(90)
    mend('b')
    await run(60)
    expect(resend.mails).toHaveLength(1)
    await run(1)
    expect(subjects()).toEqual(["Alert: Telegram isn't answering", 'Alert: source a is failing'])
  })

  test('a notice is not repeated, also not after a restart', async () => {
    failSource('site')
    await run(61)
    make()
    sources = [source('a'), source('b'), { id: 'site', kind: 'rss', lastOkAt: null, failingSince: null }]
    await health.minute()                                    // not read yet: that is no recovery
    await pass(MINUTE)
    failSource('site')
    await run(65)
    expect(resend.mails).toHaveLength(1)
    mend('site')
    await run(24 * 60 + 1)
    failSource('site')
    await run(61)
    expect(resend.mails).toHaveLength(2)
    expect(new Set(resend.mails.map(m => m.key)).size).toBe(2)
  })
})

describe('fresh posts', () => {
  const STALE = 'no fresh post for 4 hours', SUBJECT = 'Alert: no fresh posts'
  // Like run(), but the pages stand still.
  async function still(minutes: number): Promise<void> {
    for (let i = 0; i < minutes; i++) {
      for (const s of sources) if (s.failingSince === null) s.lastOkAt = Date.now()
      await health.minute()
      await pass(MINUTE)
    }
  }
  const post = () => { lastFreshAt = Date.now() }

  test('none for 4 hours: unhealthy, one notice, and good again with the first one', async () => {
    await still(4 * 60)                                      // the last at 3:59
    expect(resend.mails).toEqual([])
    expect(health.answer().healthy).toBe(true)
    await still(1)
    expect(subjects()).toEqual([SUBJECT])
    expect(resend.mails[0]!.text).toMatch(/stand still.*clock.*Yom Kippur/s)
    expect(health.answer()).toMatchObject({ healthy: false, reasons: [STALE] })
    await still(12 * 60)
    expect(resend.mails).toHaveLength(1)
    post()
    await still(1)
    expect(health.answer().healthy).toBe(true)
    await still(4 * 60)
    expect(resend.mails).toHaveLength(2)
  })

  test('one every 3 hours and 59 minutes is enough', async () => {
    for (let i = 0; i < 10; i++) {
      await still(3 * 60 + 59)
      post()
    }
    expect(resend.mails).toEqual([])
  })

  test('the 4 hours begin at the start, and what was wrong before it still is', async () => {
    await still(3 * 60)
    make()
    await still(4 * 60)
    expect(resend.mails).toEqual([])
    await still(1)
    expect(resend.mails).toHaveLength(1)
    make()
    lastFreshAt = null
    expect(health.answer().reasons).toEqual([STALE])
    await still(5 * 60)
    expect(health.answer().reasons).toEqual([STALE])
    expect(resend.mails).toHaveLength(1)
    post()
    await still(1)
    expect(health.answer().healthy).toBe(true)
  })

  test('setting the clock does not bring it early or late', async () => {
    await still(60)
    vi.setSystemTime(Date.now() + 5 * HOUR)
    await still(60)
    vi.setSystemTime(Date.now() - 9 * HOUR)
    await still(100)
    expect(subjects()).not.toContain(SUBJECT)
    await still(25)
    expect(subjects()).toContain(SUBJECT)
  })

  test('not while every Telegram source fails, and that time does not count', async () => {
    await still(2 * 60)
    failSource('a', 'b')
    await still(5 * 60)
    expect(subjects()).toEqual(["Alert: Telegram isn't answering"])
    mend('b')
    await still(2 * 60)
    expect(subjects()).toEqual(["Alert: Telegram isn't answering", 'Alert: source a is failing'])
    await still(2)
    expect(subjects()).toContain(SUBJECT)
  })

  test('not while the database fails', async () => {
    const failing = vi.spyOn(store, 'setValue').mockImplementation(() => { throw new Error('disk full') })
    await still(5 * 60)
    failing.mockRestore()
    await still(3 * 60)
    expect(subjects()).toEqual(['Alert: the database is not working'])
  })
})

describe('alerts that do not go out', () => {
  const NOT_OUT = 'an alert has not gone out', NOT_TOLD = 'a notice to the owner has not gone out'
  const LOST = 'Alert: an email could not be sent'
  const alert = (subject = 'four at the border'): EmailRow => {
    const id = store.insertEmail({ eventId: 1, kind: 'first', subject, html: '', text: '', createdAt: Date.now() })
    return store.emailsSince(0).find(email => email.id === id)!
  }
  const end = ({ id }: EmailRow, state: 'sent' | 'failed') => store.updateEmail(id, { state })

  test('a refused one: unhealthy until it ends, and one notice that says what and where', async () => {
    const email = alert()
    await health.alertRefused(email, 'HTTP 403')
    expect(health.answer()).toMatchObject({ healthy: false, reasons: [NOT_OUT] })
    expect(subjects()).toEqual([LOST])
    for (const words of ['"four at the border"', 'email 1', 'made at 14:00', 'HTTP 403', 'until 30 minutes after it was made', 'the log'])
      expect(resend.mails[0]!.text).toContain(words)
    await run(20)
    make()
    expect(health.answer().reasons).toEqual([NOT_OUT])
    await run(5)
    await health.alertRefused(email, 'HTTP 403')             // the mailer finds it out again after a restart
    await run(5)
    expect(health.answer().reasons).toEqual([NOT_OUT])
    expect(pings).toEqual([])
    await health.alertFailed(email, 'HTTP 403')
    end(email, 'failed')
    await run(1)
    expect(health.answer().healthy).toBe(true)
    expect(resend.mails).toHaveLength(1)
  })

  test('one that goes out after all is good at once, and nobody else is forgotten', async () => {
    resend.down = true
    const [one, two] = [alert('one'), alert('two')]
    await health.alertRefused(one, 'HTTP 403')
    await health.alertRefused(two, 'HTTP 403')
    end(two, 'sent')
    health.alertSent(two)
    expect(health.answer().reasons).toEqual([NOT_OUT])
    resend.down = false
    await run(1)
    expect(resend.mails.map(mail => mail.text)).toEqual([expect.stringContaining('"one"')])
    end(one, 'sent')
    health.alertSent(one)
    expect(health.answer().healthy).toBe(true)
  })

  test('one that was given up without a refusal', async () => {
    const email = alert()
    await health.alertFailed(email, 'no clear answer')
    end(email, 'failed')
    expect(subjects()).toEqual([LOST])
    for (const words of ['given up', '"four at the border" (email 1,', 'no clear answer', 'the log'])
      expect(resend.mails[0]!.text).toContain(words)
    expect(resend.mails[0]!.text).not.toContain('tried again')
    await run(1)
    expect(health.answer().healthy).toBe(true)
  })

  test('while its notice can not go out either, it stays unhealthy, also after a restart', async () => {
    resend.down = true
    const email = alert()
    await health.alertFailed(email, 'no clear answer')
    end(email, 'failed')
    await run(1)
    expect(health.answer().reasons).toEqual([NOT_OUT])
    make()
    expect(health.answer().reasons).toEqual([NOT_OUT])
    await run(4 * 60)
    expect(health.answer().reasons).toContain(NOT_OUT)
    expect(pings).toEqual([])
    resend.down = false
    await run(2)
    expect(subjects()).toContain(LOST)
    expect(health.answer().healthy).toBe(true)
  })

  test('one that waits: unhealthy from 5 minutes after it was made, also after a restart', async () => {
    await run(1)
    const email = alert()
    await pass(1000)
    await run(4)
    expect(health.answer().healthy).toBe(true)
    await run(1)
    expect(health.answer().reasons).toEqual([NOT_OUT])
    make()
    await health.minute()
    expect(health.answer().reasons).toEqual([NOT_OUT])
    end(email, 'sent')
    health.alertSent(email)
    expect(health.answer().healthy).toBe(true)
    expect(resend.mails).toEqual([])
  })

  test('any other notice that can not go out: unhealthy after 5 minutes, also after a restart', async () => {
    resend.down = true
    await health.notice('claude-cap', 'x')
    await run(5)
    expect(health.answer().reasons).toEqual([NOT_TOLD])      // 5 minutes later
    make()
    expect(health.answer().reasons).toEqual([NOT_TOLD])
    expect(pings).toHaveLength(5)
    resend.down = false
    await run(1)
    expect(health.answer().healthy).toBe(true)
  })

  test('a notice that is held back counts from when it may go out', async () => {
    await health.notice('telegram', 'x')
    health.recovered('telegram')
    await run(1)
    await health.notice('telegram', 'y')
    resend.down = true
    failSource('a', 'b')
    await run(3 * 60 + 3)                                    // 3 hours and 3 minutes, and a minute before them
    expect(resend.mails).toHaveLength(1)
    expect(health.answer().healthy).toBe(true)
    await run(1)
    expect(health.answer().reasons).toEqual([NOT_TOLD])
  })

  test('the notice that goes out at last brings a new check', async () => {
    resend.down = true
    resend.domain = new ResendError(401, 'x')
    await run(20)
    expect(resend.checks).toBe(1)
    resend.down = false
    resend.domain = 'verified'
    await run(2)
    expect(resend.checks).toBe(2)
    expect(health.answer().healthy).toBe(true)
  })

  test('in log mode a refusal of long ago changes nothing', async () => {
    const email = alert()
    await health.alertRefused(email, 'HTTP 403')
    end(email, 'sent')
    make(LOG_MODE)
    await run(1)
    expect(health.answer().healthy).toBe(true)
  })
})

describe('engine notices', () => {
  test('Claude failing for 10 min, Gemini for 6 h', async () => {
    fails = { claude: 'login', gemini: 'limit' }
    await run(10)
    expect(resend.mails).toEqual([])
    await run(1)
    expect(subjects()).toEqual(["Alert: Claude isn't answering"])
    expect(resend.mails[0]!.text).toContain('(login)')
    expect(resend.mails[0]!.text).toContain("Sign in again as the service's user")
    await run(6 * 60 - 11)
    expect(resend.mails).toHaveLength(1)
    await run(1)
    expect(subjects()).toEqual(["Alert: Claude isn't answering", "Alert: Gemini isn't answering"])
    expect(resend.mails[1]!.text).toContain('(limit)')
    expect(resend.mails[1]!.text).toContain("Google's limit")
    await run(60)
    expect(resend.mails).toHaveLength(2)
  })

  test.each(['busy', 'timeout', 'bad_answer', 'other'] as const)('the reason %s is named', async reason => {
    fails.claude = reason
    await run(11)
    expect(resend.mails[0]!.text).toContain(`(${reason})`)
  })

  test('an engine that is off', async () => {
    engines.claude = { on: false, capped: false, lastOkAt: null, failingSince: NOW - DAY, reason: 'login' }
    call('gemini')
    await run(20)
    expect(resend.mails).toEqual([])
  })

  test('recovery followed by a new failure sends a new one', async () => {
    fails.claude = 'login'
    await run(11)
    fails.claude = null
    await run(10)
    expect(engines.claude.failingSince).toBeNull()
    fails.claude = 'login'
    await run(3 * 60)
    expect(resend.mails).toHaveLength(2)
  })

  test('a failure from before the start needs a failed call since', async () => {
    engines.claude = { on: true, capped: false, lastOkAt: null, failingSince: NOW - DAY, reason: 'other' }
    const busy = new Health({                                // a real call is under way, so no test is made
      reader: fakeReader, store, settings: SETTINGS, clock: systemClock, resend: resend.asResend(),
      workers: { status: engine => engines[engine], test: async () => {} }, ping: async () => {},
    })
    await busy.minute()
    expect(resend.mails).toEqual([])
    call('claude', 'other')
    await busy.minute()
    expect(resend.mails).toHaveLength(1)
  })

  test.each([['an hour', HOUR], ['5 seconds', 5_000]])(
    'a call that a stop cut off %s ago is tried again within a minute, and gets no notice', async (_, ago) => {
    const config = {
      claude: { dial: 50, middle: 45, dailyCalls: 400, slowAfterCalls: 250, timeoutSeconds: 20 },
      gemini: { dial: 0, middle: 60, dailyCalls: 400, slowAfterCalls: 250, timeoutSeconds: 45 },
      openEventGapSeconds: 60, slowGapSeconds: 300,
    } as JudgeConfig
    const asked: string[] = []
    const claude: Engine = {
      name: 'claude',
      ask: async input => {
        asked.push(input)
        return { raw: { hits: [] }, tokensIn: 1, tokensOut: 1 }
      },
    }
    store.setValue('call:claude', JSON.stringify(
      { engine: 'claude', at: NOW - ago, ms: 0, error: 'other', posts: 1, tokensIn: 0, tokensOut: 0, test: false }))
    const workers = new Workers({
      store, clock: systemClock, config, engines: [claude], onCapReached: () => {},
      memory: { store, now: () => Date.now(), queueEmail: () => {}, onCap: () => {}, channelOf: source => source },
    })
    workers.start()
    expect(workers.status('claude').failingSince).toBe(NOW - ago)
    health = new Health({
      reader: fakeReader, workers, resend: resend.asResend(), store, settings: SETTINGS,
      clock: systemClock, ping: async () => {},
    })
    await health.minute()
    if (ago < MINUTE) {                                      // the log has a call from within the last minute
      await pass(MINUTE)
      await health.minute()
    }
    await workers.stop()
    expect(asked).toHaveLength(1)
    expect(asked[0]).toContain('בדיקת מערכת: אין אירוע ביטחוני')
    expect(workers.status('claude').failingSince).toBeNull()
    expect(resend.mails).toEqual([])
  })
})

describe('notice', () => {
  test('is one individual email to the owner until recovered', async () => {
    await health.notice('email-cap', 'The cap was reached. Look at the report.')
    await health.notice('email-cap', 'Another text.')
    expect(resend.mails).toEqual([{
      from: SETTINGS.mailFrom, to: SETTINGS.ownerEmail, subject: 'Alert: the email cap was reached',
      text: 'The cap was reached. Look at the report.', key: `notice/email-cap/${NOW}`,
    }])
    health.recovered('email-cap')
    await pass(1000)
    await health.notice('email-cap', 'Again.')
    expect(resend.mails.map(m => m.key)).toEqual([`notice/email-cap/${NOW}`, `notice/email-cap/${NOW + 1000}`])
  })

  test("a notice that can't be sent is tried again the next minute", async () => {
    resend.down = true
    await health.notice('email-cap', 'text')
    make()                                                   // also after a restart
    await run(3)
    expect(resend.tries).toEqual(Array(4).fill(`notice/email-cap/${NOW}`))
    resend.down = false
    await run(3)
    expect(resend.mails.map(m => m.text)).toEqual(['text'])
    expect(resend.tries).toHaveLength(5)
  })

  test('one made during a minute is not tried twice in it', async () => {
    resend.down = true
    failSource('site')
    await run(61)
    expect(resend.tries).toHaveLength(1)
    await run(1)
    expect(resend.tries).toHaveLength(2)
  })

  test('recovered before it was sent drops it', async () => {
    resend.down = true
    await health.notice('email-cap', 'text')
    health.recovered('email-cap')
    resend.down = false
    await run(2)
    expect(resend.mails).toEqual([])
  })

  test('two calls while the first is being sent make one email', async () => {
    await Promise.all([health.notice('email-cap', 'x'), health.notice('email-cap', 'x'), health.minute()])
    expect(resend.tries).toHaveLength(1)
  })

  test.each([['log mode', LOG_MODE], ['no owner address', { ...SETTINGS, ownerEmail: '' }]])(
    'in %s it is printed and counts as sent', async (_, settings) => {
      make(settings)
      await health.notice('email-cap', 'text')
      await run(2)
      expect(resend.tries).toEqual([])
      expect(logged.filter(([event]) => event === 'notice')).toEqual(
        [['notice', { subject: 'Alert: the email cap was reached', text: 'text' }]])
    })

  test.each(['claude-cap', 'gemini-cap'] as const)('%s recovers at midnight in Israel', async key => {
    await health.notice(key, 'first')
    vi.setSystemTime(Date.parse('2026-12-22T21:59:00Z'))
    await health.notice(key, 'still the same day')
    vi.setSystemTime(Date.parse('2026-12-22T22:00:00Z'))
    await health.notice(key, 'next day')
    expect(resend.mails.map(m => m.text)).toEqual(['first', 'next day'])
  })

  test('email-cap recovers 24 hours after the notice', async () => {
    await health.notice('email-cap', 'first')
    vi.setSystemTime(NOW + DAY - MINUTE)
    await health.minute()
    await health.notice('email-cap', 'too soon')
    vi.setSystemTime(NOW + DAY)
    await health.minute()
    await health.notice('email-cap', 'second')
    expect(resend.mails.map(m => m.text)).toEqual(['first', 'second'])
  })

  test('confirmations-cap recovers with the next UTC day, list-full after a week', async () => {
    await health.notice('confirmations-cap', 'cap 1')
    await health.notice('list-full', 'full 1')
    vi.setSystemTime(Date.parse('2026-12-22T23:59:00Z'))
    await health.minute()
    await health.notice('confirmations-cap', 'too soon')
    vi.setSystemTime(Date.parse('2026-12-23T00:00:00Z'))
    await health.minute()
    await health.notice('confirmations-cap', 'cap 2')
    vi.setSystemTime(NOW + 7 * DAY - MINUTE)
    await health.minute()
    await health.notice('list-full', 'too soon')
    vi.setSystemTime(NOW + 7 * DAY)
    await health.minute()
    await health.notice('list-full', 'full 2')
    expect(resend.mails.map(m => m.text)).toEqual(['cap 1', 'full 1', 'cap 2', 'full 2'])
  })

  test('a store that throws stops neither the service nor makes a notice repeat', async () => {
    const write = vi.spyOn(store, 'setValue').mockImplementation(() => { throw new Error('disk full') })
    await health.notice('email-cap', 'text')
    await run(3)
    expect(resend.mails).toHaveLength(1)
    write.mockRestore()
    await run(1)
    make()
    await health.notice('email-cap', 'text')
    expect(resend.mails).toHaveLength(1)
  })

  test.each(['not json', 'null', '7', '{"email-cap":null,"claude-cap":{"since":"x"}}'])(
    'a stored value of %s counts as no notices', async value => {
      store.setValue('health:notices', value)
      store.setValue('health:resend', value)
      make()
      await expect(health.minute()).resolves.toBeUndefined()
      await health.notice('email-cap', 'text')
      expect(resend.mails.map(m => m.text)).toEqual(['text'])
    })

  test('a store that throws at everything does not make minute() or notice() throw', async () => {
    for (const method of ['getValue', 'setValue', 'callsSince'] as const)
      vi.spyOn(store, method).mockImplementation(() => { throw new Error('broken') })
    await expect(health.minute()).resolves.toBeUndefined()
    await expect(health.notice('email-cap', 'x')).resolves.toBeUndefined()
    expect(() => health.recovered('email-cap')).not.toThrow()
    expect(resend.mails).toHaveLength(1)                     // from memory
    expect(pings).toEqual([])
  })
})

describe('the Resend check', () => {
  test('runs in the first minute of every start, and then once a day', async () => {
    expect(health.answer().healthy).toBe(true)               // none yet
    await run(5)
    expect(resend.checks).toBe(1)
    make()
    await run(5)
    expect(resend.checks).toBe(2)
    vi.setSystemTime(NOW + DAY + 5 * MINUTE)
    await run(1)
    expect(resend.checks).toBe(3)
  })

  test('a blip in the check at the start keeps the stored result, good or bad', async () => {
    await run(1)
    resend.domain = new ResendError(503, 'x')
    make()
    await run(9)
    expect(health.answer().healthy).toBe(true)
    expect(resend.mails).toEqual([])
    resend.domain = new ResendError(401, 'x')
    await run(1)
    resend.domain = new ResendError(503, 'x')
    make()
    await run(5)
    expect(health.answer().reasons).toEqual(['the mail service refused the last check'])
    expect(resend.mails).toHaveLength(1)
  })

  test.each([
    ['the domain', () => { resend.domain = 'pending' }, 'domain is not verified'],
    ['a missing contact', () => { resend.owner = null }, "you won't get alerts"],
    ['an unsubscribed owner', () => { resend.owner = { id: 'c1', unsubscribed: true } }, "you won't get alerts"],
    ['a refused key', () => { resend.domain = new ResendError(401, 'no') }, 'HTTP 401'],
    ['an empty segment', () => { resend.segment = 0 }, 'segment that gets the alerts has no contacts'],
    ['a segment that does not exist', () => { resend.segment = new ResendError(404, 'no') }, 'the domain and the segment'],
  ])('%s: unhealthy, a notice, and a new check every hour', async (_, spoil, words) => {
    spoil()
    await run(1)
    expect(subjects()).toEqual(['Alert: Resend failed its check'])
    expect(resend.mails[0]!.text).toContain(words)
    expect(health.answer()).toMatchObject({ healthy: false, reasons: ['the mail service refused the last check'] })
    expect(pings).toEqual([])
    make()
    expect(health.answer().healthy).toBe(false)
    await run(60)
    expect(resend.checks).toBe(2)
    await run(1)
    expect(resend.checks).toBe(3)
    expect(resend.mails).toHaveLength(1)
    resend.segment = 1
    resend.domain = 'verified'
    resend.owner = { id: 'c1', unsubscribed: false }
    await run(60)
    expect(health.answer().healthy).toBe(true)
    spoil()
    vi.setSystemTime(Date.now() + DAY)
    await run(1)
    expect(resend.mails).toHaveLength(2)
  })

  test('there is none in log mode', async () => {
    make(LOG_MODE)
    resend.domain = 'pending'
    await run(2)
    expect(resend.checks).toBe(0)
    expect(health.answer().healthy).toBe(true)
  })
})

describe('restarts', () => {
  // 400 starts within an hour, each with its first minute().
  async function restart(): Promise<void> {
    for (let i = 0; i < 400; i++) {
      make()
      read()
      await health.minute()
      await pass(8_000)
    }
  }

  test('with a working engine, tests come from the call log alone', async () => {
    await restart()
    expect(testsOf('claude').length).toBeLessThanOrEqual(6)
    expect(testsOf('gemini').length).toBeLessThanOrEqual(6)
  })

  test('with a failing one, they keep the usual pace', async () => {
    fails = { claude: 'busy', gemini: 'busy' }
    await restart()
    expect(testsOf('claude').length).toBeLessThanOrEqual(16)
    expect(testsOf('gemini').length).toBeLessThanOrEqual(6)
  })

  test('the first minute tests an engine with no call in the last 10 minutes', async () => {
    call('claude')
    await pass(9 * MINUTE)
    call('gemini')
    await pass(2 * MINUTE)
    make()
    await run(1)
    expect(tests.map(t => t.engine)).toEqual(['claude'])
  })
})

describe('blips and changes of the Resend check', () => {
  test.each([null, 429, 503])('no clear answer (%s) counts after 10 minutes', async status => {
    resend.domain = new ResendError(status, 'x')
    await run(10)
    expect(resend.checks).toBe(10)
    expect(health.answer().healthy).toBe(true)
    expect(resend.mails).toEqual([])
    await run(1)
    expect(health.answer().reasons).toEqual(['the mail service refused the last check'])
    expect(subjects()).toEqual(['Alert: Resend failed its check'])
    await run(30)
    expect(resend.checks).toBe(11)                           // hourly from here
  })

  test('a blip that passes is forgotten', async () => {
    resend.domain = new ResendError(500, 'x')
    await run(9)
    resend.domain = 'verified'
    await run(1)
    resend.domain = new ResendError(500, 'x')
    vi.setSystemTime(Date.now() + DAY)
    await run(9)
    expect(resend.mails).toEqual([])
  })

  test.each([401, 403, 404])('HTTP %s counts at once', async status => {
    resend.domain = new ResendError(status, 'x')
    await run(1)
    expect(resend.mails).toHaveLength(1)
  })

  test('another kind of problem is another notice, without the wait', async () => {
    resend.domain = 'pending'
    await run(1)
    resend.domain = 'verified'
    resend.owner = { id: 'c1', unsubscribed: true }
    await run(60)
    expect(resend.mails.map(m => m.text.split(' ').slice(0, 3).join(' ')))
      .toEqual(['The sending domain', 'Your address is'])
    resend.owner = null
    await run(60)
    expect(resend.mails).toHaveLength(3)
    resend.owner = { id: 'c1', unsubscribed: false }
    resend.segment = 0
    await run(60)
    expect(resend.mails).toHaveLength(4)
  })
})

describe('flapping', () => {
  test('one notice per key in 3 hours, and what is still wrong then is sent then', async () => {
    failSource('a', 'b')
    await run(11)                                            // told at minute 10
    make()                                                   // the time of it is stored
    mend('a', 'b')
    await run(1)
    failSource('a', 'b')                                     // at minute 12
    await run(178)                                           // up to minute 189
    expect(resend.mails).toHaveLength(1)
    await run(1)
    expect(resend.mails).toHaveLength(2)
  })

  test('lost alerts and the caps are not held back', async () => {
    for (const key of ['send-failed:1', 'claude-cap', 'gemini-cap', 'email-cap'] as const) {
      await health.notice(key, 'x')
      health.recovered(key)
      await health.notice(key, 'x')
    }
    expect(resend.mails).toHaveLength(8)
  })
})

describe('a single source that comes and goes', () => {
  // 70 minutes of failing, then 40 to 90 good ones.
  async function flap(spells: number): Promise<void> {
    for (let i = 0; i < spells; i++) {
      failSource('site')
      await run(70)
      mend('site')
      await run(40 + (i * 17) % 51)
    }
  }

  test('a week of it gives one notice', async () => {
    await flap(75)
    expect(Date.now() - NOW).toBeGreaterThan(6.5 * DAY)
    expect(subjects()).toEqual(['Alert: source site is failing'])
  })

  test('a second one only after 24 hours without a failure', async () => {
    await flap(1)
    await run(23 * 60)                                       // less than a day since it last failed
    failSource('site')
    await run(61)
    expect(resend.mails).toHaveLength(1)
    mend('site')
    await run(24 * 60 + 1)
    failSource('site')
    await run(60)
    expect(resend.mails).toHaveLength(1)
    await run(1)
    expect(resend.mails).toHaveLength(2)
  })

  test('after a restart the 24 hours count from the start', async () => {
    await flap(1)
    await run(20 * 60)
    make()
    await run(23 * 60)
    failSource('site')
    await run(61)
    expect(resend.mails).toHaveLength(1)
    mend('site')
    await run(24 * 60 + 1)
    failSource('site')
    await run(61)
    expect(resend.mails).toHaveLength(2)
  })
})

describe('sources while the database fails', () => {
  const channels: Source[] = ['a', 'b'].map(id =>
    ({ id, name: id, kind: 'telegram', url: `https://t.me/s/${id}`, intervalSeconds: 15 }))
  let blocked: boolean
  let posts: number

  // A page with a new post at every read, so that every read has something to save.
  const fetchText = async (url: string) => {
    if (blocked) throw new Error('blocked')
    const id = new URL(url).pathname.split('/').at(-1)
    return `<div data-post="${id}/${++posts}"><div class="tgme_widget_message_text js-message_text">ידיעה</div>`
      + `<time datetime="${new Date().toISOString()}" class="time">00:00</time></div>`
  }
  const database = (writable: boolean) => (store as any).db.exec(`PRAGMA query_only=${writable ? 0 : 1}`)

  let reader: Reader
  async function go(minutes: number): Promise<void> {
    for (let i = 0; i < minutes; i++) {
      for (const channel of channels) await reader.readOnce(channel)
      await health.minute()
      await pass(MINUTE)
    }
  }

  beforeEach(() => {
    blocked = false
    posts = 0
    reader = new Reader({ store, sources: channels, clock: systemClock, fetchText, onNew: () => {} })
    health = new Health({
      reader, store, settings: SETTINGS, clock: systemClock, resend: resend.asResend(), ping: async () => {},
      workers: { status: engine => engines[engine], test: async () => {} },
    })
  })

  test('a full disk makes no source or Telegram notice, also not just after it', async () => {
    await go(5)
    expect(reader.status().every(s => s.failingSince === null)).toBe(true)
    database(false)
    await go(90)
    expect(reader.status().every(s => s.failingSince !== null)).toBe(true)
    database(true)
    // The reader may not have read well again yet.
    for (let i = 0; i < 4; i++) {
      await health.minute()
      await pass(MINUTE)
    }
    await go(90)
    expect(subjects()).toEqual(['Alert: the database is not working'])
  })

  test('a Telegram block right after it still gets its notice', async () => {
    await go(5)
    database(false)
    await go(30)
    database(true)
    blocked = true
    await go(15)                                             // 5 minutes after it works again, and 10 more
    expect(subjects()).toEqual(['Alert: the database is not working'])
    await go(1)
    expect(subjects()).toEqual(['Alert: the database is not working', "Alert: Telegram isn't answering"])
  })

  test('the time of the outage does not count, the time before it does', async () => {
    blocked = true
    await go(6)
    database(false)
    await go(30)
    database(true)
    await go(5)
    expect(subjects()).not.toContain("Alert: Telegram isn't answering")
    await go(6)
    expect(subjects()).toContain("Alert: Telegram isn't answering")
  })
})

describe('the database', () => {
  const broken = () => { throw new Error('disk full') }
  const NOT_WORKING = 'the database is not working'

  test.each([['reads', 'getValue'], ['only writes', 'setValue']] as const)(
    '%s fail: unhealthy, one notice after 10 minutes, and healthy once it has worked for 10', async (_, method) => {
      await run(1)
      const failing = vi.spyOn(store, method).mockImplementation(broken)
      await run(10)
      expect(health.answer().reasons).toContain(NOT_WORKING)
      expect(resend.mails).toEqual([])
      await run(20)
      expect(subjects()).toEqual(['Alert: the database is not working'])
      failing.mockRestore()
      await run(10)
      expect(health.answer().reasons).toEqual([NOT_WORKING])
      await run(1)
      expect(health.answer().healthy).toBe(true)
    })

  // Fails at one look and works at the next few, over and over.
  async function flicker(minutes: number, every: number): Promise<void> {
    for (let i = 0; i < minutes; i++) {
      const failing = i % every ? undefined : vi.spyOn(store, 'setValue').mockImplementation(broken)
      await run(1)
      failing?.mockRestore()
    }
  }

  test('one that fails on and off gets its notice, and only one', async () => {
    await flicker(10, 5)
    expect(resend.mails).toEqual([])
    expect(health.answer().healthy).toBe(true)
    await flicker(3 * 24 * 60, 5)
    expect(subjects()).toEqual(['Alert: the database is not working'])
    expect(health.answer().reasons).toEqual([NOT_WORKING])   // though it worked at the last look
    make()
    expect(health.answer().reasons).toEqual([NOT_WORKING])
    await run(11)
    expect(health.answer().healthy).toBe(true)
    expect(resend.mails).toHaveLength(1)
  })

  test('short failures more than 10 minutes apart are none of it', async () => {
    await flicker(24 * 60, 12)
    expect(resend.mails).toEqual([])
    expect(health.answer().healthy).toBe(true)
    expect(pings).toHaveLength(24 * 60 * 11 / 12)
  })

  test('other notices go out from memory when it cannot be read', async () => {
    vi.spyOn(store, 'getValue').mockImplementation(broken)
    make()
    await health.notice('email-cap', 'x')
    await run(11)
    expect(subjects()).toEqual(['Alert: the email cap was reached', 'Alert: the database is not working'])
  })

  test('a notice sent from memory is not sent again once it can be read', async () => {
    const failing = vi.spyOn(store, 'getValue').mockImplementation(broken)
    make()
    await health.notice('telegram', 'x')
    failing.mockRestore()
    await run(1)
    expect(resend.tries).toHaveLength(1)
  })

  test('answer() does not ask it', async () => {
    const reads = vi.spyOn(store, 'getValue').mockImplementation(broken)
    make()
    reads.mockClear()
    health.answer()
    health.answer()
    expect(reads).not.toHaveBeenCalled()
  })
})

describe('the monitor', () => {
  test('is pinged each minute while healthy', async () => {
    await run(3)
    expect(pings).toEqual(Array(3).fill(SETTINGS.monitorUrl))
    engines = { claude: { ...working(), on: false }, gemini: { ...working(), on: false } }
    await run(2)
    expect(pings).toHaveLength(3)
  })

  test('a failed ping is only logged, without the address', async () => {
    pingFails = true
    await run(2)
    expect(resend.mails).toEqual([])
    expect(logged.map(([event]) => event)).toContain('monitor ping failed')
    expect(JSON.stringify(logged)).not.toContain('made-up-check')
  })

  test('a ping that never ends does not stop the minutes', async () => {
    const hanging = new Health({
      reader: fakeReader, store, settings: LOG_MODE, clock: systemClock, resend: null,
      workers: { status: engine => engines[engine], test: async () => {} },
      ping: url => (pings.push(url), new Promise<void>(() => {})),
    })
    const first = hanging.minute()
    await pass(0)
    await hanging.minute()                                   // the last one is still running
    expect(pings).toHaveLength(1)
    await pass(10_000)
    await first
    read()
    const second = hanging.minute()
    await pass(10_000)
    await second
    expect(pings).toHaveLength(2)
  })
})

// With the real mailer, an alert a day, up to 126 minutes between fresh posts, and a restart every other day.
test('a whole week in which all is well: no notice, and never unhealthy', async () => {
  const sent: string[] = []
  const mail: Resend = {
    ...resend.asResend(), createBroadcast: async ({ subject }) => subject, sendBroadcast: async id => { sent.push(id) },
  }
  let mailer: Mailer | undefined
  const startAll = () => {
    make(SETTINGS, mail)
    mailer = new Mailer({
      store, clock: systemClock, settings: SETTINGS, resend: mail, onRefused: (e, answer) => health.alertRefused(e, answer),
      onFailed: (e, answer) => health.alertFailed(e, answer), onSent: e => health.alertSent(e),
    })
  }
  startAll()
  let unhealthy = 0
  for (let minute = 0; minute < 7 * 24 * 60; minute++) {
    for (const s of sources) s.lastOkAt = Date.now()
    if (minute % 126 === 0) lastFreshAt = Date.now()
    if (minute % (24 * 60) === 700)
      store.insertEmail({ eventId: 1, kind: 'first', subject: `alert ${sent.length + 1}`, html: '', text: '', createdAt: Date.now() })
    void mailer!.flush()
    await health.minute()
    if (!health.answer().healthy) unhealthy++
    await pass(MINUTE)
    if (!health.answer().healthy) unhealthy++
    if (minute % (48 * 60) === 1000) {
      await mailer!.stop()
      startAll()
    }
  }
  expect(sent).toEqual(['alert 1', 'alert 2', 'alert 3', 'alert 4', 'alert 5', 'alert 6', 'alert 7'])
  expect(resend.mails).toEqual([])
  expect(unhealthy).toBe(0)
  expect(pings).toHaveLength(7 * 24 * 60)
}, 120_000)

test('no answer, notice or log line contains a secret or an address', async () => {
  resend.domain = new Error(`failed for ${SETTINGS.resendApiKey} ${SETTINGS.ownerEmail}`)
  fails = { claude: 'login', gemini: 'other' }
  pingFails = true
  failSource('a', 'b', 'site')
  await run(1)
  resend.down = true
  await run(30)
  resend.down = false
  await run(7 * 60)
  const notices: NoticeKey[] = ['resend', 'telegram', 'claude', 'gemini', 'source:site']
  expect(resend.mails.map(m => m.key.split('/')[1]).sort()).toEqual([...notices].sort())
  const out = JSON.stringify([health.answer(), resend.mails.map(m => [m.subject, m.text, m.key]), logged])
  for (const value of Object.values(ENV)) if (value !== 'resend') expect(out).not.toContain(value)
  expect(out).not.toContain('@example.com')
})
