import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { HOUR, MINUTE, systemClock } from '../src/clock.ts'
import { ResendError } from '../src/resend.ts'
import { cleanEmail, CONFIRMATIONS_PER_DAY, LINK_HOURS, Signup } from '../src/signup.ts'
import { Store } from '../src/store.ts'

const NOW = Date.parse('2026-12-22T12:00:00Z')
type Mail = { to: string; subject: string; html?: string; text: string; key: string }

let store: Store, mails: Mail[], added: string[], owner: string[], logged: string[], full: boolean, open: boolean
let has: (email: string) => Promise<boolean>
let sendEmail: (mail: Mail) => Promise<void>, add: (email: string) => Promise<void>

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(NOW)
  store = new Store(':memory:')
  mails = []; added = []; owner = []; logged = []; full = false; open = true
  sendEmail = async () => {}
  add = async () => {}
  has = async () => false
})
afterEach(() => {
  store.close()
  vi.useRealTimers()
})

const make = () => new Signup({
  store, clock: systemClock,
  settings: { publicUrl: 'https://alert.example.com', mailFrom: 'Alert <alert@example.com>', get signupOpen() { return open } },
  resend: { sendEmail: async (mail, key) => { mails.push({ ...mail, key }); await sendEmail({ ...mail, key }) } },
  subscribers: { isFull: async () => full, has: email => has(email), add: async email => { added.push(email); await add(email) } },
  notifyOwner: key => { owner.push(key) },
  log: (event, fields) => { logged.push(JSON.stringify({ event, ...fields })) },
})
const wait = (ms: number) => vi.advanceTimersByTimeAsync(ms)
const tokenIn = ({ text }: Mail) => /\?t=([\w-]+)/.exec(text)![1]!
const rows = () => (store as any).all('SELECT * FROM pending').map((row: object) => ({ ...row }))

test('a request stores a hash and emails the link', async () => {
  const signup = make()
  expect(await signup.request('a@example.com')).toBe('sent')
  expect(mails).toHaveLength(1)
  expect(mails[0]).toMatchObject({ to: 'a@example.com', from: 'Alert <alert@example.com>', subject: 'אישור הרשמה להתראה' })
  const token = tokenIn(mails[0]!)
  expect(token).toHaveLength(43)
  expect(mails[0]!.html).toContain(`https://alert.example.com/confirm?t=${token}`)
  expect(rows()).toMatchObject([{ email: 'a@example.com', createdAt: NOW, confirmedAt: null }])
  expect(JSON.stringify(rows())).not.toContain(token)
  expect(mails[0]!.key).toBe(`confirm/${rows()[0].tokenHash}`)
})

test('an address on the list is told so and gets no email, also when the list is full', async () => {
  has = async email => email === 'a@example.com'
  expect(await make().request('a@example.com')).toBe('already')
  full = true
  expect(await make().request('a@example.com')).toBe('already')
  expect([mails, rows(), owner]).toEqual([[], [], []])
})

test('when the list cannot be read the link is sent, and the log holds no address', async () => {
  has = async () => { throw new Error('about a@example.com') }
  expect(await make().request('a@example.com')).toBe('sent')
  expect(mails).toHaveLength(1)
  expect(logged).toEqual(['{"event":"address not looked up","error":"unknown"}'])
})

test('a slow look at the list holds a visitor up for 3 seconds at most', async () => {
  has = () => new Promise(() => {})
  const answer = make().request('a@example.com')
  await wait(3000)
  expect(await answer).toBe('sent')
})

test('the answer comes before the email is sent', async () => {
  sendEmail = () => new Promise(() => {})
  expect(await make().request('a@example.com')).toBe('sent')
})

test('the email is tried three times, with one key', async () => {
  sendEmail = async () => { throw new ResendError(500, 'could not send the email: HTTP 500') }
  await make().request('a@example.com')
  await wait(2000)
  expect(mails).toHaveLength(2)
  await wait(MINUTE)
  expect(mails).toHaveLength(3)
  expect(new Set(mails.map(mail => mail.key)).size).toBe(1)
  expect(logged).toEqual(['{"event":"confirmation not sent","error":"could not send the email: HTTP 500"}'])
})

test('a clear refusal is not tried again', async () => {
  sendEmail = async () => { throw new ResendError(422, 'could not send the email: HTTP 422') }
  await make().request('a@example.com')
  await wait(MINUTE)
  expect(mails).toHaveLength(1)
})

test('opening the link subscribes nobody', async () => {
  const signup = make()
  await signup.request('a@example.com')
  const token = tokenIn(mails[0]!)
  for (let i = 0; i < 3; i++) expect(signup.linkIsGood(token)).toBe(true)
  expect(added).toEqual([])
})

test('confirming adds the address and erases it here, also for its other links', async () => {
  const signup = make()
  await signup.request('a@example.com')
  await signup.request('A@example.com')
  expect(await signup.confirm(tokenIn(mails[0]!))).toBe('ok')
  expect(added).toEqual(['a@example.com'])
  expect(rows()).toMatchObject([{ email: null, confirmedAt: NOW }, { email: null, confirmedAt: NOW }])
  expect(await signup.confirm(tokenIn(mails[1]!))).toBe('ok')
  expect(added).toHaveLength(1)
})

test('confirming again, or twice at once, says ok and adds nobody twice', async () => {
  let finish = () => {}
  add = () => new Promise(resolve => { finish = resolve })
  const signup = make()
  await signup.request('a@example.com')
  const token = tokenIn(mails[0]!)
  const both = Promise.all([signup.confirm(token), signup.confirm(token)])
  await wait(10)
  finish()
  expect(await both).toEqual(['ok', 'ok'])
  await wait(47 * HOUR)
  expect(await signup.confirm(token)).toBe('ok')
  expect(added).toHaveLength(1)
})

test('a link is good at 47 h 59 min and bad at 48 h', async () => {
  const signup = make()
  await signup.request('a@example.com')
  const token = tokenIn(mails[0]!)
  await wait(LINK_HOURS * HOUR - MINUTE)
  expect(signup.linkIsGood(token)).toBe(true)
  await wait(MINUTE)
  expect(signup.linkIsGood(token)).toBe(false)
  expect(await signup.confirm(token)).toBe('badLink')
})

test.each(['', 'x', 'x'.repeat(43), `${'x'.repeat(43)}\n`])('the token %j is no link', async token => {
  expect(make().linkIsGood(token)).toBe(false)
  expect(await make().confirm(token)).toBe('badLink')
})

test('Resend failing keeps the link good', async () => {
  const signup = make()
  await signup.request('a@example.com')
  const token = tokenIn(mails[0]!)
  add = async () => { throw new Error('about a@example.com') }
  expect(await signup.confirm(token)).toBe('tryAgain')
  expect(logged.join()).not.toContain('a@example.com')
  add = async () => {}
  expect(await signup.confirm(token)).toBe('ok')
})

test('a slow Resend gets an answer in time, and the work goes on', async () => {
  let finish = () => {}
  add = () => new Promise(resolve => { finish = resolve })
  const signup = make()
  await signup.request('a@example.com')
  const token = tokenIn(mails[0]!)
  const answer = signup.confirm(token)
  await wait(6000)
  expect(await answer).toBe('tryAgain')
  finish()
  await wait(1)
  expect(await signup.confirm(token)).toBe('ok')
  expect(added).toHaveLength(1)
})

test('the list filling up before confirming gives full, and nobody can ask to join', async () => {
  const signup = make()
  await signup.request('a@example.com')
  full = true
  expect(await signup.confirm(tokenIn(mails[0]!))).toBe('full')
  expect(await signup.request('b@example.com')).toBe('full')
  expect([added, mails.length]).toEqual([[], 1])
  expect(owner).toEqual(['list-full', 'list-full'])
})

test('one more than the daily number of a UTC day gives busy, also after a restart', async () => {
  for (let i = 0; i < CONFIRMATIONS_PER_DAY; i++) expect(await make().request(`p${i}@example.com`)).toBe('sent')
  expect(await make().request('late@example.com')).toBe('busy')
  expect(mails).toHaveLength(CONFIRMATIONS_PER_DAY)
  expect(owner).toEqual(['confirmations-cap'])
  vi.setSystemTime(Date.parse('2026-12-23T00:00:00Z'))
  expect(await make().request('late@example.com')).toBe('sent')
})

test('a fourth email to one address in 24 h is not sent, with the same answer', async () => {
  const signup = make()
  for (const email of ['a@example.com', 'A@example.com', 'a@example.com', 'a@example.com']) expect(await signup.request(email)).toBe('sent')
  expect(mails).toHaveLength(3)
  await wait(24 * HOUR)
  await signup.request('a@example.com')
  expect(mails).toHaveLength(4)
})

test('closed sign-up sends nothing and adds nobody', async () => {
  const signup = make()
  await signup.request('a@example.com')
  open = false
  expect(await signup.request('b@example.com')).toBe('busy')
  expect(await signup.confirm(tokenIn(mails[0]!))).toBe('tryAgain')
  expect([mails.length, added]).toEqual([1, []])
})

test('cleanUp deletes everything 48 h old', async () => {
  const signup = make()
  await signup.request('a@example.com')
  await signup.confirm(tokenIn(mails[0]!))
  await wait(HOUR)
  await signup.request('b@example.com')
  await wait(47 * HOUR)
  signup.cleanUp()
  expect(rows()).toMatchObject([{ email: 'b@example.com' }])
})

describe('cleanEmail', () => {
  test.each([
    ['  a@B.CO ', 'a@b.co'], ['First.Last+x@sub.example.co.il', 'First.Last+x@sub.example.co.il'], ['\u200fa@b.co\u200e', 'a@b.co'],
    ["o'neil@xn--4dbrk0ce.xn--4dbrk0ce", "o'neil@xn--4dbrk0ce.xn--4dbrk0ce"],
  ])('takes %j', (raw, clean) => { expect(cleanEmail(raw)).toBe(clean) })

  test.each([
    'a@b', 'a b@c.co', 'a@b.co,c@d.co', 'a@b.co\nBcc: x@y.co', '', '@b.co', 'a@', 'a@@b.co', '.a@b.co', 'a..b@c.co', 'a@-b.co', 'a@b..co',
    'Name <a@b.co>', '"a"@b.co', 'a@1.2.3.4', 'א@b.co', `${'a'.repeat(65)}@b.co`, `a@${'b.'.repeat(130)}co`,
  ])('refuses %j', raw => { expect(cleanEmail(raw)).toBeNull() })

  test('is quick with a hostile text', () => {
    const began = performance.now()
    for (const raw of [`${'a.'.repeat(2000)}@`, `a@${'a-'.repeat(2000)}`, '@'.repeat(4000)]) cleanEmail(raw)
    expect(performance.now() - began).toBeLessThan(1000)
  })
})
