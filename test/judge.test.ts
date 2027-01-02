import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, expect, test } from 'vitest'
import { answerSchema, bar, buildInput, EngineError, readHits, readJudgeConfig } from '../src/judge.ts'
import type { EventRow, Post, RecentAlert } from '../src/store.ts'

const dir = mkdtempSync(join(tmpdir(), 'judge-'))
afterAll(() => rmSync(dir, { recursive: true }))

const shipped = () => JSON.parse(readFileSync('config/judge.json', 'utf8'))
function readChanged(change: (config: any) => void) {
  const config = shipped()
  change(config)
  const path = join(dir, 'judge.json')
  writeFileSync(path, JSON.stringify(config))
  return readJudgeConfig(path)
}

test('the shipped dials and limits', () => {
  expect(readJudgeConfig('config/judge.json')).toEqual({
    claude: {
      dial: 50, middle: 45, model: 'claude-haiku-5-5', effort: 'low', dailyCalls: 400, slowAfterCalls: 250,
      timeoutSeconds: 20, maxBudgetUsd: 0.02,
    },
    gemini: {
      dial: 50, middle: 80, model: 'gemini-3.5-flash-lite', effort: 'minimal', dailyCalls: 400, slowAfterCalls: 250,
      timeoutSeconds: 45, googleDailyLimit: null, maxOutputTokens: 4000,
    },
    openEventGapSeconds: 30, slowGapSeconds: 300,
  })
})

// What Gemini gave on 24 Dec 2026 under the new rule: 0 to a road closed over a suspicious car, 85 to 95 to first reports of real events.
test('the shipped Gemini dial is between a suspicious car and a real event', () => {
  const { dial, middle } = readJudgeConfig('config/judge.json').gemini
  expect(bar(dial, middle)).toBeGreaterThan(0)
  expect(bar(dial, middle)).toBeLessThanOrEqual(85)
})

test('a Google limit of 250 gives 200 calls and slows after 125', () => {
  const { gemini, claude } = readChanged(c => { c.gemini.googleDailyLimit = 250 })
  expect([gemini.dailyCalls, gemini.slowAfterCalls]).toEqual([200, 125])
  expect([claude.dailyCalls, claude.slowAfterCalls]).toEqual([400, 250])
})

test('a high Google limit leaves the cap, and both numbers round down', () => {
  const high = readChanged(c => { c.gemini.googleDailyLimit = 1000 }).gemini
  expect([high.dailyCalls, high.slowAfterCalls]).toEqual([400, 250])
  const odd = readChanged(c => { c.gemini.googleDailyLimit = 99 }).gemini
  expect([odd.dailyCalls, odd.slowAfterCalls]).toEqual([79, 49])
})

test('a dial may be 0, 100 or a fraction', () => {
  for (const dial of [0, 12.5, 100]) expect(readChanged(c => { c.claude.dial = dial }).claude.dial).toBe(dial)
})

test('the lowest middle and Google limit are accepted', () => {
  expect(readChanged(c => { c.gemini.middle = 10 }).gemini.middle).toBe(10)
  expect(readChanged(c => { c.gemini.googleDailyLimit = 10 }).gemini.dailyCalls).toBe(8)
})

test.each<[string, (c: any) => void]>([
  ['claude.dial', c => { c.claude.dial = 101 }],
  ['claude.dial', c => { c.claude.dial = '50' }],
  ['gemini.middle', c => { c.gemini.middle = 9.9 }],
  ['gemini.middle', c => { c.gemini.middle = 101 }],
  ['claude.model', c => { c.claude.model = '' }],
  ['gemini.effort', c => { delete c.gemini.effort }],
  ['claude.dailyCalls', c => { c.claude.dailyCalls = 0 }],
  ['gemini.slowAfterCalls', c => { c.gemini.slowAfterCalls = 2.5 }],
  ['claude.timeoutSeconds', c => { c.claude.timeoutSeconds = null }],
  ['claude.maxBudgetUsd', c => { c.claude.maxBudgetUsd = 0 }],
  ['gemini.googleDailyLimit', c => { c.gemini.googleDailyLimit = 9 }],
  ['gemini.googleDailyLimit', c => { delete c.gemini.googleDailyLimit }],
  ['gemini.maxOutputTokens', c => { c.gemini.maxOutputTokens = -5 }],
  ['openEventGapSeconds', c => { c.openEventGapSeconds = 0 }],
  ['slowGapSeconds', c => { delete c.slowGapSeconds }],
  ['claude', c => { delete c.claude }],
])('a bad %s is refused by name', (name, change) => {
  expect(() => readChanged(change)).toThrow(`judge config: ${name} `)
})

test.each([[0, 45, Infinity], [1, 45, 100], [50, 45, 45], [75, 45, 27.5], [100, 45, 10], [1, 60, 100], [50, 60, 60], [75, 60, 35], [100, 60, 10]])(
  'bar(%d, %d) is %d', (dial, middle, expected) => {
    expect(bar(dial, middle)).toBe(expected)
  })

test('the bar never rises as the dial goes up', () => {
  for (const middle of [10, 45, 60, 100])
    for (let dial = 2; dial <= 100; dial++) expect(bar(dial, middle)).toBeLessThanOrEqual(bar(dial - 1, middle))
})

test('a fractional middle is exactly the bar at dial 50', () => {
  expect(bar(50, 10.2)).toBe(10.2)
})

test('a dial under 1 is no stricter than dial 1', () => {
  expect(bar(0.5, 45)).toBe(100)
})

const at = (time: string) => Date.parse(`2026-11-30T${time}:00+02:00`)
const post = (id: string, time: string, text: string, source = 'israel1'): Post =>
  ({ source, id, at: at(time), text, url: `https://example.org/${id}` })
const event = (id: number, opened: string, last: string): EventRow => ({
  id, title: `אירוע ${id}`, area: 'west_bank', openedAt: at(opened), lastRelatedAt: at(last), waiting: false, closed: false,
  firstEmailAt: null, clearedAt: null, secondKind: null,
})

test('the input has its keys in order, Israel times and one space for each run of white space', () => {
  const asked = post('2', '17:27', 'ירי\n\n  בתקוע', 'lelotsenzura')
  const input = buildInput(at('17:28'), [asked], [event(12, '17:23', '17:27')], [post('1', '17:23', 'דיווח\tראשוני'), asked],
    [{ eventId: 7, title: 'ירי בגולן', area: 'north', at: at('17:23') - 3 * 24 * 3600_000 }])
  expect(input).toBe(JSON.stringify({
    now: '30/11 17:28',
    open_events: [{ event: 'e12', title: 'אירוע 12', opened: '17:23', last: '17:27' }],
    recent_alerts: [{ alert: 'a7', at: '27/11 17:23', area: 'north', title: 'ירי בגולן' }],
    background: [{ at: '17:23', source: 'israel1', text: 'דיווח ראשוני' }],
    posts: [{ id: 0, at: '17:27', source: 'lelotsenzura', text: 'ירי בתקוע' }],
  }))
})

test('an event that was ruled out says since when, but not while the all-clear still waits', () => {
  const cleared = { ...event(1, '16:12', '16:18'), firstEmailAt: at('16:13'), clearedAt: at('16:18') }
  const input = JSON.parse(buildInput(at('16:46'), [], [{ ...cleared, secondKind: 'cleared' }, cleared], [], []))
  expect(input.open_events.map((e: any) => e.cleared)).toEqual(['16:18', undefined])
})

test('the date and time are Israel time across midnight', () => {
  const now = Date.parse('2026-12-31T22:05:00Z')
  expect(JSON.parse(buildInput(now, [], [], [], [])).now).toBe('01/01 00:05')
})

test('the input cuts posts to 300 characters and background to 200, never inside a surrogate pair', () => {
  const input = JSON.parse(buildInput(at('17:28'),
    [post('1', '17:00', 'א'.repeat(400)), post('2', '17:00', 'a'.repeat(299) + '🔥')], [],
    [post('3', '17:00', 'ב'.repeat(400)), post('4', '17:00', 'b'.repeat(198) + '🔥b')], []))
  expect(input.posts.map((p: any) => p.text)).toEqual(['א'.repeat(300), 'a'.repeat(299)])
  expect(input.background.map((p: any) => p.text)).toEqual(['ב'.repeat(200), 'b'.repeat(198) + '🔥'])
})

test('the input has at most 10 open events, those with the latest related post', () => {
  const events = Array.from({ length: 12 }, (_, i) => event(i + 1, '16:00', `17:${String(30 - i).padStart(2, '0')}`))
  const input = JSON.parse(buildInput(at('17:40'), [], events, [], []))
  expect(input.open_events.map((e: any) => e.event)).toEqual(['e10', 'e9', 'e8', 'e7', 'e6', 'e5', 'e4', 'e3', 'e2', 'e1'])
})

test('the input has at most 20 recent alerts, the newest', () => {
  const alerts = Array.from({ length: 22 }, (_, i): RecentAlert => ({ eventId: i + 1, title: 'x', area: 'north', at: at('10:00') + i }))
  const input = JSON.parse(buildInput(at('17:40'), [], [], [], alerts))
  expect(input.recent_alerts.map((a: any) => a.alert)).toEqual(Array.from({ length: 20 }, (_, i) => `a${i + 3}`))
})

test('the alert a report is like is kept only as "a" and a number', () => {
  const like = (value: unknown) => readHits({ hits: [{ ...entry, like: value }] }, asked).hits[0]!.like
  expect(['a12', 'e12', 'a', 'a1 x', 12, undefined].map(like)).toEqual(['a12', null, null, null, null, null])
})

test('only a real true makes a report planned', () => {
  const planned = (value: unknown) => readHits({ hits: [{ ...entry, planned: value }] }, asked).hits[0]!.planned
  expect([true, false, 'true', 1, undefined].map(planned)).toEqual([true, false, false, false, false])
})

test('the schema is the tested one', () => {
  expect(JSON.stringify(answerSchema)).toBe('{"type":"object","properties":{"hits":{"type":"array","items":{"type":"object","properties":{"id":{"type":"integer"},"kind":{"type":"string","enum":["new","same","bigger","cleared"]},"event":{"type":["string","null"]},"like":{"type":["string","null"]},"planned":{"type":"boolean"},"area":{"type":"string","enum":["north","west_bank","gaza_border","east","center","neighbor","whole_country","other","unknown"]},"when":{"type":"string","enum":["now","earlier","unclear"]},"sure":{"type":"integer"},"title":{"type":"string"},"official":{"type":"boolean"}},"required":["id","kind","event","like","planned","area","when","sure","title","official"]}}},"required":["hits"]}')
})

const asked = [post('a', '17:00', 'סוד ראשון'), post('b', '17:01', 'סוד שני')]
const entry = { id: 0, kind: 'new', event: null, like: null, planned: false, area: 'north', when: 'now', sure: 80, title: 'ירי בצפון', official: false }

test.each(['neighbor', 'whole_country', 'other'])('the area %s is kept', area => {
  expect(readHits({ hits: [{ ...entry, area }] }, asked).hits).toMatchObject([{ area }])
})

test('a good entry becomes a hit on its post', () => {
  const { id, ...fields } = entry
  expect(readHits({ hits: [{ ...entry, id: 1, event: 'p0', official: true }] }, asked))
    .toEqual({ hits: [{ ...fields, event: 'p0', official: true, post: asked[1] }], dropped: [] })
})

test('an id may be a string of digits, and a score a fraction', () => {
  const { hits } = readHits({ hits: [{ ...entry, id: '1', sure: 1.5 }] }, asked)
  expect(hits.map(hit => [hit.post, hit.sure])).toEqual([[asked[1], 1.5]])
})

test('a broken entry is dropped and the rest are kept', () => {
  const broken = [
    null, 'text', [], { ...entry, kind: 'maybe' }, { ...entry, id: 2 }, { ...entry, id: -1 }, { ...entry, id: 0.5 },
    { ...entry, id: '1.0' }, { ...entry, id: null }, { ...entry, sure: 0 }, { ...entry, sure: 101 }, { ...entry, sure: 'high' },
    { ...entry, sure: NaN },
  ]
  const { hits, dropped } = readHits({ hits: [...broken, { ...entry, id: 1 }, { ...entry, id: 1, sure: 99 }] }, asked)
  expect(hits.map(hit => [hit.post, hit.sure])).toEqual([[asked[1], 80]])
  expect(dropped).toHaveLength(broken.length + 1)
  expect(dropped.join()).not.toContain('סוד')
  expect(dropped.join()).not.toContain('maybe')
})

test('a broken entry leaves its id free', () => {
  const { hits, dropped } = readHits({ hits: [{ ...entry, sure: 0 }, entry] }, asked)
  expect(hits).toHaveLength(1)
  expect(dropped).toHaveLength(1)
})

test('a missing event, title or official becomes null, "" or false; a bad area becomes unknown and a bad time unclear', () => {
  const { hits } = readHits({ hits: [{ id: 0, kind: 'same', sure: 50 }] }, asked)
  expect(hits).toEqual([{
    post: asked[0], kind: 'same', event: null, like: null, planned: false, area: 'unknown', when: 'unclear', sure: 50, title: '', official: false,
  }])
  const [bad] = readHits({ hits: [{ ...entry, event: 'e1; x', area: 'mars', when: 'soon', title: 7, official: 'true' }] }, asked).hits
  expect(bad).toMatchObject({ event: null, area: 'unknown', when: 'unclear', title: '', official: false })
})

test('a title is one line without invisible characters, cut to 60', () => {
  const title = (text: string) => readHits({ hits: [{ ...entry, title: text }] }, asked).hits[0]!.title
  expect(title(' ירי\r\n\u2028בצומת\u202e \u200f\u2066אורים\u0000\u0007\ufeff ')).toBe('ירי בצומת אורים')
  expect(title('א'.repeat(80))).toBe('א'.repeat(60))
  expect(title('a'.repeat(59) + '🔥')).toBe('a'.repeat(59))
})

test.each([null, undefined, 'hits', [], {}, { hits: 'none' }, { hits: {} }])('no hits list at all throws bad_answer: %j', raw => {
  expect(() => readHits(raw, asked)).toThrow(EngineError)
  expect(() => readHits(raw, asked)).toThrow(expect.objectContaining({ reason: 'bad_answer' }))
})

test('an engine error carries its reason', () => {
  const error = new EngineError('timeout')
  expect(error).toBeInstanceOf(Error)
  expect([error.name, error.reason, error.message]).toEqual(['EngineError', 'timeout', 'timeout'])
  expect(new EngineError('busy', 'the server is busy').message).toBe('the server is busy')
})
