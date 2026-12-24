import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { MINUTE, systemClock } from '../src/clock.ts'
import { MAX_CONTACTS, Subscribers } from '../src/subscribers.ts'

let used: number, calls: string[], people: { id: string; email: string; unsubscribed: boolean }[], down: boolean, segments: string[]

const resend = {
  contact: async (email: string) => people.find(one => one.email === email) ?? null,
  createContact: async (email: string, segment: string) => { calls.push(`create ${email} ${segment}`) },
  resubscribe: async (email: string) => { calls.push(`resubscribe ${email}`) },
  addToSegment: async (email: string, segment: string) => { calls.push(`add ${email} ${segment}`) },
  removeContact: async (id: string) => { calls.push(`remove ${id}`) },
  contactsIn: async (segment: string, after: string | null) => {
    calls.push(`list ${segment}`)
    const from = after === null ? 0 : people.findIndex(one => one.id === after) + 1
    return { contacts: people.slice(from, from + 100), more: from + 100 < people.length }
  },
  segmentsOf: async (id: string) => { calls.push(`segments ${id}`); return segments },
  contactsUsed: async () => {
    calls.push('count')
    if (down) throw new Error('down')
    return used
  },
}
const make = () => new Subscribers({ resend, segmentId: 'seg', ownerEmail: 'Owner@example.com', clock: systemClock })

beforeEach(() => {
  vi.useFakeTimers()
  used = 1; calls = []; people = []; down = false; segments = ['seg']
})
afterEach(() => { vi.useRealTimers() })

test('a new address is created in the public segment', async () => {
  await make().add('a@example.com')
  expect(calls).toEqual(['create a@example.com seg'])
})

test('an address that unsubscribed is put in the segment and subscribed again', async () => {
  people = [{ id: '1', email: 'a@example.com', unsubscribed: true }]
  await make().add('a@example.com')
  expect(calls).toEqual(['add a@example.com seg', 'resubscribe a@example.com'])
})

test('an address already subscribed is left subscribed', async () => {
  people = [{ id: '1', email: 'a@example.com', unsubscribed: false }]
  await make().add('a@example.com')
  expect(calls).toEqual(['add a@example.com seg'])
})

test('only who is in the public segment, and did not unsubscribe, is on the list', async () => {
  expect(await make().has('a@example.com')).toBe(false)
  people = [{ id: '1', email: 'a@example.com', unsubscribed: true }]
  expect(await make().has('a@example.com')).toBe(false)
  people[0]!.unsubscribed = false
  expect(await make().has('a@example.com')).toBe(true)
  segments = ['other']
  expect(await make().has('a@example.com')).toBe(false)
  expect(calls).toEqual(['segments 1', 'segments 1'])
})

test('full at the limit, open one below it, and the limit is under what stops all alerts', async () => {
  expect(MAX_CONTACTS).toBeLessThan(1000)
  used = MAX_CONTACTS - 1
  expect(await make().isFull()).toBe(false)
  used = MAX_CONTACTS
  expect(await make().isFull()).toBe(true)
})

test('each new one counts at once, before the next count', async () => {
  used = MAX_CONTACTS - 1
  const list = make()
  expect(await list.isFull()).toBe(false)
  await list.add('a@example.com')
  expect(await list.isFull()).toBe(true)
  expect(calls.filter(call => call === 'count')).toHaveLength(1)
})

test('counts at most every 5 minutes, and an unreadable count means the last known one', async () => {
  used = MAX_CONTACTS
  const list = make()
  await list.isFull()
  await list.isFull()
  expect(calls).toEqual(['count'])
  down = true
  await vi.advanceTimersByTimeAsync(5 * MINUTE)
  expect(await list.isFull()).toBe(true)
  down = false; used = 3
  await vi.advanceTimersByTimeAsync(5 * MINUTE)
  await list.isFull()                                        // begins the count, and answers by the old one
  expect(await list.isFull()).toBe(false)
})

test('a Resend that does not answer holds a visitor up for 2 seconds at most', async () => {
  const list = new Subscribers({
    resend: { ...resend, contactsUsed: () => new Promise(() => {}) }, segmentId: 'seg', ownerEmail: '', clock: systemClock,
  })
  const answer = list.isFull()
  await vi.advanceTimersByTimeAsync(2000)
  expect(await answer).toBe(false)
})

test('tidy removes only those who unsubscribed, over several pages, and never the owner', async () => {
  people = Array.from({ length: 250 }, (_, i) => ({ id: `id${i}`, email: `p${i}@example.com`, unsubscribed: [3, 120, 249].includes(i) }))
  people[7] = { id: 'id7', email: 'owner@example.com', unsubscribed: true }
  expect(await make().tidy()).toBe(3)
  expect(calls).toEqual(['list seg', 'list seg', 'list seg', 'remove id3', 'remove id120', 'remove id249'])
})
