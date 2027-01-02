import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { beforeEach, expect, test, vi } from 'vitest'
import { HOUR, MINUTE } from '../src/clock.ts'
import { applyAnswer, NAMED_REPEATS_MS, REPEATS_MS, settleClears, type EmailRequest, type Hit, type MemoryDeps } from '../src/events.ts'
import { Store, type AnswerRow, type Area, type By, type EngineName, type Kind, type Outcome, type Post, type When } from '../src/store.ts'

const START = Date.UTC(2026, 10, 30, 15, 0)
const BARS = { claude: 45, gemini: 60 }

let s: Store
let clock: number
let posts: number                 // how many were made, for their ids
let emails: EmailRequest[]
let asked: EngineName[]
let caps: number
let unavailable: Set<EngineName>
let channels: Record<string, string>   // of the sources that share one
let d: MemoryDeps

beforeEach(() => {
  s = new Store(':memory:')
  clock = START
  posts = 0
  emails = []
  asked = []
  caps = 0
  unavailable = new Set()
  channels = {}
  d = {
    store: s, now: () => clock, bar: engine => BARS[engine], available: engine => !unavailable.has(engine),
    askNow: engine => { asked.push(engine) }, onCap: () => { caps++ },
    channelOf: source => channels[source] ?? source,
    queueEmail: r => {
      s.insertEmail({ eventId: r.eventId, kind: r.kind, subject: r.title, html: '', text: '', createdAt: clock })
      emails.push(r)
    },
  }
})

const wait = (minutes: number) => { clock += minutes * MINUTE }

// Stores a post that is `age` minutes old.
function post(source: string, age = 0, text = `דיווח ${posts}`): Post {
  const p = { source, id: String(posts++), at: clock - age * MINUTE, text, url: `https://t.me/${source}/${posts}` }
  s.addPosts([{ post: p, queue: true }], clock)
  return p
}

const hit = (p: Post, kind: Kind, sure: number, change: Partial<Hit> = {}): Hit =>
  ({ post: p, kind, sure, event: null, like: null, planned: false, area: 'north', when: 'now', title: `כותרת ${p.id}`, official: false, ...change })

// One answer about the posts of these hits, and what was logged for each.
function say(by: By, ...hits: Hit[]): Outcome[] {
  applyAnswer(d, { by, askedAt: clock, posts: hits.map(h => h.post), hits })
  return hits.map(h => row(by, h.post).outcome)
}

// An answer that lists none of its posts.
const sayNothing = (by: By, ...about: Post[]) => applyAnswer(d, { by, askedAt: clock, posts: about, hits: [] })

const row = (by: By, p: Post): AnswerRow => s.answerFor(by, p)!
const open = () => s.openEvents(clock)
const kinds = () => emails.map(e => e.kind)

// An event with a first email, about a new post of source a.
function emailedEvent(area: Area = 'north'): number {
  const p = post('a')
  expect(say('claude', hit(p, 'new', 90, { area }))).toEqual(['email'])
  return row('claude', p).eventId!
}

const clear = (p: Post, change: Partial<Hit> = {}) => hit(p, 'cleared', 90, change)
const officialClear = (p: Post, change: Partial<Hit> = {}) => clear(p, { official: true, ...change })

// The first email

test('a sure engine sends alone', () => {
  const p = post('a')
  expect(say('claude', hit(p, 'new', 45))).toEqual(['email'])
  expect(emails).toStrictEqual([{ eventId: 1, kind: 'first', title: 'כותרת 0', post: p, firstEmailAt: null, by: ['claude'] }])
  expect(open()).toStrictEqual([{
    id: 1, title: 'כותרת 0', area: 'north', openedAt: START, lastRelatedAt: START, waiting: false, closed: false,
    firstEmailAt: START, clearedAt: null, secondKind: null,
  }])
})

test('a weak report waits', () => {
  const p = post('a')
  expect(say('claude', hit(p, 'new', 44))).toEqual(['waits_for_channel'])
  expect(say('gemini', hit(p, 'new', 59))).toEqual(['waits_for_channel'])
  expect(emails).toEqual([])
  expect(open()).toMatchObject([{ waiting: true, firstEmailAt: null }])
})

test('too weak does nothing', () => {
  const p = post('a')
  expect(say('claude', hit(p, 'new', 29))).toEqual(['below_bar'])
  expect(say('gemini', hit(p, 'new', 44))).toEqual(['below_bar'])
  expect(open()).toEqual([])
  expect(row('claude', p).eventId).toBeNull()
})

test('15 under the bar is weak, not too weak', () => {
  const p = post('a')
  expect(say('claude', hit(p, 'new', 30))).toEqual(['waits_for_channel'])
  expect(say('gemini', hit(p, 'new', 45))).toEqual(['waits_for_channel'])
})

// On 2 Jan 2027 nine emails went out about an operation that Israel had started in Iran, and about Iran's answer to it.
test.each(['claude', 'gemini'] as const)('what comes of a planned operation sends nothing, however sure %s is', by => {
  const p = post('a')
  expect(say(by, hit(p, 'new', 100, { area: 'whole_country', planned: true }))).toEqual(['planned'])
  expect(say(by, hit(post('b'), 'new', 100, { area: 'whole_country', planned: true, official: true }))).toEqual(['planned'])
  expect(emails).toEqual([])
  expect(open()).toEqual([])
  expect(row(by, p).eventId).toBeNull()
})

test('a planned report is no second channel for a weak one', () => {
  say('claude', hit(post('a'), 'new', 40))
  expect(say('claude', hit(post('b'), 'same', 44, { event: 'e1', planned: true }))).toEqual(['planned'])
  expect(emails).toEqual([])
})

test('a planned report sends no update about an alerted event', () => {
  emailedEvent()
  expect(say('claude', hit(post('b'), 'bigger', 90, { event: 'e1', official: true, planned: true }))).toEqual(['planned'])
  expect(kinds()).toEqual(['first'])
})

test('an infiltration during a planned operation sends', () => {
  say('claude', hit(post('a'), 'new', 100, { area: 'whole_country', planned: true }))
  wait(1)
  expect(say('claude', hit(post('b'), 'new', 45))).toEqual(['email'])
})

test.each(['מחבלים פלשו לאילת', 'כוחות חיזבאללה פושטים על יישובים בגליל'])('an engine cannot call attackers on the ground planned: %s', text => {
  expect(say('gemini', hit(post('a', 0, text), 'new', 85, { planned: true }))).toEqual(['email'])
})

// After the nine emails of 2 Jan 2027, one more would have been the last of the day, whatever happened.
test('the cap of a day does not hold back attackers on the ground, but the cap of an hour does', () => {
  const areas = ['north', 'east', 'center', 'gaza_border', 'west_bank'] as const
  const sendFive = () => areas.map(area => say('claude', hit(post('a'), 'new', 90, { area }))[0])
  const invasion = () => say('claude', hit(post('b', 0, 'מחבלים פלשו לאילת'), 'new', 90, { area: 'other' }))
  expect(sendFive()).toEqual(Array(5).fill('email'))
  expect(invasion()).toEqual(['capped'])
  wait(13 * 60)
  expect(sendFive()).toEqual(Array(5).fill('email'))
  wait(61)
  expect(say('claude', hit(post('c'), 'new', 90, { area: 'neighbor' }))).toEqual(['capped'])
  expect(invasion()).toEqual(['email'])
})

test('a weak planned report is only below the bar, and an all-clear is never planned', () => {
  expect(say('claude', hit(post('a'), 'new', 29, { planned: true }))).toEqual(['below_bar'])
  emailedEvent()
  expect(say('claude', officialClear(post('b'), { event: 'e1', planned: true }))).toEqual(['waits_for_engine'])
})

test('a second channel turns two weak reports into an alert', () => {
  say('claude', hit(post('a'), 'new', 40))
  wait(9)
  const b = post('b')
  expect(say('claude', hit(b, 'same', 40, { event: 'e1' }))).toEqual(['email'])
  expect(emails).toStrictEqual([{ eventId: 1, kind: 'first', title: 'כותרת 1', post: b, firstEmailAt: null, by: ['claude'] }])
  expect(open()).toMatchObject([{ waiting: false, title: 'כותרת 1', firstEmailAt: clock }])
})

test.each<[Area, number]>([['north', 1], ['unknown', 0]])('two weak "new" reports in %s make %d emails', (area, count) => {
  say('claude', hit(post('a'), 'new', 40, { area }))
  wait(5)
  say('claude', hit(post('b'), 'new', 40, { area }))
  expect(emails).toHaveLength(count)
  expect(open()).toHaveLength(2 - count)
})

test.each([10, 11])('two weak reports %d minutes apart do not meet', minutes => {
  const a = post('a')
  say('claude', hit(a, 'new', 40))
  wait(minutes)
  const b = post('b')
  expect(say('claude', hit(b, 'new', 40))).toEqual(['waits_for_channel'])
  expect(emails).toEqual([])
  expect(row('claude', b).eventId).not.toBe(row('claude', a).eventId)
  expect(open()).toMatchObject([{ id: row('claude', b).eventId, waiting: true }])
})

test('weak reports meet by the time of their posts, however late the answer', () => {
  say('claude', hit(post('a'), 'new', 40))
  wait(5)
  const b = post('b')
  wait(11)
  expect(say('gemini', hit(b, 'new', 50))).toEqual(['email'])
  expect(emails).toMatchObject([{ post: b, by: ['claude', 'gemini'] }])
})

test('a weak report meets one about a later post', () => {
  const early = post('b')
  wait(5)
  say('claude', hit(post('a'), 'new', 40))
  expect(say('gemini', hit(early, 'new', 50))).toEqual(['email'])
  expect(open()).toMatchObject([{ openedAt: clock, lastRelatedAt: clock }])
})

test('a report 10 minutes before the waiting one does not meet it', () => {
  const early = post('b')
  wait(10)
  say('claude', hit(post('a'), 'new', 40))
  expect(say('gemini', hit(early, 'new', 50))).toEqual(['waits_for_channel'])
  expect(emails).toEqual([])
})

test('a weak report meets any report of the event, not only its last', () => {
  say('claude', hit(post('a', 0), 'new', 40))
  const b = post('b')
  wait(6)
  say('claude', hit(post('a'), 'same', 40, { event: 'e1' }))
  wait(6)
  say('claude', hit(post('a'), 'same', 40, { event: 'e1' }))
  expect(say('gemini', hit(b, 'new', 50))).toEqual(['email'])
})

test('a copied post is not a second channel', () => {
  say('claude', hit(post('a', 0, 'Shots fired: 2 wounded!'), 'new', 40))
  wait(1)
  expect(say('claude', hit(post('b', 0, '🔴 shots fired, 2 WOUNDED'), 'same', 40, { event: 'e1' }))).toEqual(['waits_for_channel'])
  expect(emails).toEqual([])
})

test('the same channel is not a second channel', () => {
  say('claude', hit(post('a'), 'new', 40))
  expect(say('claude', hit(post('a'), 'same', 40, { event: 'e1' }))).toEqual(['waits_for_channel'])
  expect(emails).toEqual([])
})

test('two sources of one channel are not two channels', () => {
  channels = { 'a-site': 'A', a: 'A' }
  say('claude', hit(post('a'), 'new', 40))
  expect(say('claude', hit(post('a-site'), 'same', 40, { event: 'e1' }))).toEqual(['waits_for_channel'])
  expect(say('gemini', hit(post('a-site'), 'same', 50, { event: 'e1' }))).toEqual(['waits_for_channel'])
  expect(emails).toEqual([])
  expect(say('claude', hit(post('b'), 'same', 40, { event: 'e1' }))).toEqual(['email'])
})

test('weak reports from two engines add up', () => {
  say('gemini', hit(post('a'), 'new', 50))
  say('claude', hit(post('b'), 'new', 40))
  expect(emails).toMatchObject([{ kind: 'first', by: ['claude', 'gemini'] }])
})

test('an unclear time waits, however sure', () => {
  expect(say('claude', hit(post('a'), 'new', 90, { when: 'unclear' }))).toEqual(['waits_for_channel'])
  expect(emails).toEqual([])
  expect(say('claude', hit(post('b'), 'same', 45, { event: 'e1' }))).toEqual(['email'])
  expect(emails).toHaveLength(1)
})

test('old news never starts an alert', () => {
  expect(say('claude', hit(post('a'), 'new', 90, { when: 'earlier' }))).toEqual(['earlier'])
  expect(say('claude', hit(post('b'), 'new', 90, { when: 'earlier' }))).toEqual(['earlier'])
  expect(say('claude', hit(post('b'), 'new', 29, { when: 'earlier' }))).toEqual(['below_bar'])
  expect(open()).toEqual([])
})

test('a sure report about a waiting event sends, by the sure engine alone', () => {
  const p = post('a')
  say('claude', hit(p, 'new', 40))
  expect(say('gemini', hit(p, 'new', 90))).toEqual(['email'])
  expect(emails).toMatchObject([{ eventId: 1, by: ['gemini'] }])
})

test('words have no bar and no queue', () => {
  const p = post('a')
  expect(say('words', hit(p, 'new', 0, { area: 'unknown' }))).toEqual(['email'])
  expect(emails).toMatchObject([{ by: ['words'] }])
  expect(s.queued('claude')).toEqual([p])
  expect(s.queued('gemini')).toEqual([p])
  expect(say('words', clear(post('b')))).toEqual(['none'])
  expect(say('claude', hit(p, 'new', 90))).toEqual(['none'])
  expect(emails).toHaveLength(1)
})

// Which event

test('the second engine never repeats the first', () => {
  const p = post('a')
  say('claude', hit(p, 'new', 80))
  expect(say('gemini', hit(p, 'new', 90, { official: true, area: 'center' }))).toEqual(['none'])
  expect(emails).toHaveLength(1)
  expect(row('gemini', p).eventId).toBe(1)
  expect(open()).toMatchObject([{ area: 'north' }])
})

test.each<Area>(['north', 'unknown'])('"new" in %s within an hour is the same event', area => {
  emailedEvent('north')
  wait(59)
  expect(say('claude', hit(post('b'), 'new', 90, { area }))).toEqual(['waits_for_official'])
  expect(emails).toHaveLength(1)
  expect(open()).toHaveLength(1)
})

test('"new" in another area is its own event', () => {
  emailedEvent('west_bank')
  wait(5)
  expect(say('claude', hit(post('b'), 'new', 90, { area: 'north' }))).toEqual(['email'])
  expect(emails).toMatchObject([{ eventId: 1, kind: 'first' }, { eventId: 2, kind: 'first' }])
})

test('"same" with another area is a new event an hour after the last report', () => {
  emailedEvent('west_bank')
  wait(60)
  expect(say('claude', hit(post('b'), 'same', 90, { event: 'e1', area: 'north' }))).toEqual(['email'])
  expect(emails).toMatchObject([{ eventId: 1, kind: 'first' }, { eventId: 2, kind: 'first' }])
})

test('"cleared" with another area is ignored', () => {
  emailedEvent('west_bank')
  const p = post('b')
  expect(say('claude', officialClear(p, { event: 'e1', area: 'north' }))).toEqual(['none'])
  expect(row('claude', p).eventId).toBeNull()
  expect(asked).toEqual([])
})

test.each([60, 61])('after %d minutes "new" is new', minutes => {
  emailedEvent()
  wait(minutes)
  expect(say('claude', hit(post('b'), 'new', 90))).toEqual(['email'])
  expect(emails).toMatchObject([{ eventId: 1, kind: 'first' }, { eventId: 2, kind: 'first' }])
})

test('after an all-clear "new" is new', () => {
  emailedEvent()
  unavailable.add('gemini')
  say('claude', officialClear(post('a')))
  wait(5)
  expect(say('claude', hit(post('b'), 'new', 90))).toEqual(['email'])
  expect(emails).toMatchObject([{ eventId: 1, kind: 'first' }, { eventId: 1, kind: 'cleared' }, { eventId: 2, kind: 'first' }])
})

// Event 1 with a first email and then an all-clear about a post of now, which is returned.
function clearedEvent(): Post {
  emailedEvent()
  wait(9)
  unavailable.add('gemini')
  const p = post('a')
  expect(say('claude', officialClear(p))).toEqual(['email'])
  unavailable.clear()
  return p
}

test('an all-clear counts from the post that gave it', () => {
  emailedEvent()
  wait(9)
  const p = post('a', 3)
  say('claude', officialClear(p))
  clock += 20_000
  settleClears(d)
  expect(open()).toMatchObject([{ secondKind: 'cleared', clearedAt: p.at }])
})

// Finding the cleared event by its name, by its area, or because the other engine placed the post there.
test.each([
  ['same', 'name'], ['same', 'area'], ['same', 'post'], ['bigger', 'name'], ['bigger', 'area'], ['bigger', 'post'],
] as const)('"%s" about a cleared event, found by %s, is silent for a while and then new', (kind, how) => {
  // Only a "same" that names the event is believed for the longer time.
  const silent = kind === 'same' && how === 'name' ? NAMED_REPEATS_MS : REPEATS_MS
  clearedEvent()
  const report = () => {
    const p = post('b')
    if (how === 'post') expect(say('gemini', clear(p, { event: 'e1' }))).toEqual(['already_sent'])
    return hit(p, kind, 90, { event: how === 'name' ? 'e1' : null, official: true })
  }
  clock += silent - 1000
  expect(say('claude', report())).toEqual([kind === 'same' ? 'none' : 'already_sent'])
  expect(kinds()).toEqual(['first', 'cleared'])
  clock += 1000
  expect(say('claude', report())).toEqual(['email'])
  expect(emails[2]).toMatchObject({ eventId: 2, kind: 'first', by: ['claude'] })
})

// On 31 Dec 2026 a car broke through a checkpoint at the airport. 28 minutes after the all-clear another channel told it again.
test.each<Area>(['center', 'other', 'unknown'])('a late report that names the cleared event sends nothing, in the area %s', area => {
  const first = post('n12')
  expect(say('gemini', hit(first, 'new', 90, { area: 'center' }))).toEqual(['email'])
  wait(6)
  const clearing = post('ynet')
  say('claude', clear(clearing, { area: 'center', official: true }))
  expect(say('gemini', clear(clearing, { area: 'center', official: true }))).toEqual(['email'])
  wait(28)
  const [late, again] = [post('israel1'), post('b')]
  expect(say('gemini', hit(late, 'same', 90, { area, event: 'e1' }), hit(again, 'same', 90, { area, event: 'p0' }))).toEqual(['none', 'none'])
  // Nor when the other engine says so too.
  expect(say('claude', hit(late, 'same', 90, { area, event: 'e1' }))).toEqual(['none'])
  expect(kinds()).toEqual(['first', 'cleared'])
  // A sure "new" still sends.
  expect(say('claude', hit(post('c'), 'new', 90, { area: 'center' }))).toEqual(['email'])
})

test.each<Kind>(['same', 'bigger'])('an unnamed "%s" after an all-clear never falls back to an older event', kind => {
  emailedEvent()
  wait(120)
  emailedEvent()
  wait(20)
  unavailable.add('gemini')
  expect(say('claude', officialClear(post('a')))).toEqual(['email'])
  wait(10)
  const early = post('b')
  expect(say('claude', hit(early, kind, 90))).toEqual([kind === 'same' ? 'none' : 'already_sent'])
  expect(row('claude', early).eventId).toBe(2)
  wait(10)
  expect(say('claude', hit(post('b'), kind, 90))).toEqual(['email'])
  expect(emails[3]).toMatchObject({ eventId: 3, kind: 'first' })
})

test.each(['alone', 'after the other engine called it "same"'])('"new" a minute after an all-clear is new, %s', how => {
  clearedEvent()
  wait(1)
  const p = post('b')
  if (how !== 'alone') expect(say('claude', hit(p, 'same', 90, { event: 'e1' }))).toEqual(['none'])
  expect(say('gemini', hit(p, 'new', 90))).toEqual(['email'])
  expect(emails[2]).toMatchObject({ eventId: 2, kind: 'first', post: p, by: ['gemini'] })
  // The first engine's late "same" stays with the new event.
  expect(say('claude', hit(p, 'same', 90, { event: 'e1' }))).toEqual(['none'])
  expect(row('claude', p).eventId).toBe(2)
})

test('a slow engine\'s "new" about a post from before the all-clear sends nothing', () => {
  const original = post('a')
  say('claude', hit(original, 'new', 90))
  wait(9)
  const clearing = post('a')
  say('claude', officialClear(clearing))
  clock += 20_000
  settleClears(d)
  expect(kinds()).toEqual(['first', 'cleared'])
  expect(say('gemini', hit(original, 'new', 90), hit(clearing, 'new', 90))).toEqual(['none', 'none'])
  expect(emails).toHaveLength(2)
})

test.each([4, 0])('a slow engine\'s "new" about a post %d minutes before the all-clear, which the other engine left out, sends nothing', minutes => {
  emailedEvent()
  wait(5)
  const leftOut = post('b')
  sayNothing('claude', leftOut)
  wait(minutes)
  say('claude', officialClear(post('a')))
  clock += 20_000
  settleClears(d)
  expect(kinds()).toEqual(['first', 'cleared'])
  expect(say('gemini', hit(leftOut, 'new', 90))).toEqual(['already_sent'])
  expect(row('gemini', leftOut).eventId).toBe(1)
  expect(emails).toHaveLength(2)
})

test('"cleared" about a cleared event is already sent, whenever it comes', () => {
  clearedEvent()
  wait(60)
  expect(say('claude', officialClear(post('b'), { event: 'e1' }))).toEqual(['already_sent'])
  expect(say('claude', officialClear(post('b')))).toEqual(['already_sent'])
})

test('two posts in one answer about one event', () => {
  const [p0, p1] = [post('a'), post('b')]
  expect(say('claude', hit(p0, 'same', 90, { event: 'p1' }), hit(p1, 'new', 90))).toEqual(['none', 'email'])
  expect(emails).toMatchObject([{ kind: 'first', post: p1 }])
  expect(row('claude', p0).eventId).toBe(1)
})

test('a chain of posts leads to its event', () => {
  emailedEvent()
  const about = [post('a'), post('b'), post('c')]
  say('claude', hit(about[0]!, 'same', 90, { event: 'p1' }), hit(about[1]!, 'same', 90, { event: 'p2' }), hit(about[2]!, 'same', 90, { event: 'e1' }))
  expect(about.map(p => row('claude', p).eventId)).toEqual([1, 1, 1])
  expect(emails).toHaveLength(1)
})

test('posts that name each other make one event', () => {
  const [p0, p1] = [post('a'), post('b')]
  expect(say('claude', hit(p0, 'same', 90, { event: 'p1' }), hit(p1, 'same', 90, { event: 'p0' }))).toEqual(['email', 'none'])
  expect(open()).toHaveLength(1)
  wait(120)
  expect(say('claude', hit(post('a'), 'same', 90, { event: 'p0' }))).toEqual(['email'])
})

test('"same" about a post that opened nothing is new', () => {
  const [p0, p1] = [post('a'), post('b')]
  expect(say('claude', hit(p0, 'new', 10), hit(p1, 'same', 90, { event: 'p0' }))).toEqual(['below_bar', 'email'])
  expect(emails).toMatchObject([{ kind: 'first', post: p1 }])
})

test('the event a "new" post names counts for nothing, also for posts that point at it', () => {
  emailedEvent()
  wait(120)
  const [p0, p1] = [post('a'), post('b')]
  expect(say('claude', hit(p0, 'same', 90, { event: 'p1' }), hit(p1, 'new', 10, { event: 'e1' }))).toEqual(['email', 'below_bar'])
  expect(row('claude', p0).eventId).toBe(2)
})

test.each(['e99', 'p7', 'x'])('"same" naming %s, which is nothing, is new and does not fall back to an open event', event => {
  emailedEvent('north')
  wait(120)
  expect(say('claude', hit(post('b'), 'same', 90, { event }))).toEqual(['email'])
  expect(emails).toMatchObject([{ eventId: 1 }, { eventId: 2 }])
  expect(say('claude', officialClear(post('b'), { event }))).toEqual(['none'])
})

test('without a name, a hit is about the open event with the latest related post in its area', () => {
  emailedEvent('north')
  wait(61)
  emailedEvent('north')
  wait(1)
  emailedEvent('center')
  const p = post('b')
  say('claude', hit(p, 'same', 90))
  expect(row('claude', p).eventId).toBe(2)
})

test('"same" with no open event is new', () => {
  expect(say('claude', hit(post('a'), 'same', 90))).toEqual(['email'])
  expect(emails).toMatchObject([{ kind: 'first' }])
})

test('an event of unknown area takes the first known one', () => {
  emailedEvent('unknown')
  expect(say('claude', hit(post('b'), 'new', 90, { area: 'north' }))).toEqual(['waits_for_official'])
  expect(open()).toMatchObject([{ area: 'north' }])
  expect(say('claude', hit(post('b'), 'new', 90, { area: 'center' }))).toEqual(['email'])
  expect(emails).toHaveLength(2)
})

test('a closed event does not swallow the other engine', () => {
  const p = post('a')
  say('claude', hit(p, 'new', 40))
  expect(say('claude', clear(post('a')))).toEqual(['none'])
  expect(open()).toEqual([])
  expect(say('gemini', hit(p, 'new', 90))).toEqual(['email'])
  expect(emails).toMatchObject([{ eventId: 2, kind: 'first', by: ['gemini'] }])
})

test('a related post keeps the event open', () => {
  emailedEvent()
  wait(11 * 60)
  expect(say('claude', hit(post('b'), 'same', 90, { event: 'e1' }))).toEqual(['none'])
  expect(s.openEvents(START + 23 * HOUR - 1)).toHaveLength(1)
  expect(s.openEvents(START + 23 * HOUR)).toEqual([])
})

test('a late answer about an early post does not shorten the event', () => {
  const early = post('b')
  wait(5)
  emailedEvent()
  expect(say('gemini', hit(early, 'new', 90))).toEqual(['waits_for_official'])
  expect(open()).toMatchObject([{ openedAt: clock, lastRelatedAt: clock }])
})

test('a hit that does nothing leaves the event alone', () => {
  emailedEvent('unknown')
  wait(5)
  const p = post('b')
  say('claude', hit(p, 'same', 29, { event: 'e1' }))
  expect(row('claude', p).eventId).toBeNull()
  expect(open()).toMatchObject([{ area: 'unknown', lastRelatedAt: START }])
})

// Two engines that see one post differently

const engines = (first: string): [EngineName, EngineName] => first === 'claude' ? ['claude', 'gemini'] : ['gemini', 'claude']

test.each([30, 90])('"same" %d about an event of hours ago does not silence a sure "new" about that post', sure => {
  emailedEvent()
  wait(300)
  const p = post('b')
  expect(say('claude', hit(p, 'same', sure, { event: 'e1' }))).toEqual(['none'])
  expect(say('gemini', hit(p, 'new', 95))).toEqual(['email'])
  wait(3)
  expect(say('claude', hit(post('c'), 'new', 95))).toEqual(['waits_for_official'])
  expect(say('gemini', hit(post('d'), 'new', 95))).toEqual(['waits_for_official'])
  expect(emails.slice(1)).toMatchObject([{ eventId: 2, kind: 'first', post: p, by: ['gemini'] }])
})

test('a "same" that comes after the other engine\'s "new" stays with the new event', () => {
  emailedEvent()
  wait(300)
  const p = post('b')
  expect(say('gemini', hit(p, 'new', 95))).toEqual(['email'])
  expect(say('claude', hit(p, 'same', 90, { event: 'e1' }))).toEqual(['none'])
  expect(row('claude', p).eventId).toBe(2)
  expect(emails).toHaveLength(2)
})

test.each([[59, 'none'], [60, 'email']] as const)('a sure "new" about a post the other engine called "same", %d minutes after the last report: %s', (minutes, outcome) => {
  emailedEvent()
  wait(minutes)
  const p = post('b')
  say('claude', hit(p, 'same', 90, { event: 'e1' }))
  expect(say('gemini', hit(p, 'new', 59))).toEqual(['none'])           // a weak one always stays
  expect(say('gemini', hit(p, 'new', 60))).toEqual([outcome])
})

test('several posts called "same" do not vouch for each other', () => {
  emailedEvent()
  wait(300)
  const p = post('b')
  wait(3)
  const q = post('c')
  say('claude', hit(p, 'same', 90, { event: 'e1' }), hit(q, 'same', 90, { event: 'e1' }))
  expect(say('gemini', hit(p, 'new', 95), hit(q, 'new', 95))).toEqual(['email', 'none'])
  expect(emails.slice(1)).toMatchObject([{ eventId: 2, kind: 'first', post: p }])
})

test('a "same" about a later post does not silence a sure "new" about an earlier one', () => {
  emailedEvent()
  wait(300)
  const p = post('b')
  wait(3)
  say('claude', hit(p, 'new', 20), hit(post('c'), 'same', 90, { event: 'e1' }))
  expect(say('gemini', hit(p, 'new', 95))).toEqual(['email'])
})

test('a post that sent the email stays with its event, however quiet it was before', () => {
  say('claude', hit(post('a', 31), 'new', 90))
  wait(120)
  const p = post('b')
  expect(say('claude', hit(p, 'same', 90, { event: 'e1' }))).toEqual(['email'])
  expect(say('gemini', hit(p, 'new', 95, { area: 'center' }))).toEqual(['none'])
  expect(emails).toHaveLength(1)
})

test.each(['claude', 'gemini'])('an unknown area does not silence a sure "new" somewhere else (%s first)', first => {
  emailedEvent('west_bank')
  wait(20)
  const p = post('b')
  const answers: Record<string, Hit> = { claude: hit(p, 'new', 35, { area: 'unknown' }), gemini: hit(p, 'new', 95) }
  for (const engine of engines(first)) say(engine, answers[engine]!)
  expect(emails.slice(1)).toMatchObject([{ eventId: 2, kind: 'first', post: p, by: ['gemini'] }])
})

test.each(['claude', 'gemini'])('"cleared" does not silence a sure "new" somewhere else (%s first)', first => {
  emailedEvent('west_bank')
  wait(300)
  const p = post('b')
  const answers: Record<string, Hit> = { claude: clear(p, { event: 'e1', area: 'unknown' }), gemini: hit(p, 'new', 95) }
  for (const engine of engines(first)) say(engine, answers[engine]!)
  expect(emails.slice(1)).toMatchObject([{ eventId: 2, kind: 'first', post: p, by: ['gemini'] }])
})

// The all-clear goes out with Claude's answer when Gemini can't be reached, and from settleClears when it's only slow.
test.each(['at once', 'after 20 s'])('an all-clear sent %s does not silence a sure "new" somewhere else about the same post', when => {
  emailedEvent('west_bank')
  wait(300)
  const p = post('b')
  if (when === 'at once') unavailable.add('gemini')
  say('claude', officialClear(p, { event: 'e1', area: 'west_bank' }))
  clock += 20_000
  settleClears(d)
  expect(kinds()).toEqual(['first', 'cleared'])
  unavailable.clear()
  wait(1)
  expect(say('gemini', hit(p, 'new', 95, { area: 'north' }))).toEqual(['email'])
  expect(emails[2]).toMatchObject({ eventId: 2, kind: 'first', post: p, by: ['gemini'] })
})

test('an all-clear is not contradicted about the same post while its event is recent', () => {
  const p = clearedEvent()
  expect(say('gemini', hit(p, 'new', 95))).toEqual(['none'])
  expect(emails).toHaveLength(2)
})

test.each<Kind>(['same', 'bigger'])('a sure "%s" in another area leaves the event of an hour ago that the other engine chose', kind => {
  emailedEvent('west_bank')
  wait(60)
  const p = post('b')
  say('claude', hit(p, 'new', 35, { area: 'unknown' }))
  expect(say('gemini', hit(p, kind, 95, { event: 'e1' }))).toEqual(['email'])
  expect(emails[1]).toMatchObject({ eventId: 2, kind: 'first', by: ['gemini'] })
})

test('two engines that both say "same" about an event of hours ago send nothing', () => {
  emailedEvent()
  wait(300)
  const p = post('b')
  say('claude', hit(p, 'same', 90, { event: 'e1' }))
  expect(say('gemini', hit(p, 'same', 90, { event: 'e1' }))).toEqual(['none'])
  expect(emails).toHaveLength(1)
})

test('"cleared" stays with the event the other engine chose, even in another area', () => {
  emailedEvent('west_bank')
  const p = post('b')
  say('claude', officialClear(p, { area: 'west_bank' }))
  expect(say('gemini', officialClear(p, { area: 'north' }))).toEqual(['email'])
  expect(emails[1]).toMatchObject({ eventId: 1, kind: 'cleared', by: ['claude', 'gemini'] })
})

// A second alert soon after another needs a very good reason

test('two engines that give one shooting different areas send one email', () => {
  // 30 Dec 2026: Claude put the shooting in Syria in `neighbor`, and Gemini called its own post the same event, in `north`.
  say('claude', hit(post('a'), 'new', 50, { area: 'neighbor' }))
  wait(1)
  expect(say('gemini', hit(post('b'), 'same', 80, { event: 'e1' }))).toEqual(['none'])
  wait(9)
  expect(say('gemini', hit(post('c'), 'same', 90, { event: 'e1', official: true }))).toEqual(['none'])
  expect(kinds()).toEqual(['first'])
})

test('"same" as another post of the answer is one event, also in another area', () => {
  expect(say('claude', hit(post('a'), 'new', 90, { area: 'neighbor' }), hit(post('b'), 'same', 90, { event: 'p0' })))
    .toEqual(['email', 'none'])
})

test('an official "bigger" in another area is the update of the event it names', () => {
  emailedEvent('west_bank')
  wait(20)
  expect(say('claude', hit(post('b'), 'bigger', 90, { event: 'e1', official: true }))).toEqual(['email'])
  expect(emails[1]).toMatchObject({ eventId: 1, kind: 'bigger' })
})

test.each([[59, 79, 'too_close'], [59, 80, 'email'], [60, 79, 'email']] as const)(
  '%d minutes after an alert, a "new" elsewhere that is %d sure: %s', (minutes, sure, outcome) => {
    emailedEvent('west_bank')
    wait(minutes)
    expect(say('claude', hit(post('b'), 'new', sure))).toEqual([outcome])
    expect(emails).toHaveLength(outcome === 'email' ? 2 : 1)
  })

test('soon after an alert, two weak reports elsewhere are not enough', () => {
  emailedEvent('west_bank')
  say('claude', hit(post('b'), 'new', 40))
  expect(say('claude', hit(post('c'), 'same', 40, { event: 'e2' }))).toEqual(['too_close'])
  expect(emails).toHaveLength(1)
})

test('a report held back so soon after an alert sends once a surer one follows', () => {
  emailedEvent('west_bank')
  say('claude', hit(post('b'), 'new', 60))
  expect(open()).toMatchObject([{ id: 1 }, { id: 2, waiting: true, firstEmailAt: null }])
  wait(5)
  expect(say('claude', hit(post('c'), 'same', 85, { event: 'e2' }))).toEqual(['email'])
  expect(emails[1]).toMatchObject({ eventId: 2, kind: 'first' })
})

test('after an all-clear, a new attack needs no better reason than usual', () => {
  clearedEvent()
  wait(1)
  expect(say('claude', hit(post('b'), 'new', 50, { area: 'center' }))).toEqual(['email'])
})

test('a post the other engine put with an alert of hours ago does not hold back a sure "new"', () => {
  emailedEvent('west_bank')
  wait(300)
  const p = post('b')
  say('claude', hit(p, 'same', 90, { event: 'e1', area: 'west_bank' }))
  expect(say('gemini', hit(p, 'new', 70))).toEqual(['email'])
})

// An event like one people were alerted about in the last week

const DAY = 24 * 60

test.each([
  ['claude', 79, 'similar'], ['claude', 80, 'email'], ['gemini', 94, 'similar'], ['gemini', 95, 'email'],
] as const)('three days after a similar alert, %s at %d: %s', (by, sure, outcome) => {
  emailedEvent()
  wait(3 * DAY)
  expect(say(by, hit(post('b'), 'new', sure, { like: 'a1' }))).toEqual([outcome])
  expect(emails).toHaveLength(outcome === 'email' ? 2 : 1)
})

test('the lowered score still needs a report about now', () => {
  emailedEvent()
  wait(DAY)
  expect(say('claude', hit(post('b'), 'new', 90, { like: 'a1', when: 'unclear' }))).toEqual(['similar'])
})

test.each([[7 * DAY - 1, 'similar'], [7 * DAY, 'email']] as const)('a similar alert of %d minutes ago: %s', (minutes, outcome) => {
  emailedEvent()
  wait(minutes)
  expect(say('claude', hit(post('b'), 'new', 60, { like: 'a1' }))).toEqual([outcome])
})

test('a similar alert of hours ago, whose event is still open, counts too', () => {
  emailedEvent()
  wait(120)
  expect(open()).toMatchObject([{ id: 1 }])
  expect(say('claude', hit(post('b'), 'new', 70, { like: 'a1' }))).toEqual(['similar'])
})

test('two channels do not make up for a similar alert', () => {
  emailedEvent()
  wait(DAY)
  say('claude', hit(post('b'), 'new', 70, { like: 'a1' }))
  expect(say('claude', hit(post('c'), 'same', 70, { event: 'e2', like: 'a1' }))).toEqual(['similar'])
  expect(say('gemini', hit(post('d'), 'same', 50, { event: 'e2' }))).toEqual(['waits_for_channel'])
  expect(emails).toHaveLength(1)
})

test('an event held back as similar sends once a report says it is more than that', () => {
  emailedEvent()
  wait(DAY)
  say('claude', hit(post('b'), 'new', 70, { like: 'a1' }))
  expect(open()).toMatchObject([{ id: 2, waiting: true, firstEmailAt: null }])
  wait(5)
  expect(say('claude', hit(post('c'), 'bigger', 70, { event: 'e2' }))).toEqual(['email'])
  expect(emails[1]).toMatchObject({ eventId: 2, kind: 'first' })
})

test('what an engine calls the same as a similar event is similar too, in one answer and in the next', () => {
  emailedEvent()
  wait(DAY)
  expect(say('claude', hit(post('b'), 'new', 50, { like: 'a1' }), hit(post('c'), 'same', 50, { event: 'p0' }))).toEqual(['similar', 'similar'])
  wait(5)
  expect(say('claude', hit(post('d'), 'same', 79, { event: 'e2' }))).toEqual(['similar'])
  expect(say('claude', hit(post('e'), 'same', 80, { event: 'e2' }))).toEqual(['email'])
})

test('one engine that sees no likeness still sends alone', () => {
  emailedEvent()
  wait(DAY)
  const p = post('b')
  say('claude', hit(p, 'new', 70, { like: 'a1' }))
  expect(say('gemini', hit(p, 'new', 80))).toEqual(['email'])
})

test('likeness to an alert in another area lowers nothing', () => {
  emailedEvent('west_bank')
  wait(DAY)
  expect(say('claude', hit(post('b'), 'new', 60, { like: 'a1' }))).toEqual(['email'])
})

test('likeness to an alert that was ruled out lowers nothing', () => {
  clearedEvent()
  wait(DAY)
  expect(say('claude', hit(post('b'), 'new', 60, { like: 'a1' }))).toEqual(['email'])
})

test('likeness to an alert that never went out, or to nothing real, lowers nothing', () => {
  emailedEvent()
  s.updateEmail(1, { state: 'failed' })
  wait(DAY)
  expect(say('claude', hit(post('b'), 'new', 60, { like: 'a1' }))).toEqual(['email'])
  wait(DAY)
  expect(say('claude', hit(post('b'), 'new', 60, { like: 'a9' }))).toEqual(['email'])
})

test('an update and an all-clear of the event itself are not lowered', () => {
  emailedEvent()
  wait(20)
  expect(say('claude', hit(post('b'), 'bigger', 50, { event: 'e1', like: 'a1', official: true }))).toEqual(['email'])
  emailedEvent('east')
  unavailable.add('gemini')
  expect(say('claude', officialClear(post('b'), { event: 'e2', area: 'east', sure: 50, like: 'a1' }))).toEqual(['email'])
})

test('soon after another alert, 80 is enough for a similar event too', () => {
  emailedEvent()
  wait(DAY)
  emailedEvent('east')
  wait(5)
  expect(say('claude', hit(post('b'), 'new', 80, { like: 'a1' }))).toEqual(['email'])
})

// Alerts by words

function wordsAlert(): void {
  expect(say('words', hit(post('a'), 'new', 100, { area: 'unknown' }))).toEqual(['email'])
}

test.each([['claude', 50], ['gemini', 50], ['claude', 10]] as const)('an alert of unknown area does not hide an attack minutes later (%s first, %d minutes)', (first, minutes) => {
  wordsAlert()
  wait(minutes)
  const p = post('b')
  for (const engine of engines(first)) say(engine, hit(p, 'new', 95))
  expect(emails.slice(1)).toMatchObject([{ eventId: 2, kind: 'first', by: [first] }])
})

test('an alert of unknown area takes in a "new" for under 10 minutes', () => {
  wordsAlert()
  clock += 10 * MINUTE - 1000
  expect(say('claude', hit(post('b'), 'new', 95))).toEqual(['waits_for_official'])
  expect(open()).toMatchObject([{ id: 1, area: 'north' }])
  wait(50)
  expect(say('claude', hit(post('c'), 'new', 95))).toEqual(['waits_for_official'])
})

test.each<Area>(['north', 'unknown'])('an area that only the other engine\'s "same" (%s) gave does not count against a sure "new"', area => {
  wordsAlert()
  wait(20)
  const p = post('b')
  expect(say('claude', hit(p, 'same', 90, { event: 'e1', area }))).toEqual(['none'])
  expect(say('gemini', hit(p, 'new', 95))).toEqual(['email'])
})

test('an area that only the other engine\'s "same" gave does not count against a sure "same" either', () => {
  wordsAlert()
  wait(20)
  const p = post('b')
  say('claude', hit(p, 'same', 90, { event: 'e1', area: 'west_bank' }))
  expect(say('gemini', hit(p, 'same', 95, { event: 'e1', area: 'north' }))).toEqual(['none'])
  expect(row('gemini', p).eventId).toBe(1)
})

// Old posts

test('an old first post opens the event silently, and the next fresh one sends', () => {
  const old = post('a', 31)
  expect(say('claude', hit(old, 'new', 90))).toEqual(['too_old'])
  expect(emails).toEqual([])
  expect(open()).toMatchObject([{ id: row('claude', old).eventId, waiting: false, firstEmailAt: null }])
  const fresh = post('b', 2)
  expect(say('claude', hit(fresh, 'same', 90, { event: 'e1' }))).toEqual(['email'])
  expect(emails).toMatchObject([{ eventId: 1, kind: 'first', post: fresh }])
})

test('a fresh "new" joins the silent event of its attack', () => {
  say('claude', hit(post('a', 31), 'new', 90))
  expect(say('claude', hit(post('b', 2), 'new', 90))).toEqual(['email'])
  expect(say('claude', hit(post('c'), 'same', 90, { event: 'e1' }))).toEqual(['none'])
  expect(emails).toMatchObject([{ eventId: 1, kind: 'first' }])
})

test.each<[Area, number]>([['unknown', 0], ['center', 0], ['north', 29]])('"new" in %s, %d minutes later, does not join a silent event in the north', (area, minutes) => {
  say('claude', hit(post('a', 31), 'new', 90))
  wait(minutes)
  expect(say('claude', hit(post('b'), 'new', 90, { area }))).toEqual(['email'])
  expect(emails).toMatchObject([{ eventId: 2, kind: 'first' }])
})

test('"new" joins an emailed event before a silent one', () => {
  emailedEvent()
  wait(60)
  const earlier = post('a')
  clock += 1000
  say('claude', hit(post('b'), 'new', 40))
  say('claude', hit(earlier, 'same', 90, { event: 'e1' }))
  const p = post('c')
  expect(say('claude', hit(p, 'new', 90))).toEqual(['waits_for_official'])
  expect(row('claude', p).eventId).toBe(1)
})

// One attack can hold two events when the first report didn't say where it was.
test('an event nobody was told about joins the emailed one once its area turns out to be the same', () => {
  const p = post('a')
  say('claude', hit(p, 'new', 40, { area: 'unknown' }))
  say('claude', hit(post('b'), 'new', 90, { area: 'north' }))
  expect(say('gemini', hit(p, 'new', 90, { area: 'north' }))).toEqual(['waits_for_official'])
  expect(row('gemini', p).eventId).toBe(2)
  expect(emails).toHaveLength(1)
})

test.each<Area>(['north', 'unknown'])('a waiting event whose 10 minutes are over joins the emailed one in its area (answer says %s)', area => {
  const p = post('a')
  say('claude', hit(p, 'new', 40))
  wait(11)
  say('claude', hit(post('b'), 'new', 90))
  expect(say('gemini', hit(p, 'new', 90, { area }))).toEqual(['waits_for_official'])
  expect(emails).toHaveLength(1)
})

test.each<Kind>(['new', 'same'])('after an all-clear, an event nobody was told about sends its own first email (%s)', kind => {
  clearedEvent()
  wait(1)
  const p = post('b')
  say('claude', hit(p, 'new', 40, { area: 'unknown' }))
  expect(say('gemini', hit(p, kind, 90))).toEqual(['email'])
  expect(emails[2]).toMatchObject({ eventId: 2, kind: 'first' })
})

test.each(['claude', 'gemini'])('an emailed event does not swallow one that this answer places elsewhere (%s first)', first => {
  const p = post('a')
  wait(11)
  const q = post('b')
  if (first === 'claude') say('claude', hit(p, 'new', 35))
  else say('gemini', hit(p, 'new', 95, { area: 'center' }))
  say('claude', hit(q, 'new', 90))
  if (first === 'claude') say('gemini', hit(p, 'new', 95, { area: 'center' }))
  else say('claude', hit(p, 'new', 35))
  expect(emails.map(e => [e.post.id, e.by])).toEqual(first === 'claude' ? [[q.id, ['claude']], [p.id, ['gemini']]] : [[p.id, ['gemini']], [q.id, ['claude']]])
})

test('an event nobody was told about joins the emailed one in the area this answer gives', () => {
  const p = post('a')
  say('claude', hit(p, 'new', 35, { area: 'north' }))
  wait(11)
  expect(say('claude', hit(post('b'), 'new', 90, { area: 'center' }))).toEqual(['email'])
  expect(say('claude', hit(post('c'), 'new', 90, { area: 'north' }))).toEqual(['email'])
  expect(say('gemini', hit(p, 'new', 95, { area: 'center' }))).toEqual(['waits_for_official'])
  expect(row('gemini', p).eventId).toBe(2)
  expect(emails).toHaveLength(2)
})

test('an event takes the area of the report that sent its first email', () => {
  const p = post('a')
  say('claude', hit(p, 'new', 35, { area: 'north' }))
  expect(say('gemini', hit(p, 'new', 95, { area: 'center' }))).toEqual(['email'])
  expect(open()).toMatchObject([{ id: 1, area: 'center' }])
  wait(5)
  expect(say('claude', hit(post('b'), 'new', 90, { area: 'center' }))).toEqual(['waits_for_official'])
  expect(emails).toHaveLength(1)
  // The weak report's area was wrong, so it hides nothing there.
  expect(say('claude', hit(post('c'), 'new', 90, { area: 'north' }))).toEqual(['email'])
})

test('an event keeps its area when the report that sends its first email has none', () => {
  const p = post('a')
  say('claude', hit(p, 'new', 35, { area: 'north' }))
  expect(say('gemini', hit(p, 'new', 95, { area: 'unknown' }))).toEqual(['email'])
  expect(open()).toMatchObject([{ area: 'north' }])
  // For later reports, too, it's still in the north.
  wait(20)
  expect(say('claude', hit(post('b'), 'new', 90, { area: 'north' }))).toEqual(['waits_for_official'])
  expect(say('claude', hit(post('b'), 'new', 90, { area: 'center' }))).toEqual(['email'])
})

test('an event keeps its area when its first email is held', () => {
  for (const area of ['west_bank', 'gaza_border', 'east'] as const) emailedEvent(area)
  for (const area of ['west_bank', 'east'] as const) say('claude', hit(post('b'), 'bigger', 90, { area, official: true }))
  expect(emails).toHaveLength(5)
  const p = post('b')
  say('claude', hit(p, 'new', 35, { area: 'north' }))
  expect(say('gemini', hit(p, 'new', 95, { area: 'center' }))).toEqual(['capped'])
  expect(open().at(-1)).toMatchObject({ firstEmailAt: null, area: 'north' })
})

// On purpose: the words alert may be about something else, and a second email is better than losing an attack that an
// engine placed in an event of its own.
test.each<Area>(['north', 'unknown'])('an emailed event of unknown area does not swallow one nobody was told about (%s)', area => {
  const p = post('a')
  say('claude', hit(p, 'new', 40, { area }))
  expect(say('words', hit(post('b'), 'new', 100, { area: 'unknown' }))).toEqual(['email'])
  expect(say('gemini', hit(p, 'new', 90, { area }))).toEqual(['email'])
  expect(emails).toMatchObject([{ eventId: 2, kind: 'first', by: ['words'] }, { eventId: 1, kind: 'first', by: ['gemini'] }])
})

test('an emailed event elsewhere does not swallow one nobody was told about', () => {
  say('claude', hit(post('a'), 'new', 40, { area: 'north' }))
  emailedEvent('center')
  expect(say('claude', hit(post('b'), 'same', 90, { event: 'e1', area: 'unknown' }))).toEqual(['email'])
  expect(emails).toMatchObject([{ eventId: 2 }, { eventId: 1, kind: 'first' }])
})

test('a weak report does not put a silent event back to waiting', () => {
  say('claude', hit(post('a', 31), 'new', 90))
  expect(say('claude', hit(post('b'), 'same', 40, { event: 'e1' }))).toEqual(['waits_for_channel'])
  wait(11)
  expect(open()).toMatchObject([{ id: 1, waiting: false }])
})

test('exactly 30 minutes is too old', () => {
  expect(say('claude', hit(post('a', 30), 'new', 90))).toEqual(['too_old'])
  expect(emails).toEqual([])
})

test('a weak old post does nothing', () => {
  const p = post('a', 30)
  expect(say('claude', hit(p, 'new', 40))).toEqual(['too_old'])
  expect(row('claude', p).eventId).toBeNull()
  expect(s.openEvents(p.at)).toEqual([])
})

test('a strong old post ends the waiting', () => {
  const p = post('a', 29)
  say('claude', hit(p, 'new', 40))
  wait(1)
  expect(say('gemini', hit(p, 'new', 90))).toEqual(['too_old'])
  expect(open()).toMatchObject([{ id: 1, waiting: false, firstEmailAt: null }])
})

// Bigger

test('channels alone cannot say "bigger"', () => {
  emailedEvent()
  expect(say('claude', hit(post('a'), 'bigger', 90))).toEqual(['waits_for_official'])
  expect(say('claude', hit(post('b'), 'bigger', 90))).toEqual(['waits_for_official'])
  expect(emails).toHaveLength(1)
})

test('an official "bigger" goes at once', () => {
  emailedEvent()
  wait(5)
  const p = post('b')
  expect(say('claude', hit(p, 'bigger', 44, { official: true }))).toEqual(['waits_for_official'])
  expect(say('gemini', hit(p, 'bigger', 60, { official: true }))).toEqual(['email'])
  expect(emails[1]).toStrictEqual({ eventId: 1, kind: 'bigger', title: 'כותרת 1', post: p, firstEmailAt: START, by: ['gemini'] })
  expect(open()).toMatchObject([{ secondKind: 'bigger', firstEmailAt: START, title: 'כותרת 0' }])
})

test('"bigger" before any email becomes the first email', () => {
  say('claude', hit(post('a'), 'new', 40))
  expect(say('claude', hit(post('a'), 'bigger', 90, { event: 'e1' }))).toEqual(['email'])
  expect(emails).toMatchObject([{ eventId: 1, kind: 'first' }])
})

test('an old "bigger" is not sent', () => {
  emailedEvent()
  expect(say('claude', hit(post('b', 30), 'bigger', 90, { official: true }))).toEqual(['too_old'])
  expect(kinds()).toEqual(['first'])
})

// Cleared

test('one channel cannot clear, two can', () => {
  emailedEvent()
  const a = post('a')
  expect(say('claude', clear(a))).toEqual(['waits_for_channel'])
  expect(say('gemini', clear(a))).toEqual(['waits_for_channel'])
  expect(say('claude', clear(post('b', 0, `*${a.text}*`)))).toEqual(['waits_for_channel'])
  expect(kinds()).toEqual(['first'])
  wait(1)
  const b = post('b')
  say('claude', clear(b))
  expect(say('gemini', clear(b))).toEqual(['already_sent'])
  expect(emails.slice(1)).toStrictEqual([
    { eventId: 1, kind: 'cleared', title: 'כותרת 3', post: b, firstEmailAt: START, by: ['claude', 'gemini'] }])
})

test('two sources of one channel cannot clear', () => {
  channels = { 'a-site': 'A', a: 'A' }
  emailedEvent()
  for (const source of ['a', 'a-site']) {
    const p = post(source)
    for (const by of ['claude', 'gemini'] as const) expect(say(by, clear(p))).toEqual(['waits_for_channel'])
  }
  settleClears(d)
  expect(kinds()).toEqual(['first'])
  expect(say('claude', clear(post('b')))).toEqual(['email'])
})

test('an official all-clear needs one channel', () => {
  emailedEvent()
  const p = post('a')
  say('claude', officialClear(p))
  expect(say('gemini', officialClear(p))).toEqual(['email'])
  expect(emails[1]).toMatchObject({ kind: 'cleared', by: ['claude', 'gemini'] })
})

test('"cleared" under the bar is no vote', () => {
  emailedEvent()
  expect(say('claude', officialClear(post('a'), { sure: 44 }))).toEqual(['below_bar'])
  expect(asked).toEqual([])
})

test('"cleared" waits for the other engine', () => {
  emailedEvent()
  expect(say('claude', officialClear(post('a')))).toEqual(['waits_for_engine'])
  expect(kinds()).toEqual(['first'])
  expect(asked).toEqual(['gemini'])
  expect(open()).toMatchObject([{ clearedAt: clock, secondKind: null }])
})

test('"new" while an all-clear waits still belongs to the event', () => {
  emailedEvent()
  say('claude', officialClear(post('a')))
  clock += 10_000
  expect(say('claude', hit(post('b'), 'new', 90))).toEqual(['waits_for_official'])
  expect(kinds()).toEqual(['first'])
})

test('the other engine is off, capped or failing', () => {
  emailedEvent()
  unavailable.add('gemini')
  expect(say('claude', officialClear(post('a')))).toEqual(['email'])
  expect(emails[1]).toMatchObject({ kind: 'cleared', by: ['claude'] })
  expect(asked).toEqual([])
})

test('the other engine is silent for 20 s', () => {
  emailedEvent()
  const p = post('a')
  say('claude', officialClear(p))
  clock += 19_000
  settleClears(d)
  expect(kinds()).toEqual(['first'])
  clock += 1000
  settleClears(d)
  settleClears(d)
  expect(emails.slice(1)).toStrictEqual([
    { eventId: 1, kind: 'cleared', title: 'כותרת 1', post: p, firstEmailAt: START, by: ['claude'] }])
})

test('the other engine fails while an all-clear waits for it', () => {
  emailedEvent()
  say('claude', officialClear(post('a')))
  unavailable.add('gemini')
  clock += 1000
  settleClears(d)
  expect(kinds()).toEqual(['first', 'cleared'])
})

test.each(['before', 'after'])('the other engine read the post %s and disagrees, until it clears a later post', order => {
  emailedEvent()
  const p = post('a')
  if (order === 'before') sayNothing('gemini', p)
  expect(say('claude', officialClear(p))).toEqual(['waits_for_engine'])
  if (order === 'after') say('gemini', clear(p, { sure: 59 }))
  expect(asked).toHaveLength(order === 'before' ? 0 : 1)
  unavailable.add('gemini')
  clock += 20_000
  settleClears(d)
  expect(kinds()).toEqual(['first'])
  wait(1)
  const later = post('b')
  sayNothing('claude', later)
  expect(say('gemini', clear(later))).toEqual(['email'])
  expect(emails[1]).toMatchObject({ kind: 'cleared', post: later, by: ['claude', 'gemini'] })
})

test('after a disagreement, the next all-clear waits its own 20 s', () => {
  emailedEvent()
  const p = post('a')
  say('claude', officialClear(p))
  sayNothing('gemini', p)
  settleClears(d)
  wait(5)
  say('claude', officialClear(post('b')))
  clock += 19_000
  settleClears(d)
  expect(kinds()).toEqual(['first'])
  clock += 1000
  settleClears(d)
  expect(kinds()).toEqual(['first', 'cleared'])
})

test('a second all-clear by the same engine does not start the 20 s again', () => {
  emailedEvent()
  say('claude', officialClear(post('a')))
  clock += 15_000
  const newest = post('b')
  say('claude', officialClear(newest))
  clock += 5000
  settleClears(d)
  expect(emails.slice(1)).toMatchObject([{ kind: 'cleared', post: newest }])
})

test('a newer all-clear that the other engine did not see as one ends the wait', () => {
  emailedEvent()
  say('claude', officialClear(post('a')))
  const newest = post('b')
  sayNothing('gemini', newest)
  expect(say('claude', officialClear(newest))).toEqual(['waits_for_engine'])
  expect(open()).toMatchObject([{ clearedAt: null }])
})

test('a late all-clear is still sent', () => {
  emailedEvent()
  wait(60)
  const p = post('a', 50)
  say('claude', officialClear(p))
  say('gemini', officialClear(p))
  expect(kinds()).toEqual(['first', 'cleared'])
})

test('clearing an event nobody was told about is silent', () => {
  const p = post('a')
  say('claude', hit(post('a'), 'new', 40))
  expect(say('claude', clear(p))).toEqual(['none'])
  expect(row('claude', p).eventId).toBe(1)
  expect(emails).toEqual([])
  expect(open()).toEqual([])
})

test('a clear with nothing open is ignored', () => {
  expect(say('claude', officialClear(post('a')))).toEqual(['none'])
  expect(open()).toEqual([])
  expect(asked).toEqual([])
})

test('never a third email', () => {
  emailedEvent()
  say('claude', hit(post('a'), 'bigger', 90, { official: true }))
  expect(say('claude', officialClear(post('a')))).toEqual(['already_sent'])
  expect(say('claude', hit(post('a'), 'bigger', 90, { official: true }))).toEqual(['already_sent'])
  expect(kinds()).toEqual(['first', 'bigger'])
})

test('a "bigger" ends an all-clear that waits', () => {
  emailedEvent()
  say('claude', officialClear(post('a')))
  say('claude', hit(post('b'), 'bigger', 90, { official: true }))
  clock += 20_000
  settleClears(d)
  expect(kinds()).toEqual(['first', 'bigger'])
})

test.each(['kept', 'missing', 'throwing'])('one broken all-clear does not stop the others, and is tried again (onError %s)', onError => {
  const errors: unknown[] = []
  if (onError === 'kept') d.onError = error => { errors.push(error) }
  if (onError === 'throwing') d.onError = () => { throw new Error('stop too') }
  emailedEvent('north')
  emailedEvent('center')
  say('claude', officialClear(post('a'), { event: 'e1' }), officialClear(post('a'), { event: 'e2', area: 'center' }))
  const { queueEmail } = d
  d.queueEmail = r => {
    if (r.eventId === 1) throw new Error('stop')
    queueEmail(r)
  }
  clock += 20_000
  expect(() => settleClears(d)).not.toThrow()
  expect(emails.slice(2)).toMatchObject([{ eventId: 2, kind: 'cleared' }])
  expect(errors).toEqual(onError === 'kept' ? [new Error('stop')] : [])
  d.queueEmail = queueEmail
  settleClears(d)
  expect(emails.slice(3)).toMatchObject([{ eventId: 1, kind: 'cleared' }])
})

test('an unreadable store is reported, not thrown', () => {
  const errors: unknown[] = []
  d.onError = error => { errors.push(error) }
  vi.spyOn(s, 'openEvents').mockImplementation(() => { throw new Error('stop') })
  expect(() => settleClears(d)).not.toThrow()
  expect(errors).toEqual([new Error('stop')])
})

// The kinds of events that have an area of their own

test.each<[Area, Area]>([['neighbor', 'north'], ['whole_country', 'gaza_border'], ['other', 'center']])(
  'after an alert about %s, a new attack in %s sends its own', (first, second) => {
    emailedEvent(first)
    wait(20)
    expect(say('claude', hit(post('b'), 'new', 90, { area: second }))).toEqual(['email'])
    expect(kinds()).toEqual(['first', 'first'])
  })

test('a second barrage within the hour sends nothing', () => {
  emailedEvent('whole_country')
  wait(20)
  expect(say('claude', hit(post('b'), 'new', 90, { area: 'whole_country' }))).toEqual(['waits_for_official'])
  expect(kinds()).toEqual(['first'])
})

// The cap

// Five emails now, the first about a post of 20 minutes ago.
function fillTheHour() {
  const areas: Area[] = ['north', 'west_bank', 'gaza_border', 'east', 'center']
  for (const area of areas) say('claude', hit(post('a', area === 'north' ? 20 : 0), 'new', 90, { area }))
  expect(emails).toHaveLength(5)
}

test('the sixth email in an hour is held, and a later related post can send it', () => {
  fillTheHour()
  wait(59)
  expect(say('claude', hit(post('b'), 'new', 90))).toEqual(['capped'])
  expect(emails).toHaveLength(5)
  expect(caps).toBe(1)
  expect(open().at(-1)).toMatchObject({ id: 6, waiting: false, firstEmailAt: null })
  wait(2)
  expect(say('claude', hit(post('b'), 'same', 90, { event: 'e6' }))).toEqual(['email'])
  expect(emails.at(-1)).toMatchObject({ eventId: 6, kind: 'first' })
})

test('the eleventh email in a day is held', () => {
  for (let i = 0; i < 10; i++) {
    if (i) wait(150)
    emailedEvent()
  }
  wait(30)
  expect(say('claude', hit(post('b'), 'new', 90, { area: 'center' }))).toEqual(['capped'])
  expect(caps).toBe(1)
  expect(open().at(-1)).toMatchObject({ firstEmailAt: null })
  wait(61)
  expect(say('claude', hit(post('b'), 'same', 90, { area: 'center' }))).toEqual(['email'])
})

test('two weak reports held by the cap are not forgotten', () => {
  // The daily cap: under the hourly one, every report is also too close to an alert.
  for (let i = 0; i < 10; i++) {
    if (i) wait(150)
    emailedEvent()
  }
  wait(61)
  say('claude', hit(post('b'), 'new', 40, { area: 'center' }))
  expect(say('claude', hit(post('c'), 'same', 40, { area: 'center' }))).toEqual(['capped'])
  expect(caps).toBe(1)
  wait(15)
  expect(open().filter(e => e.firstEmailAt === null)).toMatchObject([{ waiting: false }])
})

test('a held all-clear calls onCap once', () => {
  fillTheHour()
  say('claude', officialClear(post('b')))
  clock += 20_000
  settleClears(d)
  settleClears(d)
  expect(caps).toBe(1)
  expect(emails).toHaveLength(5)
  expect(open()).toHaveLength(5)
  expect(open().every(e => e.secondKind === null && e.clearedAt === null)).toBe(true)
  wait(60)
  expect(say('gemini', officialClear(post('b')))).toEqual(['email'])
})

// Saving

test('every post asked about is logged and leaves the queue of that engine', () => {
  const [listed, unlisted, notAsked] = [post('a'), post('a'), post('a')]
  const asked = clock
  clock += 4000
  applyAnswer(d, { by: 'claude', askedAt: asked, posts: [listed, unlisted], hits: [hit(listed, 'new', 90, { official: true })] })
  expect(row('claude', listed)).toStrictEqual({
    by: 'claude', source: 'a', postId: '0', kind: 'new', area: 'north', when: 'now', sure: 90, title: 'כותרת 0', official: true,
    eventId: 1, outcome: 'email', askedAt: asked, answeredAt: clock,
  })
  expect(row('claude', unlisted)).toStrictEqual({
    by: 'claude', source: 'a', postId: '1', kind: null, area: 'unknown', when: 'unclear', sure: 0, title: '', official: false,
    eventId: null, outcome: 'none', askedAt: asked, answeredAt: clock,
  })
  expect(s.queued('claude')).toEqual([notAsked])
  expect(s.queued('gemini')).toHaveLength(3)
})

test('the kind an engine gave is logged, not what it became', () => {
  emailedEvent()
  const p = post('b')
  say('claude', hit(p, 'new', 90))
  expect(row('claude', p)).toMatchObject({ kind: 'new', outcome: 'waits_for_official' })
})

test('the first of two hits for one post counts', () => {
  const p = post('a')
  applyAnswer(d, { by: 'claude', askedAt: clock, posts: [p], hits: [hit(p, 'new', 10), hit(p, 'new', 90)] })
  expect(row('claude', p).outcome).toBe('below_bar')
  expect(emails).toEqual([])
})

test('a crash in the middle saves nothing', () => {
  emailedEvent()
  const about = [post('a'), post('b')]
  d.queueEmail = () => { throw new Error('stop') }
  // The all-clear is decided before the new event breaks.
  expect(() => say('claude', officialClear(about[0]!), hit(about[1]!, 'same', 90, { area: 'center' }))).toThrow('stop')
  expect(open()).toMatchObject([{ id: 1, clearedAt: null }])
  expect(s.answerFor('claude', about[0]!)).toBeNull()
  expect(s.queued('claude')).toEqual(about)
  expect(asked).toEqual([])
})

test('onCap is not called when nothing was saved', () => {
  fillTheHour()
  vi.spyOn(s, 'leaveQueue').mockImplementation(() => { throw new Error('stop') })
  expect(() => say('claude', hit(post('b'), 'bigger', 90, { official: true }))).toThrow('stop')
  expect(caps).toBe(0)
})

test('askNow and onCap come after everything is saved', () => {
  emailedEvent()
  const p = post('a')
  d.askNow = () => { expect(s.queued('claude')).toEqual([]); asked.push('gemini') }
  say('claude', officialClear(p))
  expect(asked).toEqual(['gemini'])
})

test('what fails after the save is reported, not thrown, and stops nothing else', () => {
  fillTheHour()
  const errors: unknown[] = []
  d.onError = error => { errors.push(error) }
  d.onCap = () => { throw new Error('cap') }
  d.askNow = () => { throw new Error('ask') }
  const [a, b] = [post('b'), post('b')]
  expect(say('claude', officialClear(a), hit(b, 'bigger', 90, { official: true }))).toEqual(['waits_for_engine', 'capped'])
  expect(errors).toEqual([new Error('ask'), new Error('cap')])
  expect(s.queued('claude')).toEqual([])
})

test('a restart between any two steps loses nothing', () => {
  const folder = mkdtempSync(join(tmpdir(), 'alert-'))
  const restart = () => { d = { ...d, store: s = new Store(join(folder, 'alert.db')) } }
  try {
    restart()
    say('claude', hit(post('a'), 'new', 40))
    restart()
    say('gemini', hit(post('b'), 'new', 50))
    expect(kinds()).toEqual(['first'])
    restart()
    const p = post('a')
    say('claude', clear(p))
    restart()
    say('claude', clear(post('b')))
    expect(kinds()).toEqual(['first'])
    restart()
    clock += 20_000
    settleClears(d)
    expect(kinds()).toEqual(['first', 'cleared'])
    restart()
    settleClears(d)
    expect(kinds()).toEqual(['first', 'cleared'])
  } finally {
    rmSync(folder, { recursive: true, force: true })
  }
})

// Anything an engine can say, in any order

test('2,000 random runs keep the limits and lose no strong report', () => {
  const random = mulberry32(20261222)
  const below = (n: number) => Math.floor(random() * n)
  const pick = <T>(from: readonly T[]): T => from[below(from.length)]!
  const seen = new Set<Outcome>()
  const d0 = d
  const lost: object[] = []
  const repeated: object[] = []

  for (let run = 0; run < 2000; run++) {
    s = new Store(':memory:')
    const known: Post[] = []
    const logged: Logged[] = []
    const told = new Map<number, number>()        // when the first email of each event went out
    let hits: Hit[] = []
    const queueEmail = (r: EmailRequest) => {
      if (r.kind === 'first') {
        if (repeats(r, hits.find(h => h.post === r.post)!, logged)) repeated.push({ run, ...r })
        told.set(r.eventId, clock)
      }
      d0.queueEmail(r)
    }
    const { logAnswer } = s
    s.logAnswer = answer => {
      const entry = { row: answer, at: known.find(p => p.source === answer.source && p.id === answer.postId)!.at }
      const names = hits.some(h => h.post.source === answer.source && h.post.id === answer.postId && h.event !== null)
      const planned = hits.some(h => h.post.source === answer.source && h.post.id === answer.postId && h.planned)
      if (answer.outcome === 'planned' ? !planned : isLost(entry, logged, told, names)) lost.push({ run, ...entry })
      logged.push(entry)
      logAnswer.call(s, answer)
    }
    d = { ...d0, store: s, queueEmail }
    emails = []
    const at: number[] = []                       // when each email went out
    const count = () => { while (at.length < emails.length) at.push(clock) }

    for (let step = 0; step < 8; step++) {
      clock += below(3) ? below(MINUTE) : below(6) ? below(25 * MINUTE) : HOUR + below(3 * HOUR)
      unavailable = new Set(below(4) ? [] : [pick(['claude', 'gemini'] as const)])
      const about = new Set<Post>()
      for (let i = 1 + below(3); i > 0; i--) {
        if (!known.length || below(2)) known.push(post(pick(['a', 'b', 'c']), below(8) ? below(10) : below(60), pick(['ירי', 'ירי!', 'חדירה', 'חזלש'])))
        about.add(below(2) ? known.at(-1)! : pick(known))
      }
      const by: By = below(12) ? pick(['claude', 'gemini'] as const) : 'words'
      hits = [...about].filter(() => below(8)).map(p => hit(p, pick(['new', 'new', 'same', 'bigger', 'cleared'] as const), pick([20, 35, 50, 70, 90]), {
        event: pick([null, `e${1 + below(6)}`, `e${1 + below(6)}`, `p${below(4)}`]),
        like: below(8) ? null : `a${1 + below(6)}`, planned: !below(12),
        area: pick(['north', 'north', 'west_bank', 'gaza_border', 'east', 'center', 'unknown'] as const),
        when: pick(['now', 'now', 'now', 'earlier', 'unclear'] as const satisfies readonly When[]), official: !below(3),
      }))
      applyAnswer(d, { by, askedAt: clock, posts: [...about], hits })
      count()

      for (const h of hits) seen.add(row(by, h.post).outcome)
      if (below(2)) {
        clock += below(25_000)
        settleClears(d)
        count()
      }
    }

    const perEvent = new Map<number, string[]>()
    for (const e of emails) perEvent.set(e.eventId, [...perEvent.get(e.eventId) ?? [], e.kind])
    for (const kinds of perEvent.values()) expect(['first', 'first bigger', 'first cleared']).toContain(kinds.join(' '))
    for (const t of at) {
      expect(at.filter(other => other <= t && other > t - HOUR).length).toBeLessThanOrEqual(5)
      expect(at.filter(other => other <= t && other > t - 24 * HOUR).length).toBeLessThanOrEqual(10)
    }
  }
  expect(lost).toEqual([])
  expect(repeated).toEqual([])
  // The runs reached every way an answer can end.
  expect([...seen].sort()).toEqual(['already_sent', 'below_bar', 'capped', 'earlier', 'email', 'none', 'planned', 'similar', 'too_close', 'too_old',
    'waits_for_channel', 'waits_for_engine', 'waits_for_official'])
}, 120_000)

interface Logged { row: AnswerRow; at: number }         // at: the post's time

const sameArea = (a: Area, b: Area) => a === b || a === 'unknown' || b === 'unknown'
const samePost = (a: AnswerRow, b: AnswerRow) => a.source === b.source && a.postId === b.postId
// The area of the report that sent the first email, or else the first known one. Without what was said about one post, when
// that is left out of the event.
function areaOf(event: Logged[]): Area {
  const sender = event.find(x => x.row.outcome === 'email')?.row.area ?? 'unknown'
  return sender !== 'unknown' ? sender : event.find(x => x.row.area !== 'unknown')?.row.area ?? 'unknown'
}

// Whether a sure, fresh report was kept silent although nobody was told about its attack. `names`: the hit names an event.
function isLost({ row, at }: Logged, before: Logged[], told: Map<number, number>, names: boolean): boolean {
  const { by, kind, area, outcome } = row
  const sure = by === 'words' || (row.when === 'now' && row.sure >= BARS[by])
  if (!sure || kind === null || kind === 'cleared' || clock - at >= 30 * MINUTE || outcome === 'capped') return false
  // Whether people were alerted about the event, with no all-clear since, and another post reported it within the hour.
  const close = (id: number | null) => id !== null && told.has(id)
    && s.openEvents(at).some(e => e.id === id && e.secondKind !== 'cleared')
    && before.some(x => x.row.eventId === id && !samePost(x.row, row) && Math.abs(x.at - at) < HOUR)
  // Like an alert of the last week, and not sure enough with 35 taken off.
  if (outcome === 'similar') return by === 'words' || row.sure - 35 >= BARS[by] || !told.size
  // So soon after an alert, only a report that plainly fits must send another.
  if (outcome === 'too_close') return by === 'words' || row.sure >= 80 || ![...told.keys()].some(close)
  const event = before.filter(x => x.row.eventId === row.eventId)
  const alerted = (x: AnswerRow) => x.outcome === 'email' && x.kind !== 'cleared'
  if (alerted(row) || event.some(x => samePost(x.row, row) && alerted(x.row))) return false
  const toldAt = told.get(row.eventId ?? -1)
  if (toldAt === undefined) return true
  const others = event.filter(x => !samePost(x.row, row))
  // So is a "same" that names an event soon after its all-clear.
  const cleared = s.openEvents(at).find(e => e.id === row.eventId && e.secondKind === 'cleared')
  if (kind === 'same' && names && cleared && at - cleared.clearedAt! < HOUR) return false
  // An engine that names the event soon after its alert is believed, whatever the area.
  if (!sameArea(areaOf(others), area)) return kind === 'new' || !close(row.eventId)
  // "Same" and "bigger" mean the event itself, however long ago its last report was.
  if (kind !== 'new') return false
  const limit = areaOf(others) === 'unknown' ? 10 * MINUTE : HOUR
  // Reports after this one count only when people were told after it, too.
  return !others.some(x => (x.at <= at || toldAt >= at) && Math.abs(x.at - at) < limit)
}

// Whether another event in the same known area already got its first email, about a post less than an hour away. After an
// all-clear that is right.
function repeats(r: EmailRequest, hit: Hit, before: Logged[]): boolean {
  const events = s.openEvents(clock)
  const area = hit.area !== 'unknown' ? hit.area : events.find(e => e.id === r.eventId)!.area
  return area !== 'unknown' && emails.some(earlier => {
    const event = events.find(e => e.id === earlier.eventId)
    if (earlier.kind !== 'first' || !event || (event.secondKind === 'cleared' && r.post.at > event.clearedAt!)) return false
    const others = before.filter(x => x.row.eventId === event.id && !(x.row.source === r.post.source && x.row.postId === r.post.id))
    return areaOf(others) === area && Math.abs(earlier.post.at - r.post.at) < HOUR
  })
}

// A small seeded generator, so that a failing run can be repeated.
function mulberry32(seed: number): () => number {
  return () => {
    seed = (seed + 0x6D2B79F5) | 0
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}
