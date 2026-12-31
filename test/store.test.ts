import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { beforeEach, expect, test } from 'vitest'
import { HOUR, MINUTE } from '../src/clock.ts'
import { Store, type AnswerRow, type EventRow, type Post } from '../src/store.ts'

const DAY = 24 * HOUR
const NOW = 1000 * DAY

let s: Store
beforeEach(() => { s = new Store(':memory:') })

const post = (source: string, id: string, at = 0, text = `${source} ${id}`): Post =>
  ({ source, id, at, text, url: `https://t.me/${source}/${id}` })
const q = (source: string, id: string, text?: string, at = 0) => ({ post: post(source, id, at, text), queue: true })
const ids = (posts: Post[]) => posts.map(p => p.id)

const event = (change: Partial<Omit<EventRow, 'id'>> = {}): Omit<EventRow, 'id'> => ({
  title: 'ירי', area: 'north', openedAt: NOW, lastRelatedAt: NOW, waiting: false, closed: false,
  firstEmailAt: null, clearedAt: null, secondKind: null, ...change,
})
const answer = (p: Post, change: Partial<AnswerRow> = {}): AnswerRow => ({
  by: 'claude', source: p.source, postId: p.id, kind: 'new', area: 'north', when: 'now', sure: 80, title: 'ירי',
  official: false, eventId: null, outcome: 'none', askedAt: NOW, answeredAt: NOW, ...change,
})
const email = (eventId: number, createdAt = NOW) =>
  ({ eventId, kind: 'first' as const, subject: 'subject', html: '<p>html</p>', text: 'text', createdAt })

test('a post is stored once per source and id, and an edit is ignored', () => {
  expect(s.addPosts([q('a', '1'), q('b', '1')], 0)).toHaveLength(2)
  expect(s.addPosts([q('a', '1', 'edited')], 1)).toEqual([])
  expect(s.queued('claude').map(x => x.text)).not.toContain('edited')
  expect(s.addPosts([q('a', '2'), q('a', '2', 'edited')], 2)).toEqual([post('a', '2')])
})

test('a source is known once it has a post', () => {
  expect(s.hasSource('a')).toBe(false)
  s.addPosts([{ post: post('a', '1'), queue: false }], 0)
  expect(s.hasSource('a')).toBe(true)
  expect(s.hasSource('b')).toBe(false)
})

test('each engine has its own queue, oldest first', () => {
  s.addPosts([q('a', '2', 'late', 20), q('a', '1', 'early', 10), { post: post('a', '3', 5), queue: false }], 0)
  expect(ids(s.queued('claude'))).toEqual(['1', '2'])
  expect(s.queued('gemini')).toEqual([post('a', '1', 10, 'early'), post('a', '2', 20, 'late')])
  s.leaveQueue('claude', [post('a', '1')], 'answered')
  s.leaveQueue('claude', [post('a', '2')], 'failed')
  expect(s.queued('claude')).toEqual([])
  expect(ids(s.queued('gemini'))).toEqual(['1', '2'])
  s.leaveQueue('gemini', [post('a', '1')], 'expired')
  expect(ids(s.queued('gemini'))).toEqual(['2'])
})

test('unanswered: queued once, newer than the given time, and answered by nobody', () => {
  const at = (id: string, minutes: number) => q('a', id, undefined, NOW - minutes * MINUTE)
  s.addPosts([at('old', 30), at('failed', 20), at('waiting', 10), at('answered', 5), at('by words', 4), at('new', 0)], NOW)
  s.addPosts([{ post: post('a', 'not queued', NOW), queue: false }, { post: post('b', 'answered', NOW), queue: true }], NOW)
  s.leaveQueue('claude', [post('a', 'failed'), post('a', 'waiting')], 'failed')
  s.leaveQueue('gemini', [post('a', 'failed')], 'expired')
  s.logAnswer(answer(post('a', 'answered'), { kind: null }))
  s.logAnswer(answer(post('a', 'by words'), { by: 'words' }))
  expect(s.unanswered(NOW - 30 * MINUTE).map(({ post, queuedFor }) => [post.source, post.id, queuedFor])).toEqual([
    ['a', 'failed', []], ['a', 'waiting', ['gemini']], ['a', 'new', ['claude', 'gemini']], ['b', 'answered', ['claude', 'gemini']],
  ])
  expect(s.unanswered(NOW - 1)[0]!.post).toEqual(at('new', 0).post)
})

test('lastPostId compares numbers', () => {
  expect(s.lastPostId('a')).toBeNull()
  s.addPosts([q('a', 'https://x/999'), q('a', '12x'), q('a', '')], 0)
  expect(s.lastPostId('a')).toBeNull()
  s.addPosts([q('a', '99'), q('a', '100'), q('b', '500')], 0)
  expect(s.lastPostId('a')).toBe('100')
  s.addPosts([q('a', '90071992547409930'), q('a', '90071992547409931')], 0)
  expect(s.lastPostId('a')).toBe('90071992547409931')
})

test('background is the newest 40 that passed the word check, oldest first, without the given ones', () => {
  const posts = Array.from({ length: 44 }, (_, i) => q('a', String(i), undefined, i))
  s.addPosts([...posts, { post: post('a', 'unchecked', 43), queue: false }], 0)
  s.leaveQueue('claude', [post('a', '42')], 'answered')
  expect(ids(s.background(0, [post('a', '43'), post('b', '41')]))).toEqual(Array.from({ length: 40 }, (_, i) => String(i + 3)))
  expect(ids(s.background(42, []))).toEqual(['42', '43'])
})

test('an event comes back as it was stored, and takes any change', () => {
  const id = s.insertEvent(event({ waiting: true }))
  expect(s.openEvents(NOW)).toStrictEqual([{ id, ...event({ waiting: true }) }])
  s.updateEvent(id, {})
  s.updateEvent(id, { waiting: false, firstEmailAt: 5, clearedAt: 6, secondKind: 'cleared' })
  expect(s.openEvents(NOW)).toStrictEqual([{ id, ...event({ firstEmailAt: 5, clearedAt: 6, secondKind: 'cleared' }) }])
  s.updateEvent(id, { clearedAt: null })
  expect(s.openEvents(NOW)[0]!.clearedAt).toBeNull()
})

test('an event is open until 12 h after its last related post', () => {
  s.insertEvent(event())
  expect(s.openEvents(NOW + 12 * HOUR - 1)).toHaveLength(1)
  expect(s.openEvents(NOW + 12 * HOUR)).toEqual([])
  expect(s.openEvents(NOW - HOUR)).toHaveLength(1)
})

test('a waiting event is open for 10 minutes, and a closed one not at all', () => {
  s.insertEvent(event({ waiting: true }))
  s.insertEvent(event({ closed: true }))
  expect(s.openEvents(NOW)).toHaveLength(1)
  expect(s.openEvents(NOW + 10 * MINUTE - 1)).toHaveLength(1)
  expect(s.openEvents(NOW + 10 * MINUTE)).toEqual([])
})

test('open events come with the newest related post last', () => {
  const late = s.insertEvent(event({ lastRelatedAt: NOW }))
  const early = s.insertEvent(event({ lastRelatedAt: NOW - HOUR }))
  expect(s.openEvents(NOW).map(e => e.id)).toEqual([early, late])
})

test('an answer is found by who gave it and its post, the latest one first', () => {
  const p = post('a', '1')
  expect(s.answerFor('claude', p)).toBeNull()
  expect(s.eventOf(p)).toBeNull()
  const unlisted = answer(p, { by: 'gemini', kind: null, sure: 0, outcome: 'none' })
  s.logAnswer(answer(p, { eventId: 1, official: true, answeredAt: NOW }))
  s.logAnswer(unlisted)
  expect(s.answerFor('gemini', p)).toStrictEqual(unlisted)
  expect(s.answerFor('claude', p)).toStrictEqual(answer(p, { eventId: 1, official: true }))
  expect(s.answerFor('words', p)).toBeNull()
  s.logAnswer(answer(p, { by: 'gemini', eventId: 2, answeredAt: NOW + 1 }))
  s.logAnswer(answer(p, { eventId: null, answeredAt: NOW + 2 }))
  expect(s.eventOf(p)).toBe(2)
  expect(s.answerFor('claude', p)!.answeredAt).toBe(NOW + 2)
  expect(s.eventOf(post('b', '1'))).toBeNull()
})

test('waiting reports are the waits_ answers of an event with their posts, oldest post first', () => {
  const early = post('a', '1', 10), late = post('b', '2', 20)
  s.addPosts([{ post: late, queue: true }, { post: early, queue: true }], 0)
  const second = answer(late, { eventId: 7, outcome: 'waits_for_channel' })
  const first = answer(early, { eventId: 7, outcome: 'waits_for_engine' })
  for (const row of [second, first, answer(early, { eventId: 7, outcome: 'email' }), answer(late, { eventId: 8, outcome: 'waits_for_official' })])
    s.logAnswer(row)
  expect(s.waitingReports(7)).toStrictEqual([{ row: first, post: early }, { row: second, post: late }])
})

test('reports are all answers of an event with their posts, in the order they came', () => {
  const early = post('a', '1', 10), late = post('b', '2', 20)
  s.addPosts([{ post: late, queue: true }, { post: early, queue: true }], 0)
  const first = answer(late, { eventId: 7, outcome: 'email' })
  const second = answer(early, { eventId: 7, by: 'gemini', kind: 'same', official: true })
  for (const row of [first, second, answer(late, { eventId: 8 }), answer(early)]) s.logAnswer(row)
  expect(s.reports(7)).toStrictEqual([{ row: first, post: late }, { row: second, post: early }])
  expect(s.reports(9)).toEqual([])
})

test('unsent emails are the new and drafted ones, oldest first', () => {
  const late = s.insertEmail(email(1, 20))
  const early = s.insertEmail(email(1, 10))
  const sent = s.insertEmail(email(2, 5))
  const failed = s.insertEmail(email(3, 30))
  s.updateEmail(sent, { state: 'sent', sentAt: 6 })
  s.updateEmail(failed, { state: 'failed', attempts: 3 })
  s.updateEmail(late, { state: 'drafted', broadcastId: 'b-1' })
  s.updateEmail(late, {})
  expect(s.unsentEmails()).toStrictEqual([
    { id: early, ...email(1, 10), state: 'new', broadcastId: null, sentAt: null, attempts: 0 },
    { id: late, ...email(1, 20), state: 'drafted', broadcastId: 'b-1', sentAt: null, attempts: 0 },
  ])
  expect(s.countEmails(0)).toBe(3)
  expect(s.countEmails(10)).toBe(2)
  expect(s.countEmails(11)).toBe(1)
})

test('the last alerts are the first emails that went out, newest post first, with the post that sent each', () => {
  s.addPosts(['1', '2', '3', '4', '5'].map(id => q('a', id, undefined, Number(id))), 0)
  const alert = (eventId: number, state: 'sent' | 'failed' | 'new' = 'sent') => {
    s.logAnswer(answer(post('a', '5'), { eventId, outcome: 'waits_for_channel' }))
    s.logAnswer(answer(post('a', String(eventId)), { eventId, outcome: 'email' }))
    s.updateEmail(s.insertEmail({ ...email(eventId), subject: `alert ${eventId}` }), { state })
  }
  alert(3); alert(1); alert(2); alert(4, 'failed'); alert(5, 'new')
  // An update is no alert of its own, and the post that sent it isn't the alert's.
  s.logAnswer(answer(post('a', '5'), { eventId: 1, outcome: 'email' }))
  s.updateEmail(s.insertEmail({ ...email(1), kind: 'bigger' }), { state: 'sent' })
  expect(s.lastAlerts(2)).toStrictEqual([{ subject: 'alert 3', source: 'a', at: 3 }, { subject: 'alert 2', source: 'a', at: 2 }])
  expect(s.lastAlerts(9).map(alert => alert.at)).toEqual([3, 2, 1])
})

test('recent alerts: the events people were told about since then, oldest first, without those ruled out or never sent', () => {
  const alerted = (at: number, change: Partial<EventRow> = {}, state: 'sent' | 'new' | 'failed' = 'sent') => {
    const id = s.insertEvent(event({ title: `alert ${at}`, firstEmailAt: at, ...change }))
    s.updateEmail(s.insertEmail(email(id, at)), { state })
    return id
  }
  const later = alerted(30, { area: 'east', secondKind: 'bigger' }, 'new'), earlier = alerted(20)
  alerted(10)
  alerted(25, { secondKind: 'cleared', clearedAt: 26 })
  alerted(26, {}, 'failed')
  s.insertEvent(event())
  expect(s.recentAlerts(10)).toStrictEqual([
    { eventId: earlier, title: 'alert 20', area: 'north', at: 20 }, { eventId: later, title: 'alert 30', area: 'east', at: 30 },
  ])
})

test('calls are read per engine from a time on', () => {
  const call = { engine: 'claude' as const, at: 10, ms: 2000, error: null, posts: 3, tokensIn: 4000, tokensOut: 450, test: false }
  s.logCall({ ...call, at: 5 })
  s.logCall({ ...call, at: 20, error: 'busy', test: true })
  s.logCall(call)
  s.logCall({ ...call, engine: 'gemini' })
  expect(s.callsSince('claude', 10)).toStrictEqual([call, { ...call, at: 20, error: 'busy', test: true }])
})

test('a value is set, replaced and deleted', () => {
  expect(s.getValue('k')).toBeNull()
  s.setValue('k', '1')
  s.setValue('k', '2')
  expect(s.getValue('k')).toBe('2')
  s.setValue('k', null)
  expect(s.getValue('k')).toBeNull()
})

test('tx rolls everything back when it throws', () => {
  expect(() => s.tx(() => {
    const id = s.insertEvent(event())
    s.insertEmail(email(id))
    throw new Error('stop')
  })).toThrow('stop')
  expect(s.openEvents(NOW)).toEqual([])
  expect(s.unsentEmails()).toEqual([])
  expect(s.tx(() => 1)).toBe(1)
})

test('an inner tx joins the outer one', () => {
  expect(() => s.tx(() => {
    s.tx(() => s.setValue('k', 'inner'))
    s.addPosts([q('a', '1')], 0)
    throw new Error('stop')
  })).toThrow('stop')
  expect(s.getValue('k')).toBeNull()
  expect(s.hasSource('a')).toBe(false)
})

test('a file database keeps its rows when opened again', () => {
  const folder = mkdtempSync(join(tmpdir(), 'alert-'))
  try {
    const path = join(folder, 'data', 'alert.db')
    new Store(path).addPosts([q('a', '1')], 0)
    expect(new Store(path).queued('claude')).toEqual([post('a', '1')])
    const db = new DatabaseSync(path)
    expect(db.prepare('PRAGMA journal_mode').get()).toEqual({ journal_mode: 'wal' })
    db.close()
  } finally {
    rmSync(folder, { recursive: true, force: true })
  }
})

test('prune keeps an 89-day-old post and removes a 91-day-old one', () => {
  s.addPosts([q('a', '89', undefined, NOW - 89 * DAY), q('a', '91', undefined, NOW - 91 * DAY)], NOW)
  s.prune(NOW)
  expect(ids(s.queued('claude'))).toEqual(['89'])
})

test('prune removes old rows of every table, but never an unsent email or a stored value', () => {
  const old = NOW - 91 * DAY
  const p = post('a', '1', old)
  s.addPosts([{ post: p, queue: true }], old)
  const gone = s.insertEvent(event({ openedAt: old, lastRelatedAt: old }))
  const unsent = s.insertEvent(event({ openedAt: old, lastRelatedAt: old }))
  s.updateEmail(s.insertEmail(email(gone, old)), { state: 'sent' })
  const kept = s.insertEmail(email(unsent, old))
  s.logAnswer(answer(p, { eventId: gone, answeredAt: old }))
  s.logCall({ engine: 'claude', at: old, ms: 1, error: null, posts: 1, tokensIn: 1, tokensOut: 1, test: false })
  s.setValue('k', 'v')
  s.prune(NOW)
  expect(s.hasSource('a')).toBe(false)
  expect(s.answerFor('claude', p)).toBeNull()
  expect(s.callsSince('claude', 0)).toEqual([])
  expect(s.countEmails(0)).toBe(1)
  expect(s.unsentEmails().map(e => e.id)).toEqual([kept])
  // The unsent email's event stays with it; the other one is gone.
  expect(() => s.updateEvent(unsent, { lastRelatedAt: NOW })).not.toThrow()
  s.updateEvent(gone, { lastRelatedAt: NOW })
  expect(s.openEvents(NOW).map(e => e.id)).toEqual([unsent])
  expect(s.getValue('k')).toBe('v')
})

test('prune keeps an open event with its old emails, answers and their posts', () => {
  const old = NOW - 91 * DAY
  const p = post('a', '1', old)
  s.addPosts([{ post: p, queue: true }], old)
  const id = s.insertEvent(event({ openedAt: old }))
  s.updateEmail(s.insertEmail(email(id, old)), { state: 'sent' })
  s.logAnswer(answer(p, { eventId: id, outcome: 'waits_for_channel', answeredAt: old }))
  s.prune(NOW)
  expect(s.openEvents(NOW).map(e => e.id)).toEqual([id])
  expect(s.countEmails(0)).toBe(1)
  expect(s.waitingReports(id)).toHaveLength(1)
})

test('for the report: the answers of a span, each with its post and when that was read', () => {
  s.addPosts([q('a', '1', 'first', NOW)], NOW + 5)
  s.addPosts([q('a', '2', 'second', NOW)], NOW + 9)
  s.logAnswer(answer(post('a', '1'), { answeredAt: NOW + 20 }))
  s.logAnswer(answer(post('a', '2'), { answeredAt: NOW + 10 }))
  s.logAnswer(answer(post('a', '2'), { answeredAt: NOW + 30 }))
  const found = s.answersBetween(NOW + 10, NOW + 30)
  expect(found.map(({ row, seenAt }) => [row.postId, row.answeredAt, seenAt])).toEqual([['1', NOW + 20, NOW + 5], ['2', NOW + 10, NOW + 9]])
  expect(found[0]!.post).toEqual(post('a', '1', NOW, 'first'))
  expect(found[0]!.row.official).toBe(false)
})

test('for the report: the emails written since a time, whatever their state', () => {
  s.insertEmail(email(1, NOW - 1))
  const sent = s.insertEmail(email(2, NOW))
  s.updateEmail(sent, { state: 'sent', sentAt: NOW + 1 })
  s.insertEmail(email(2, NOW + 2))
  expect(s.emailsSince(NOW).map(e => [e.eventId, e.state])).toEqual([[2, 'sent'], [2, 'new']])
})

test('a closed store can be opened again and holds what was written', () => {
  const dir = mkdtempSync(join(tmpdir(), 'alert-'))
  const first = new Store(join(dir, 'a.db'))
  first.setValue('k', 'v')
  first.close()
  expect(() => first.getValue('k')).toThrow()
  expect(new Store(join(dir, 'a.db')).getValue('k')).toBe('v')
  rmSync(dir, { recursive: true, force: true })
})
