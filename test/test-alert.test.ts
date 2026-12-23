import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { expect, test } from 'vitest'
import { ResendError, type BroadcastStatus, type Resend } from '../src/resend.ts'
import { readSettings } from '../src/settings.ts'
import { sendTestAlert } from '../src/test-alert.ts'

const settings = readSettings({
  MAIL_MODE: 'resend', MAIL_FROM: 'Alert <alert@example.com>', OWNER_EMAIL: 'owner@example.com',
  RESEND_API_KEY: 're_test', RESEND_DOMAIN_ID: 'dom_1', RESEND_SEGMENT_ID: 'seg_1',
})

// `sizes` are what the segment's size is found to be, one for each look; the last one stays.
async function run({ sizes = [1], sends = [] as (Error | 'ok')[], create = undefined as Error | undefined } = {}) {
  const calls: string[] = [], drafts: Parameters<Resend['createBroadcast']>[0][] = [], lines: string[] = []
  let status: BroadcastStatus = 'draft', now = 0
  const resend: Partial<Resend> = {
    async segmentSize(id: string) {
      calls.push(`size ${id}`)
      return sizes.length > 1 ? sizes.shift()! : sizes[0]!
    },
    async createBroadcast(draft) {
      calls.push('create')
      if (create) throw create
      drafts.push(draft)
      return 'b1'
    },
    async sendBroadcast(id) {
      calls.push(`send ${id}`)
      const answer = sends.shift() ?? 'ok'
      if (answer !== 'ok') throw answer
      status = 'sent'
    },
    async broadcastStatus() {
      calls.push('status')
      return status
    },
  }
  const sent = await sendTestAlert({
    settings, resend: resend as Resend, clock: { now: () => Date.UTC(2026, 10, 30, 11, 49) },
    log: (event, fields) => lines.push(JSON.stringify({ event, ...fields })),
    elapsed: () => now,
    sleep: async ms => { now += ms },
  })
  return { sent, calls, drafts, printed: lines.join('\n') }
}

test('sends one broadcast to the owner\'s list', async () => {
  const { sent, calls, drafts, printed } = await run({ sizes: [2] })
  expect(sent).toBe(true)
  // The size is looked at again right before the send.
  expect(calls).toEqual(['size seg_1', 'create', 'size seg_1', 'send b1'])
  expect(drafts).toHaveLength(1)
  expect(drafts[0]).toMatchObject({
    name: 'test alert', segmentId: 'seg_1', from: settings.mailFrom, subject: '🔴 דיווח: 4 חמושים ליד גבול סוריה, כוחות הוקפצו',
  })
  expect(drafts[0]!.text).toContain('> "בדיקת מערכת"')
  expect(drafts[0]!.text).toContain('13:49 · קבינט מדיני ביטחוני')
  expect(drafts[0]!.html).toContain('"בדיקת מערכת"')
  expect(printed).toContain('test alert sent')
  expect(printed).toContain('"contacts":2')
  expect(printed).toContain(drafts[0]!.subject)
  expect(printed).not.toContain('@')
})

test('refuses a segment with more than two contacts, so strangers never get a test', async () => {
  const { sent, calls, printed } = await run({ sizes: [3] })
  expect(sent).toBe(false)
  expect(calls).toEqual(['size seg_1'])                      // not even a draft is left for that list
  expect(printed).toContain('more than 2 contacts')
  expect(printed).not.toContain('@')
})

test('sends nothing when the segment grows before the send', async () => {
  const { sent, calls, printed } = await run({ sizes: [1, 3] })
  expect(sent).toBe(false)
  expect(calls).toEqual(['size seg_1', 'create', 'size seg_1'])
  expect(printed).toContain('more than 2 contacts')
})

test('refuses an empty segment', async () => {
  const { sent, calls, printed } = await run({ sizes: [0] })
  expect(sent).toBe(false)
  expect(calls).toEqual(['size seg_1'])
  expect(printed).toContain('no contacts')
})

test('a refusal from Resend ends it at once', async () => {
  const refusal = new ResendError(401, 'could not create the broadcast: HTTP 401 validation_error')
  const { sent, calls, printed } = await run({ create: refusal })
  expect(sent).toBe(false)
  expect(calls).toEqual(['size seg_1', 'create'])
  expect(printed).toContain(refusal.message)
  expect(printed).not.toContain('may have been sent')
})

test('looks at the segment again before another try of the send', async () => {
  const lost = new ResendError(null, 'could not send the broadcast: no clear answer')
  const { sent, calls, printed } = await run({ sizes: [1, 1, 3], sends: [lost] })
  expect(sent).toBe(false)
  expect(calls.filter(call => call.startsWith('send'))).toHaveLength(1)
  expect(printed).toContain('more than 2 contacts')
  expect(printed).toContain('may have been sent')
})

test('gets through a lost answer as an alert does', async () => {
  const lost = new ResendError(null, 'could not send the broadcast: no clear answer')
  const { sent, calls } = await run({ sends: [lost] })
  expect(sent).toBe(true)
  expect(calls.filter(call => call.startsWith('send'))).toHaveLength(2)
})

test('in log mode it says so in one line and ends with an error', () => {
  const program = fileURLToPath(new URL('../src/test-alert.ts', import.meta.url))
  const { status, stdout } = spawnSync(process.execPath, [program], { env: { PATH: process.env.PATH }, encoding: 'utf8' })
  expect(status).toBe(1)
  expect(stdout.trim().split('\n')).toHaveLength(1)
  expect(JSON.parse(stdout)).toEqual({ time: expect.any(String), event: 'test alert not sent', reason: expect.stringContaining('MAIL_MODE') })
})
