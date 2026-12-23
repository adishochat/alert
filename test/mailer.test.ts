import { setImmediate } from 'node:timers/promises'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { MINUTE } from '../src/clock.ts'
import { Mailer } from '../src/mailer.ts'
import { ResendError, type BroadcastStatus, type Resend } from '../src/resend.ts'
import { readSettings } from '../src/settings.ts'
import { Store, type EmailRow } from '../src/store.ts'

const SECOND = 1000
const START = Date.parse('2026-12-22T12:00:00Z')
const LOG = readSettings({})
const SETTINGS = readSettings({
  MAIL_MODE: 'resend', MAIL_FROM: 'Alert <alert@example.com>', OWNER_EMAIL: 'owner@example.com', RESEND_API_KEY: 'made-up',
  RESEND_DOMAIN_ID: 'domain-1', RESEND_SEGMENT_ID: 'segment-1',
})

// Made-up time: it moves only in pass(), from one timer to the next.
class Time {
  at = START
  private step = 0
  now = () => this.at + this.step                         // the machine's clock
  elapsed = () => this.at - START
  private timers: { at: number; ring: () => void }[] = []

  after(ms: number, ring: () => void): () => void {
    const timer = { at: this.at + ms, ring }
    this.timers.push(timer)
    return () => { this.timers = this.timers.filter(other => other !== timer) }
  }

  async pass(ms: number, orUntil = () => false): Promise<void> {
    const end = this.at + ms
    await setImmediate()
    for (;;) {
      if (orUntil()) return
      const next = this.timers.filter(timer => timer.at <= end).sort((a, b) => a.at - b.at)[0]
      if (!next) break
      this.timers = this.timers.filter(timer => timer !== next)
      this.at = Math.max(this.at, next.at)
      next.ring()
      await setImmediate()
    }
    this.at = end
  }

  // Sets the machine's clock forward or back. No time passes.
  setClock(ms: number): void { this.step += ms }

  sleep = (ms: number, signal: AbortSignal) => new Promise<void>(resolve => {
    const cancel = this.after(ms, resolve)
    signal.addEventListener('abort', () => { cancel(); resolve() })
  })

  get waiting(): number { return this.timers.length }
}

let time: Time
let store: Store
let resend: FakeResend
let told: string[]
let answers: string[]                                    // with what each email was refused or given up
let logged: [string, Record<string, unknown> | undefined][]
let mailers: Mailer[]

type Reply<T> = () => T | Promise<T>
const lost = () => { throw new ResendError(null, 'no clear answer') }
const refused = (status: number) => () => { throw new ResendError(status, `HTTP ${status}`) }
const slow = <T>(seconds: number, reply: Reply<T>) => () => new Promise<void>(resolve => { time.after(seconds * SECOND, resolve) }).then(reply)

// Each request takes the next reply of its kind, and the last one repeats.
class FakeResend implements Resend {
  calls: { at: number; what: string }[] = []             // at: in seconds from the start
  create: Reply<void>[] = [() => {}]
  send: Reply<void>[] = [() => {}]
  status: Reply<BroadcastStatus>[] = [() => 'queued']
  created: object[] = []
  onSend: (id: string) => void = () => {}

  async createBroadcast(b: Parameters<Resend['createBroadcast']>[0]): Promise<string> {
    this.created.push(b)
    const id = `b${this.created.length}`
    await this.answer(`create ${b.name.slice('alert '.length)}`, this.create)
    return id
  }
  async sendBroadcast(id: string): Promise<void> {
    this.onSend(id)
    await this.answer(`send ${id}`, this.send)
  }
  broadcastStatus(id: string): Promise<BroadcastStatus> { return this.answer(`status ${id}`, this.status) }
  sendEmail(): never { throw new Error('not used') }
  domainStatus(): never { throw new Error('not used') }
  contact(): never { throw new Error('not used') }
  segmentSize(): never { throw new Error('not used') }

  private async answer<T>(what: string, replies: Reply<T>[]): Promise<T> {
    this.calls.push({ at: (time.at - START) / SECOND, what })
    return await (replies.length > 1 ? replies.shift()! : replies[0]!)()
  }
  get whats(): string[] { return this.calls.map(call => call.what) }
  get times(): number[] { return this.calls.map(call => call.at) }
}

type Deps = ConstructorParameters<typeof Mailer>[0]

function makeMailer(change: Partial<Deps> = {}): Mailer {
  const mailer = new Mailer({
    store, clock: time, resend, settings: SETTINGS, sleep: time.sleep, elapsed: time.elapsed,
    onSent: e => { told.push(`sent ${e.id}`) },
    onFailed: (e, answer) => { told.push(`failed ${e.id}`); answers.push(answer) },
    onRefused: (e, answer) => { told.push(`refused ${e.id}`); answers.push(answer) },
    log: (event, fields) => { logged.push([event, fields]) }, ...change,
  })
  mailers.push(mailer)
  return mailer
}

const write = (change: Partial<EmailRow> = {}) => store.insertEmail({
  eventId: 1, kind: 'first', subject: 'a subject', html: '<p>html</p>', text: 'text', createdAt: time.now(), ...change,
})
const row = (id = 1): EmailRow => (store as any).db.prepare('SELECT * FROM emails WHERE id = ?').get(id)

// Makes the writes fail for which `fails` says so.
function breakStore(fails: (change: Partial<EmailRow>) => boolean): void {
  store.updateEmail = (id, change) => {
    if (fails(change)) throw new Error('disk full')
    Store.prototype.updateEmail.call(store, id, change)
  }
}

beforeEach(() => {
  time = new Time()
  store = new Store(':memory:')
  resend = new FakeResend()
  told = []
  answers = []
  logged = []
  mailers = []
})
afterEach(async () => {
  const stops = mailers.map(mailer => mailer.stop())
  await time.pass(MINUTE)
  await Promise.all(stops)
  expect(time.waiting).toBe(0)
})

describe('one email', () => {
  test('creates, saves the id, then sends', async () => {
    write()
    let atSend: EmailRow | undefined
    resend.onSend = () => { atSend = row() }
    await makeMailer().flush()
    expect(resend.whats).toEqual(['create 1', 'send b1'])
    expect(resend.created).toEqual([{
      segmentId: 'segment-1', from: 'Alert <alert@example.com>', name: 'alert 1', subject: 'a subject', html: '<p>html</p>', text: 'text',
    }])
    expect(atSend).toMatchObject({ state: 'drafted', broadcastId: 'b1', sentAt: null })
    expect(row()).toMatchObject({ state: 'sent', broadcastId: 'b1', sentAt: START, attempts: 1 })
    expect(told).toEqual(['sent 1'])
  })

  test('a lost answer to create makes a second draft and sends one', async () => {
    write()
    resend.create = [lost, () => {}]
    const flushed = makeMailer().flush()
    await time.pass(MINUTE)
    await flushed
    expect(resend.whats).toEqual(['create 1', 'create 1', 'send b2'])
    expect(row()).toMatchObject({ state: 'sent', broadcastId: 'b2', attempts: 2 })
  })

  test.each([
    ['lost', lost, 1], ['a 4xx', refused(409), 2], ['a 5xx', refused(500), 1],
  ])('a send that went out is not sent again when its answer was %s', async (_name, reply, attempts) => {
    for (const [i, status] of (['queued', 'scheduled', 'sent'] as const).entries()) {
      resend = new FakeResend()
      resend.send = [reply]
      resend.status = [() => status]
      const id = write()
      makeMailer().flush()
      await time.pass(MINUTE)
      expect(resend.whats).toEqual([`create ${id}`, 'send b1', 'status b1'])
      expect(resend.times[2]! - resend.times[1]!).toBe(3)
      expect(row(id)).toMatchObject({ state: 'sent', sentAt: START + i * MINUTE + 3 * SECOND, attempts })
    }
    expect(told).toEqual(['sent 1', 'sent 2', 'sent 3'])
  })

  test.each([['lost', lost], ['a 5xx', refused(500)]])('a draft counts 13 seconds after a send whose answer was %s', async (_name, reply) => {
    write()
    resend.send = [reply, () => {}]
    resend.status = [() => 'draft']
    makeMailer().flush()
    await time.pass(MINUTE)
    expect(resend.calls).toEqual([
      { at: 0, what: 'create 1' }, { at: 0, what: 'send b1' }, { at: 3, what: 'status b1' }, { at: 13, what: 'status b1' }, { at: 13, what: 'send b1' },
    ])
    expect(row().state).toBe('sent')
  })

  test('a clear refusal (422) sent nothing, so the first draft counts', async () => {
    write()
    resend.send = [refused(422), () => {}]
    resend.status = [() => 'draft']
    makeMailer().flush()
    await time.pass(MINUTE)
    expect(resend.calls).toEqual([
      { at: 0, what: 'create 1' }, { at: 0, what: 'send b1' }, { at: 3, what: 'status b1' }, { at: 3, what: 'send b1' },
    ])
    expect(row().state).toBe('sent')
  })

  test('a send that Resend carries out after the connection dropped is not sent again', async () => {
    write()
    resend.send = [slow(1, lost)]
    resend.status = [() => time.elapsed() < 8 * SECOND ? 'draft' : 'queued']
    makeMailer().flush()
    await time.pass(MINUTE)
    expect(resend.calls).toEqual([
      { at: 0, what: 'create 1' }, { at: 0, what: 'send b1' }, { at: 4, what: 'status b1' }, { at: 13, what: 'status b1' },
    ])
    expect(told).toEqual(['sent 1'])
  })

  test('an early look that answers late does not count either', async () => {
    write()
    resend.send = [lost]
    resend.status = [slow(10, () => 'draft'), () => 'queued']
    makeMailer().flush()
    await time.pass(MINUTE)
    expect(resend.times).toEqual([0, 0, 3, 13])
    expect(told).toEqual(['sent 1'])
  })

  test('while the status can not be read, nothing is sent', async () => {
    write()
    resend.send = [lost, () => {}]
    resend.status = [lost, refused(401), () => 'draft']
    makeMailer().flush()
    await time.pass(MINUTE)
    expect(resend.calls.slice(2)).toEqual([
      { at: 3, what: 'status b1' }, { at: 13, what: 'status b1' }, { at: 18, what: 'status b1' }, { at: 18, what: 'send b1' },
    ])
  })

  test('a canceled broadcast has failed', async () => {
    write()
    resend.send = [lost]
    resend.status = [() => 'canceled']
    makeMailer().flush()
    await time.pass(MINUTE)
    expect(resend.whats).toEqual(['create 1', 'send b1', 'status b1'])
    expect(row()).toMatchObject({ state: 'failed', sentAt: null })
    expect(told).toEqual(['failed 1'])
  })
})

describe('waiting', () => {
  test('waits 2, 5, 15 and 30 seconds, then a minute between tries', async () => {
    write()
    resend.create = [refused(500)]
    makeMailer().flush()
    await time.pass(4 * MINUTE)
    expect(resend.times).toEqual([0, 2, 7, 22, 52, 112, 172, 232])
    expect(row()).toMatchObject({ state: 'new', attempts: 8 })
  })

  test.each([
    ['refused, but at least 3 seconds', refused(422), [0, 3, 8, 23, 53, 113, 173]],
    ['lost, but at least 13 seconds', lost, [0, 13, 26, 41, 71, 131]],
  ])('the same after a send that was %s', async (_name, reply, times) => {
    write()
    resend.send = [reply]
    resend.status = [() => 'draft']
    makeMailer().flush()
    await time.pass(3 * MINUTE)
    expect(resend.calls.filter(call => call.what === 'send b1').map(call => call.at)).toEqual(times)
    expect(resend.created).toHaveLength(1)
  })

  test('counts from the end of a try', async () => {
    write()
    resend.create = [slow(10, lost)]
    makeMailer().flush()
    await time.pass(40 * SECOND)
    expect(resend.times).toEqual([0, 12, 27])
  })

  test('gives up 30 minutes after the email was written, and says so once', async () => {
    write()
    resend.create = [lost]
    const mailer = makeMailer()
    const flushed = mailer.flush()
    await time.pass(30 * MINUTE - 1)
    expect(told).toEqual([])
    await time.pass(1)
    await flushed
    expect(row()).toMatchObject({ state: 'failed', sentAt: null })
    const { length } = resend.calls
    await mailer.flush()
    await time.pass(10 * MINUTE)
    expect(resend.calls).toHaveLength(length)
    expect(told).toEqual(['failed 1'])
  })

  test('a refused key (401) keeps trying', async () => {
    write()
    resend.create = [...Array<Reply<void>>(20).fill(refused(401)), () => {}]
    makeMailer().flush()
    await time.pass(20 * MINUTE)
    expect(resend.whats.slice(-3)).toEqual(['create 1', 'create 1', 'send b21'])
    expect(told).toEqual(['refused 1', 'sent 1'])
  })

  test('at the end, a draft is looked at once more but not sent', async () => {
    write()
    resend.send = [lost]
    resend.status = [lost]
    makeMailer().flush()
    await time.pass(30 * MINUTE - 1)
    resend.status = [() => 'draft']
    resend.calls = []
    await time.pass(1)
    expect(resend.whats).toEqual(['status b1'])
    expect(told).toEqual(['failed 1'])
  })

  test('at the end, a broadcast that went out after all counts as sent', async () => {
    write()
    resend.send = [lost]
    resend.status = [lost]
    makeMailer().flush()
    await time.pass(30 * MINUTE - 1)
    resend.status = [() => 'sent']
    await time.pass(1)
    expect(told).toEqual(['sent 1'])
    expect(resend.whats.filter(what => what.startsWith('send'))).toHaveLength(1)
  })

  test.each([29 * 60 + 59, 30 * 60 + 5])('the last look comes 3 seconds after a send that ends at %i seconds', async end => {
    write()
    resend.send = [slow(end, lost)]
    makeMailer().flush()
    await time.pass(31 * MINUTE)
    expect(resend.times).toEqual([0, 0, end + 3])
    expect(told).toEqual(['sent 1'])
  })

  test.each([-60, 31])('a clock that is set %i minutes off changes neither the waits nor the end', async minutes => {
    write()
    resend.create = [lost]
    makeMailer().flush()
    await time.pass(MINUTE)
    time.setClock(minutes * MINUTE)
    await time.pass(3 * MINUTE)
    expect(resend.times).toEqual([0, 2, 7, 22, 52, 112, 172, 232])
    await time.pass(26 * MINUTE - 1)
    expect(told).toEqual([])
    resend.calls = []
    await time.pass(MINUTE)
    expect(resend.calls).toEqual([])
    expect(told).toEqual(['failed 1'])
  })

  test.each([2, 5])('a draft counts 13 seconds after a send also when the end comes %i seconds after it', async seconds => {
    write({ createdAt: START - 30 * MINUTE + seconds * SECOND })
    resend.send = [lost]
    resend.status = [() => time.elapsed() < 8 * SECOND ? 'draft' : 'queued']
    makeMailer().flush()
    await time.pass(MINUTE)
    expect(resend.times).toEqual([0, 0, 3, 13])
    expect(told).toEqual(['sent 1'])
  })

  test('an email from the future has its 30 minutes too', async () => {
    write({ createdAt: START + 60 * MINUTE })
    resend.create = [lost]
    makeMailer().flush()
    await time.pass(30 * MINUTE)
    expect(told).toEqual(['failed 1'])
  })

  test.each([5 * SECOND, 31 * MINUTE])('a clock %i ms ahead and a new email do not cut the 3 seconds short', async step => {
    write()
    resend.send = [lost, () => {}]
    resend.status = [() => time.elapsed() < 2 * SECOND ? 'draft' : 'queued']
    const mailer = makeMailer()
    mailer.flush()
    await time.pass(SECOND)
    time.setClock(step)
    write()
    mailer.flush()
    await time.pass(MINUTE)
    expect(resend.calls).toEqual([
      { at: 0, what: 'create 1' }, { at: 0, what: 'send b1' }, { at: 1, what: 'create 2' }, { at: 1, what: 'send b2' }, { at: 3, what: 'status b1' },
    ])
    expect(told).toEqual(['sent 2', 'sent 1'])
  })

  test('at the end, an unreadable status is tried again for 5 minutes', async () => {
    write()
    resend.send = [lost]
    resend.status = [lost]
    makeMailer().flush()
    await time.pass(30 * MINUTE - 1)
    resend.calls = []
    await time.pass(5 * MINUTE)
    expect(told).toEqual([])
    await time.pass(1)
    expect(resend.calls).toEqual([30, 31, 32, 33, 34, 35].map(minute => ({ at: minute * 60, what: 'status b1' })))
    expect(told).toEqual(['failed 1'])
  })

  test('at the end, one that turns out to have gone out in those 5 minutes counts as sent', async () => {
    write({ createdAt: START - 60 * MINUTE })
    store.updateEmail(1, { state: 'drafted', broadcastId: 'b7' })
    resend.status = [lost, lost, () => 'sent']
    makeMailer().flush()
    await time.pass(5 * MINUTE)
    expect(resend.whats).toEqual(['status b7', 'status b7', 'status b7'])
    expect(told).toEqual(['sent 1'])
  })
})

describe('refused', () => {
  test('means two clear refusals in a row, and is said once', async () => {
    write()
    resend.create = [refused(401)]
    makeMailer().flush()
    await time.pass(2 * SECOND - 1)
    expect(told).toEqual([])
    await time.pass(1)
    expect(told).toEqual(['refused 1'])
    await time.pass(29 * MINUTE)
    expect(told).toEqual(['refused 1'])
    expect(row().state).toBe('new')                       // and it's still tried
    await time.pass(MINUTE)
    expect(told).toEqual(['refused 1', 'failed 1'])
    expect(answers).toEqual(['HTTP 401', 'HTTP 401'])
  })

  test.each([
    ['one alone', [refused(401), () => {}]],
    ['two with a lost answer between them', [refused(401), lost, refused(401), () => {}]],
    ['two with a 500 between them', [refused(401), refused(500), refused(401), () => {}]],
    ['429s', [refused(429), refused(429), refused(429), () => {}]],
  ])('does not mean %s', async (_name, replies) => {
    write()
    resend.create = replies
    makeMailer().flush()
    await time.pass(5 * MINUTE)
    expect(told).toEqual(['sent 1'])
  })

  test('a send that was refused only because it had gone out does not count', async () => {
    write()
    resend.send = [refused(409)]
    resend.status = [() => 'queued']
    makeMailer().flush()
    await time.pass(MINUTE)
    expect(resend.whats).toEqual(['create 1', 'send b1', 'status b1'])
    expect(told).toEqual(['sent 1'])
  })

  test('the first send after a refused draft does not count as the second', async () => {
    write()
    resend.create = [refused(401), () => {}]
    resend.send = [refused(409)]
    resend.status = [() => 'queued']
    makeMailer().flush()
    await time.pass(MINUTE)
    expect(told).toEqual(['sent 1'])
  })

  test('a draft that is refused twice', async () => {
    write()
    resend.send = [refused(403), refused(403), () => {}]
    resend.status = [() => 'draft']
    makeMailer().flush()
    await time.pass(3 * SECOND)
    expect(resend.whats).toEqual(['create 1', 'send b1', 'status b1', 'send b1'])
    expect(told).toEqual(['refused 1'])
    await time.pass(MINUTE)
    expect(told).toEqual(['refused 1', 'sent 1'])
  })

  test('a draft whose status is refused after its send was', async () => {
    write()
    resend.send = [refused(401)]
    resend.status = [refused(401)]
    makeMailer().flush()
    await time.pass(3 * SECOND)
    expect(told).toEqual(['refused 1'])
  })

  test('each email counts for itself', async () => {
    write()
    write()
    resend.create = [refused(401)]
    makeMailer().flush()
    await time.pass(0)
    expect(told).toEqual([])
    await time.pass(2 * SECOND)
    expect(told).toEqual(['refused 1', 'refused 2'])
  })

  test('a canceled broadcast and an email that was never tried say so', async () => {
    write()
    resend.send = [lost]
    resend.status = [() => 'canceled']
    makeMailer().flush()
    await time.pass(MINUTE)
    write({ createdAt: START - 30 * MINUTE })
    await makeMailer().flush()
    expect(told).toEqual(['failed 1', 'failed 2'])
    expect(answers).toEqual(['the broadcast was canceled', 'none since the start'])
  })

  test('without onRefused it works the same', async () => {
    write()
    resend.create = [refused(401), refused(401), () => {}]
    makeMailer({ onRefused: undefined }).flush()
    await time.pass(MINUTE)
    expect(told).toEqual(['sent 1'])
  })
})

describe('after a restart', () => {
  test('a drafted email is checked before anything is sent', async () => {
    write()
    store.updateEmail(1, { state: 'drafted', broadcastId: 'b7', attempts: 1 })
    resend.status = [() => 'draft']
    makeMailer().flush()
    await time.pass(MINUTE)
    // Not at once: its send may have been under way when the process ended.
    expect(resend.calls).toEqual([{ at: 13, what: 'status b7' }, { at: 13, what: 'send b7' }])
    expect(row()).toMatchObject({ state: 'sent', broadcastId: 'b7', attempts: 2 })
  })

  test('a drafted email that went out is not sent again', async () => {
    write()
    store.updateEmail(1, { state: 'drafted', broadcastId: 'b7' })
    makeMailer().flush()
    await time.pass(MINUTE)
    expect(resend.whats).toEqual(['status b7'])
    expect(told).toEqual(['sent 1'])
  })

  test('a send that was under way when the process was killed is not sent again', async () => {
    write()
    // Resend carries it out 8 seconds after it was asked.
    resend.send = [() => new Promise<void>(() => {})]
    resend.status = [() => time.elapsed() < 8 * SECOND ? 'draft' : 'queued']
    makeMailer().flush()
    mailers = []
    await time.pass(2 * SECOND)
    makeMailer().flush()
    await time.pass(MINUTE)
    expect(resend.whats).toEqual(['create 1', 'send b1', 'status b1'])
    expect(told).toEqual(['sent 1'])
  })

  test('an email that was never tried goes before those from before the restart', async () => {
    write()
    store.updateEmail(1, { attempts: 3 })
    write()
    makeMailer().flush()
    await time.pass(MINUTE)
    expect(resend.whats).toEqual(['create 2', 'send b1', 'create 1', 'send b2'])
  })

  test('the waits start again, but the 30 minutes do not', async () => {
    write()
    resend.create = [lost]
    const first = makeMailer()
    first.flush()
    await time.pass(20 * MINUTE)
    await first.stop()
    resend.calls = []
    makeMailer().flush()
    await time.pass(23 * SECOND)
    expect(resend.times.map(at => at - 20 * 60)).toEqual([0, 2, 7, 22])
    await time.pass(10 * MINUTE - 23 * SECOND)
    expect(told).toEqual(['failed 1'])
  })

  test('an email from long ago is not sent any more', async () => {
    write({ createdAt: START - 30 * MINUTE })
    await makeMailer().flush()
    expect(resend.calls).toEqual([])
    expect(told).toEqual(['failed 1'])
  })
})

describe('several emails', () => {
  test('two flush calls at once send one email', async () => {
    write()
    resend.create = [slow(1, () => {})]
    const mailer = makeMailer()
    const flushed = mailer.flush()
    expect(mailer.flush()).toBe(flushed)
    await time.pass(500)
    expect(mailer.flush()).toBe(flushed)
    await time.pass(MINUTE)
    await flushed
    expect(resend.whats).toEqual(['create 1', 'send b1'])
  })

  test('go out oldest first, one at a time', async () => {
    write({ createdAt: START - 1 })
    write({ createdAt: START - 2 })
    write({ createdAt: START - 1 })
    resend.create = [slow(1, () => {})]
    makeMailer().flush()
    await time.pass(MINUTE)
    expect(resend.whats).toEqual(['create 2', 'send b1', 'create 1', 'send b2', 'create 3', 'send b3'])
  })

  test('one that keeps failing does not hold up another', async () => {
    write()
    write()
    resend.create = [lost, () => {}, lost]
    makeMailer().flush()
    await time.pass(MINUTE)
    expect(resend.calls.slice(0, 5)).toEqual([
      { at: 0, what: 'create 1' }, { at: 0, what: 'create 2' }, { at: 0, what: 'send b2' }, { at: 2, what: 'create 1' }, { at: 7, what: 'create 1' },
    ])
    expect(row(1).state).toBe('new')
  })

  test('one written while the others wait goes out at once', async () => {
    write()
    resend.create = [lost]
    const mailer = makeMailer()
    const flushed = mailer.flush()
    await time.pass(60 * SECOND)                          // the next try is at 112
    write()
    resend.create = [() => {}, lost]
    resend.calls = []
    expect(mailer.flush()).toBe(flushed)
    await time.pass(0)
    expect(resend.calls).toEqual([{ at: 60, what: 'create 2' }, { at: 60, what: 'send b6' }])
    // The first one keeps its own time.
    await time.pass(60 * SECOND)
    expect(resend.times.slice(2)).toEqual([112])
  })

  test('a new one waits only for the try under way, not for older ones that are due again', async () => {
    for (let i = 0; i < 4; i++) write()
    resend.create = [slow(10, lost)]
    const mailer = makeMailer()
    mailer.flush()
    await time.pass(45.1 * SECOND)                        // 2, 3 and 4 are due again, and 1 is being tried
    write()
    mailer.flush()
    await time.pass(30 * SECOND)
    expect(resend.calls.slice(0, 8)).toEqual([1, 2, 3, 4, 1, 5, 2, 3].map((id, i) => ({ at: 10 * i, what: `create ${id}` })))
  })

  test('one written just as a flush ends is not missed', async () => {
    for (let turns = 0; turns < 20; turns++) {
      const mailer = makeMailer()
      write()
      mailer.flush()
      let turn = 0
      const later = (): unknown => turn++ < turns ? Promise.resolve().then(later) : (write(), mailer.flush())
      resend.onSend = () => { resend.onSend = () => {}; later() }
      await time.pass(0)
      expect(store.unsentEmails()).toEqual([])
    }
  })

  test('flush ends when nothing is left, and can start again', async () => {
    const mailer = makeMailer()
    await mailer.flush()
    write()
    await mailer.flush()
    write()
    await mailer.flush()
    expect(resend.whats).toEqual(['create 1', 'send b1', 'create 2', 'send b2'])
    expect(time.waiting).toBe(0)
    expect(mailer['turns'].size).toBe(0)
  })
})

describe('stop', () => {
  test('ends a sleeping flush, and nothing is asked afterwards', async () => {
    write()
    resend.create = [lost]
    const mailer = makeMailer()
    const flushed = mailer.flush()
    await time.pass(60 * SECOND)
    const { length } = resend.calls
    await mailer.stop()
    await flushed
    expect(time.waiting).toBe(0)
    await mailer.flush()
    await time.pass(60 * MINUTE)
    expect(resend.calls).toHaveLength(length)
    expect(store.unsentEmails()).toMatchObject([{ state: 'new' }])
    expect(told).toEqual([])
  })

  test('during create: waits for it, saves the draft and does not send', async () => {
    write()
    resend.create = [slow(4, () => {})]
    const mailer = makeMailer()
    mailer.flush()
    await time.pass(SECOND)
    let stopped = false
    mailer.stop().then(() => { stopped = true })
    await time.pass(2 * SECOND)
    expect(stopped).toBe(false)
    await time.pass(SECOND)
    expect(stopped).toBe(true)
    expect(resend.whats).toEqual(['create 1'])
    expect(store.unsentEmails()).toMatchObject([{ state: 'drafted', broadcastId: 'b1' }])
  })

  test('during a look at the status: does not send', async () => {
    write()
    store.updateEmail(1, { state: 'drafted', broadcastId: 'b7' })
    resend.status = [slow(4, () => 'draft')]
    const mailer = makeMailer()
    mailer.flush()
    await time.pass(15 * SECOND)
    mailer.stop()
    await time.pass(MINUTE)
    expect(resend.whats).toEqual(['status b7'])
    expect(store.unsentEmails()).toMatchObject([{ state: 'drafted', broadcastId: 'b7' }])
  })

  test('during send: its answer is saved', async () => {
    write()
    resend.send = [slow(4, () => {})]
    const mailer = makeMailer()
    mailer.flush()
    await time.pass(SECOND)
    mailer.stop()
    await time.pass(MINUTE)
    expect(row().state).toBe('sent')
    expect(told).toEqual(['sent 1'])
  })

  test('without a flush, and twice', async () => {
    const mailer = makeMailer()
    await mailer.stop()
    await mailer.stop()
  })
})

describe('trouble around it', () => {
  test.each([
    ['throw', () => { throw new Error('made up') }],
    ['reject', () => Promise.reject(new Error('made up'))],
  ])('callbacks that %s change nothing', async (_name, callback) => {
    write()
    write({ createdAt: START - 30 * MINUTE })
    write()
    await makeMailer({ onSent: callback, onFailed: callback }).flush()
    await time.pass(0)
    expect([row(1), row(2), row(3)].map(email => email.state)).toEqual(['sent', 'failed', 'sent'])
    expect(logged.map(([event]) => event)).toEqual(['mail callback failing', 'mail callback failing', 'mail callback failing'])
  })

  test('nor does an onRefused that throws', async () => {
    write()
    resend.create = [refused(401), refused(401), () => {}]
    makeMailer({ onRefused: () => { throw new Error('made up') } }).flush()
    await time.pass(MINUTE)
    expect(told).toEqual(['sent 1'])
    expect(logged.map(([event]) => event)).toContain('mail callback failing')
  })

  test('a callback that takes long holds nothing up', async () => {
    write()
    write()
    await makeMailer({ onSent: () => new Promise<void>(() => {}) }).flush()
    expect(resend.whats).toEqual(['create 1', 'send b1', 'create 2', 'send b2'])
  })

  test('the callback gets the email as it ended', async () => {
    write()
    let email: EmailRow | undefined
    await makeMailer({ onSent: e => { email = e } }).flush()
    expect(email).toEqual({ ...row() })
  })

  test('without onSent and log it works the same', async () => {
    write()
    resend.create = [lost, () => {}]
    makeMailer({ onSent: undefined, log: undefined }).flush()
    await time.pass(MINUTE)
    expect(row().state).toBe('sent')
  })

  test('a confirmed send is remembered when it can not be saved', async () => {
    write()
    let failures = 1
    breakStore(change => change.state === 'sent' && failures-- > 0)
    resend.status = [() => time.elapsed() < 4 * SECOND ? 'draft' : 'queued']
    makeMailer().flush()
    await time.pass(MINUTE)
    expect(resend.whats).toEqual(['create 1', 'send b1'])
    expect(row()).toMatchObject({ state: 'sent', sentAt: START, attempts: 1 })
    expect(told).toEqual(['sent 1'])
  })

  test.each([29, 45])('also when that takes %i minutes and the status can not be read', async minutes => {
    write()
    breakStore(change => change.state === 'sent' && time.elapsed() < minutes * MINUTE)
    resend.status = [lost]
    makeMailer().flush()
    await time.pass(50 * MINUTE)
    expect(resend.whats).toEqual(['create 1', 'send b1'])
    expect(row()).toMatchObject({ state: 'sent', sentAt: START })
    expect(told).toEqual(['sent 1'])
  })

  test('a status that means it went out is remembered too', async () => {
    write()
    breakStore(change => change.state === 'sent' && time.elapsed() < 10 * MINUTE)
    resend.send = [lost]
    resend.status = [() => 'queued', () => 'draft']
    makeMailer().flush()
    await time.pass(20 * MINUTE)
    expect(resend.whats).toEqual(['create 1', 'send b1', 'status b1'])
    expect(row()).toMatchObject({ state: 'sent', sentAt: START + 3 * SECOND })
    expect(told).toEqual(['sent 1'])
  })

  test('a full disk ends in one notice, and nothing is sent', async () => {
    write()
    breakStore(() => time.elapsed() < 44 * MINUTE)
    makeMailer().flush()
    await time.pass(30 * MINUTE - 1)
    expect(told).toEqual([])
    await time.pass(1)
    expect(told).toEqual(['failed 1'])
    await time.pass(20 * MINUTE)
    expect(told).toEqual(['failed 1'])
    expect(row()).toMatchObject({ state: 'failed', sentAt: null })
    expect(resend.whats).toEqual(['create 1'])
  })

  test('a draft that can not be saved is not sent until it is, and no second one is made', async () => {
    write()
    let failures = 2
    breakStore(change => change.state === 'drafted' && failures-- > 0)
    makeMailer().flush()
    await time.pass(MINUTE)
    expect(resend.calls).toEqual([{ at: 0, what: 'create 1' }, { at: 7, what: 'send b1' }])
    expect(row()).toMatchObject({ state: 'sent', broadcastId: 'b1' })
  })

  test('a try that can not be counted is made all the same', async () => {
    write()
    store.updateEmail(1, { state: 'drafted', broadcastId: 'b7' })
    breakStore(change => 'attempts' in change)
    resend.status = [() => 'draft']
    makeMailer().flush()
    await time.pass(MINUTE)
    expect(resend.whats).toEqual(['status b7', 'send b7'])
    expect(told).toEqual(['sent 1'])
  })

  test('when the store can not be read, it looks again', async () => {
    write()
    const { unsentEmails } = store
    let failures = 2
    store.unsentEmails = () => {
      if (failures-- > 0) throw new Error('disk full')
      return unsentEmails.call(store)
    }
    makeMailer().flush()
    await time.pass(MINUTE)
    expect(told).toEqual(['sent 1'])
    expect(resend.times).toEqual([10, 10])
  })

  test('a sleep that rejects ends nothing for good', async () => {
    write()
    resend.create = [lost, () => {}]
    const mailer = makeMailer({ sleep: () => Promise.reject(new Error('made up')) })
    await mailer.flush()
    expect(logged.map(([event]) => event)).toEqual(['email not sent yet', 'mailer failing'])
    await time.pass(2 * SECOND)
    await mailer.flush()
    expect(told).toEqual(['sent 1'])
  })

  test('a sleep that rejects when it is ended is as good as any', async () => {
    write()
    resend.create = [lost, () => {}]
    const sleep = (ms: number, signal: AbortSignal) => new Promise<void>((resolve, reject) => {
      const cancel = time.after(ms, resolve)
      signal.addEventListener('abort', () => { cancel(); reject(signal.reason) })
    })
    const mailer = makeMailer({ sleep })
    mailer.flush()
    await time.pass(SECOND)
    write()
    mailer.flush()
    await time.pass(SECOND)
    expect(resend.times).toEqual([0, 1, 1, 2, 2])
    expect(told).toEqual(['sent 2', 'sent 1'])
  })

  test('each failed try is logged, without the address or the text', async () => {
    write()
    resend.create = [refused(401), () => {}]
    makeMailer().flush()
    await time.pass(MINUTE)
    expect(logged).toEqual([['email not sent yet', { email: 1, error: expect.any(ResendError) }]])
  })
})

describe('log mode', () => {
  test('prints the subject and marks the email sent', async () => {
    write()
    await makeMailer({ settings: LOG }).flush()
    expect(resend.calls).toEqual([])
    expect(logged).toEqual([['email printed, not sent', { subject: 'a subject' }]])
    expect(row()).toMatchObject({ state: 'sent', broadcastId: null, sentAt: START, attempts: 1 })
    expect(told).toEqual(['sent 1'])
  })

  test('has no age limit, and asks Resend nothing about a draft either', async () => {
    write({ createdAt: START - 60 * MINUTE })
    store.updateEmail(write(), { state: 'drafted', broadcastId: 'b7' })
    store.updateEmail(write({ createdAt: START - 60 * MINUTE }), { state: 'drafted', broadcastId: 'b8' })
    makeMailer({ settings: LOG }).flush()
    await time.pass(MINUTE)
    expect(resend.calls).toEqual([])
    expect(logged).toHaveLength(3)
    expect(told).toEqual(['sent 1', 'sent 3', 'sent 2'])
  })

  test('also without a Resend, and without a log', async () => {
    write()
    await makeMailer({ resend: null, log: undefined }).flush()
    expect(row().state).toBe('sent')
  })
})

test('its own sleep leaves no timer behind', async () => {
  vi.useFakeTimers({ now: START })
  try {
    const clock = { now: () => Date.now() }
    write()
    resend.create = [lost]
    const mailer = makeMailer({ clock, sleep: undefined, elapsed: undefined })
    const flushed = mailer.flush()
    await vi.advanceTimersByTimeAsync(60 * SECOND)
    expect(resend.calls).toHaveLength(5)
    expect(vi.getTimerCount()).toBe(1)
    for (let i = 0; i < 5; i++) {
      mailer.flush()
      await vi.advanceTimersByTimeAsync(0)
      expect(vi.getTimerCount()).toBe(1)
    }
    await vi.advanceTimersByTimeAsync(52 * SECOND)
    expect(resend.calls).toHaveLength(6)
    await mailer.stop()
    await flushed
    expect(vi.getTimerCount()).toBe(0)
  } finally {
    vi.useRealTimers()
  }
})

// Anything Resend, the store and the machine's clock can do, and a restart at any moment

test('600 random runs with lost answers and restarts send nothing twice', async () => {
  const random = mulberry32(20261222)
  const below = (n: number) => Math.floor(random() * n)
  const chance = (percent: number) => below(100) < percent
  const pick = <T>(from: readonly T[]): T => from[below(from.length)]!
  const seen = new Set<string>()
  const wrong: object[] = []

  for (let run = 0; run < 600; run++) {
    time = new Time()
    store = new Store(':memory:')
    const trouble = pick([0, 20, 60, 95, 100])            // how many requests of 100 go wrong
    let badWrites = 0                                     // and how many writes
    breakStore(() => {
      const fails = chance(badWrites)
      if (fails) seen.add('write failed')
      return fails
    })
    const broadcasts = new Map<string, { email: number; sends: number; shownAt: number; canceled: boolean }>()

    // One start of the service. Once it's dead, its answers and timers reach nobody.
    const startService = () => {
      const service = { alive: true, stopping: false, sending: false, told: [] as number[] }
      const startedAt = time.at
      badWrites = pick([0, 0, 30, 100])
      // Resend acts within ten seconds, or not at all. After a 4xx it does nothing more, but it may after a lost answer or a 5xx.
      const request = <T>(what: string, act: () => T) => new Promise<T>((resolve, reject) => {
        if (service.stopping) wrong.push({ run, what, why: 'a request after stop' })
        const fate = chance(trouble) ? pick(['lost before', 'lost after', 'refused', 'error after'] as const) : 'answered'
        seen.add(`${what} ${fate}`)
        if (what === 'send') service.sending = true
        const status = fate.startsWith('lost') ? null : pick([401, 429, 500, 503])
        const mayActLater = fate !== 'answered' && (status === null || status >= 500)
        const actsIn = mayActLater ? pick([below(100), below(10 * SECOND), 10 * SECOND - 1]) : below(pick([100, SECOND, 10 * SECOND]))
        const answersIn = Math.min((mayActLater ? 0 : actsIn) + below(pick([100, 100, SECOND, 10 * SECOND])), 10 * SECOND)
        let value: T
        if (fate !== 'lost before' && fate !== 'refused') time.after(actsIn, () => { value = act() })
        time.after(answersIn, () => {
          if (!service.alive) return
          if (fate === 'answered') resolve(value)
          else reject(new ResendError(status, fate))
        })
      })
      const tell = (e: EmailRow) => {
        if (service.told.includes(e.id)) wrong.push({ run, id: e.id, why: 'told twice' })
        service.told.push(e.id)
      }
      const mailer = new Mailer({
        store, clock: time, settings: SETTINGS, onSent: tell, onFailed: tell, elapsed: () => time.at - startedAt,
        sleep: (ms, signal) => new Promise(resolve => {
          const cancel = time.after(ms, () => { if (service.alive) resolve() })
          signal.addEventListener('abort', () => { cancel(); resolve() })
        }),
        resend: {
          createBroadcast: ({ name }) => request('create', () => {
            const id = `b${broadcasts.size + 1}`
            broadcasts.set(id, { email: Number(name.slice('alert '.length)), sends: 0, shownAt: Infinity, canceled: false })
            return id
          }),
          // A second send goes out again here. The real Resend may refuse it, but its documentation doesn't say so.
          sendBroadcast: id => request('send', () => {
            const broadcast = broadcasts.get(id)!
            broadcast.sends++
            broadcast.shownAt = Math.min(broadcast.shownAt, time.at + pick([below(3 * SECOND), 3 * SECOND - 1]))
            broadcast.canceled ||= chance(3)
          }),
          broadcastStatus: id => request('status', () => {
            const { shownAt, canceled } = broadcasts.get(id)!
            return time.at < shownAt ? 'draft' : canceled ? 'canceled' : pick(['queued', 'scheduled', 'sent'] as const)
          }),
        } as Partial<Resend> as Resend,
      })
      mailer.flush()
      return { service, mailer }
    }

    let current: ReturnType<typeof startService> | undefined
    for (let i = below(3); i >= 0; i--) {
      time.after(below(chance(70) ? 10 * SECOND : 5 * MINUTE), () => {
        write()
        current?.mailer.flush()
      })
    }
    for (let i = below(6); i > 0; i--) {
      time.after(below(chance(70) ? 30 * SECOND : 30 * MINUTE), () => {
        time.setClock(pick([-60 * MINUTE, -5 * SECOND, 5 * SECOND, 31 * MINUTE]))
        current?.mailer.flush()
      })
    }
    for (let restarts = below(8); restarts > 0; restarts--) {
      current = startService()
      const { service, mailer } = current
      // Half of the ends wait for a send, and come while it may be under way.
      if (chance(50)) {
        await time.pass(5 * MINUTE, () => service.sending)
        await time.pass(below(pick([100, 3 * SECOND])))
      } else await time.pass(below(chance(70) ? 6 * SECOND : 10 * MINUTE))
      const end = pick(['crash', 'stop', 'stop that is not waited for'])
      if (end !== 'crash') {
        const stopped = mailer.stop()
        service.stopping = true
        await time.pass(end === 'stop' ? 10 * SECOND : below(5 * SECOND))
        if (end === 'stop') await stopped
      }
      service.alive = false
      current = undefined
      await time.pass(chance(50) ? 0 : below(20 * SECOND))
    }
    current = startService()
    await time.pass(60 * MINUTE)
    // Whatever the store did, everyone has heard how each email ended by now.
    for (const { id } of store.unsentEmails()) if (!current.service.told.includes(id)) wrong.push({ run, id, why: 'nobody was told' })
    badWrites = 0
    await time.pass(MINUTE)
    await current.mailer.flush()

    if (store.unsentEmails().length || time.waiting) wrong.push({ run, why: 'not finished' })
    for (const [id, { sends }] of broadcasts) if (sends > 1) wrong.push({ run, id, why: 'sent twice' })
    for (const { id, state } of (store as any).db.prepare('SELECT id, state FROM emails').all() as EmailRow[]) {
      const went = [...broadcasts.values()].filter(b => b.email === id && b.sends > 0).length
      if (went > 1) wrong.push({ run, id, why: 'two sent broadcasts' })
      if (state === 'sent' && !went) wrong.push({ run, id, why: 'never went out' })
      seen.add(state)
    }
  }
  expect(wrong).toEqual([])
  // The runs reached every way a request and an email can end.
  const fates = ['answered', 'error after', 'lost after', 'lost before', 'refused']
  expect([...seen].sort()).toEqual([
    ...fates.map(fate => `create ${fate}`), 'failed', ...fates.map(fate => `send ${fate}`), 'sent', ...fates.map(fate => `status ${fate}`),
    'write failed',
  ])
}, 120_000)

// A small seeded generator, so that a failing run can be repeated.
function mulberry32(seed: number): () => number {
  return () => {
    seed = (seed + 0x6D2B79F5) | 0
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}
