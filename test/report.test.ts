import { beforeEach, expect, test } from 'vitest'
import { HOUR, MINUTE } from '../src/clock.ts'
import { makeQueueEmail } from '../src/email.ts'
import { readJudgeConfig } from '../src/judge.ts'
import { report } from '../src/report.ts'
import { Store, type AnswerRow, type By, type EmailKind, type EmailState, type Post } from '../src/store.ts'

const NOW = Date.parse('2026-12-22T12:00:00Z')               // 14:00 in Israel
const FROM = Date.parse('2026-12-20T22:00:00Z')              // the start of 21 Dec in Israel
const config = readJudgeConfig(new URL('../config/judge.json', import.meta.url).pathname)

let store: Store
beforeEach(() => { store = new Store(':memory:') })

function post(id: string, at: number, read = 20_000, text = `ירי ליד הגדר ${id}`): Post {
  const made = { source: 'chan', id, at, text, url: `https://t.me/chan/${id}` }
  store.addPosts([{ post: made, queue: true }], at + read)
  return made
}

function answer(p: Post, change: Partial<AnswerRow> = {}, after = 30_000): void {
  store.logAnswer({
    by: 'claude', source: p.source, postId: p.id, kind: 'new', area: 'north', when: 'now', sure: 80, title: `כותרת ${p.id}`,
    official: false, eventId: null, outcome: 'none', askedAt: p.at + after - 3000, answeredAt: p.at + after, ...change,
  })
}

function event(at: number): number {
  return store.insertEvent({
    title: 'x', area: 'north', openedAt: at, lastRelatedAt: at, waiting: false, closed: false, firstEmailAt: at,
    clearedAt: null, secondKind: null,
  })
}

function mail(eventId: number, p: Post, kind: EmailKind = 'first', state: EmailState = 'sent', by: By[] = ['claude'], sentAfter = 40_000) {
  makeQueueEmail(store, [], { now: () => p.at + 30_000 })({ eventId, kind, title: `אירוע ${eventId}`, post: p, firstEmailAt: kind === 'first' ? null : p.at, by })
  const made = store.unsentEmails().at(-1)!
  store.updateEmail(made.id, { state, sentAt: state === 'sent' ? p.at + sentAfter : null })
}

// One event with its first email, raised by Claude.
function alert(id: string, at: number, state: EmailState = 'sent'): { id: number; post: Post } {
  const p = post(id, at), eventId = event(at)
  answer(p, { eventId, outcome: 'email' })
  mail(eventId, p, 'first', state)
  return { id: eventId, post: p }
}

const write = () => report(store, config, FROM, NOW)
const section = (text: string, heading: string) => text.split('\n\n').find(part => part.startsWith(heading)) ?? ''
const alertOf = (text: string, id: number) =>
  section(text, 'Alerts').split(/\n(?=\d)/).find(part => part.includes(` event ${id} `)) ?? ''

test('each alert shows who raised it, both scores and how it ended', () => {
  const cleared = alert('1', NOW - 6 * HOUR)
  answer(cleared.post, { by: 'gemini', sure: 35, kind: 'same', eventId: cleared.id }, 5 * MINUTE)
  mail(cleared.id, post('2', NOW - 5 * HOUR), 'cleared')
  const bigger = alert('3', NOW - 4 * HOUR)
  answer(bigger.post, { by: 'gemini', kind: null, sure: 0, title: '' })
  mail(bigger.id, post('4', NOW - 3 * HOUR), 'bigger')
  const nothing = alert('5', NOW - 2 * HOUR)
  const failed = alert('6', NOW - HOUR, 'failed')
  const halfFailed = alert('7', NOW - 30 * MINUTE)
  mail(halfFailed.id, post('8', NOW - 20 * MINUTE), 'cleared', 'failed')

  const text = write()
  expect(alertOf(text, cleared.id)).toMatch(/22 Dec 08:00.*🔴 דיווח: אירוע 1/)
  expect(alertOf(text, cleared.id)).toContain('raised by claude, from chan/1 posted 08:00')
  expect(alertOf(text, cleared.id)).toContain('claude 80, gemini 35')
  expect(alertOf(text, cleared.id)).toContain('ended: cleared')
  expect(alertOf(text, bigger.id)).toContain('claude 80, gemini not listed')
  expect(alertOf(text, bigger.id)).toContain('ended: got bigger')
  expect(alertOf(text, nothing.id)).toContain('claude 80, gemini -')
  expect(alertOf(text, nothing.id)).toContain('ended: nothing more')
  expect(alertOf(text, failed.id)).toContain('ended: not sent')
  expect(alertOf(text, halfFailed.id)).toContain('ended: cleared, not sent')
})

test('an alert raised by both engines or by the words says so', () => {
  const both = post('1', NOW - HOUR), words = post('2', NOW - HOUR)
  const a = event(both.at), b = event(words.at)
  answer(both, { eventId: a, outcome: 'email' })
  mail(a, both, 'first', 'sent', ['claude', 'gemini'])
  answer(words, { by: 'words', eventId: b, outcome: 'email', sure: 100 })
  mail(b, words, 'first', 'sent', ['words'])
  expect(alertOf(write(), a)).toContain('raised by claude and gemini')
  expect(alertOf(write(), b)).toContain('raised by words')
})

test('each day shows calls, tokens and failures against each cap', () => {
  const call = (engine: 'claude' | 'gemini', at: number, error: 'timeout' | 'login' | 'limit' | null = null, test = false) =>
    store.logCall({ engine, at, ms: 1000, error, posts: 1, tokensIn: 100, tokensOut: 10, test })
  call('claude', FROM + HOUR)
  call('claude', NOW - HOUR)
  call('claude', NOW - HOUR, 'timeout')
  call('claude', NOW - HOUR, 'login')
  call('claude', NOW - HOUR, 'limit')
  call('claude', NOW - HOUR, null, true)
  call('gemini', NOW - HOUR)
  const days = section(write(), 'Days').split(/\n(?=\d)/)
  expect(days[1]).toContain('21 Dec')
  expect(days[1]).toContain('claude: 1 of 400 calls (tests 0), 0 refused and not counted, 0 failed; tokens 100 in, 10 out')
  expect(days[1]).toContain('gemini: 0 of 400 calls')
  expect(days[2]).toContain('22 Dec')
  expect(days[2]).toContain('claude: 3 of 400 calls (tests 1), 2 refused and not counted, 3 failed (limit 1, login 1, timeout 1); tokens 500 in, 50 out')
  expect(days[2]).toContain('gemini: 1 of 400 calls (tests 0), 0 refused and not counted, 0 failed; tokens (estimates) 100 in, 10 out')
})

test('hits that sent nothing are listed with why', () => {
  const sent = alert('1', NOW - 2 * HOUR)
  const why: [AnswerRow['outcome'], Partial<AnswerRow>, string][] = [
    ['below_bar', {}, 'below the bar'], ['similar', {}, 'too much like an alert of the last week'], ['planned', {}, 'part of a planned operation'], ['waits_for_channel', {}, 'waiting for a second channel'],
    ['waits_for_official', {}, 'waiting for an official word'], ['waits_for_engine', {}, 'waiting for the other engine'],
    ['earlier', {}, 'about something earlier'], ['too_old', {}, 'too old'], ['already_sent', {}, 'the event already had both emails'],
    ['capped', {}, 'the email cap'], ['none', { kind: 'same', eventId: sent.id }, `part of event ${sent.id}, which was alerted`],
    ['none', { kind: 'cleared' }, 'nothing to clear'],
  ]
  why.forEach(([outcome, change], i) => answer(post(String(10 + i), NOW - HOUR), { outcome, sure: 20 + i, ...change }))
  answer(post('99', NOW - HOUR), { kind: null, sure: 0, title: '' })
  const lines = section(write(), 'Hits that sent nothing').split('\n')
  expect(lines).toHaveLength(1 + why.length)
  why.forEach(([outcome, change, words], i) => {
    const line = lines.find(line => line.includes(`chan/${10 + i} `))!
    expect(line).toContain(`claude ${change.kind ?? 'new'} ${20 + i}`)
    expect(line).toContain(outcome === 'none' ? words : `${outcome}: ${words}`)
    expect(line).toContain(`כותרת ${10 + i}`)
  })
})

test('shows the middle and slowest time from post to read, to answer and to sent', () => {
  ;[[10, 20, 60], [20, 40, 90], [90, 200, 300]].forEach(([read, answered, sent], i) => {
    const p = post(String(i), NOW - HOUR, read! * 1000), id = event(p.at)
    answer(p, { eventId: id, outcome: 'email' }, answered! * 1000)
    mail(id, p, 'first', 'sent', ['claude'], sent! * 1000)
  })
  const delays = section(write(), 'Time from the post')
  expect(delays).toContain('to read: 20 s middle, 1 min 30 s slowest (3 posts)')
  expect(delays).toContain('to claude answering: 40 s middle, 3 min 20 s slowest (3 posts)')
  expect(delays).toContain('to gemini answering: -')
  expect(delays).toContain('to sent: 1 min 30 s middle, 5 min 0 s slowest (3 emails)')
})

test('counts a sure "same" about an alerted event after an hour without a report', () => {
  const sent = alert('1', NOW - 8 * HOUR)
  const same = (id: string, at: number, sure = 80) => answer(post(id, at), { kind: 'same', eventId: sent.id, sure })
  same('2', NOW - 8 * HOUR + 59 * MINUTE)
  same('3', NOW - 6 * HOUR)                                  // counted
  same('4', NOW - 4 * HOUR, 20)                              // not sure
  same('5', NOW - 2 * HOUR)                                  // counted
  expect(write()).toMatch(/a sure "same" .* came after an hour or more without a report: 2$/m)
})

test('the report has no email address or secret', () => {
  const p = post('1', NOW - HOUR, 20_000, 'ירי, פרטים: someone@example.com'), id = event(p.at)
  answer(p, { eventId: id, outcome: 'email', title: 'ירי someone@example.com' })
  mail(id, p)
  answer(post('2', NOW - HOUR), { outcome: 'below_bar', title: 'כתבו אל other@example.org\u001b[31m' })
  const text = write()
  expect(text).not.toMatch(/@|example|\u001b/)
  expect(text).toContain('כתבו אל')
})

test('an empty database gives a report that says so', () => {
  const text = write()
  expect(section(text, 'Alerts')).toContain('none')
  expect(section(text, 'Hits that sent nothing')).toContain('none')
})

test('an event alerted before the span is still known as alerted, and is not listed again', () => {
  const sent = alert('1', FROM - 2 * HOUR)
  answer(post('2', FROM + HOUR), { kind: 'same', eventId: sent.id })
  const text = write()
  expect(section(text, 'Alerts')).toContain('none')
  expect(section(text, 'Hits that sent nothing')).toContain(`part of event ${sent.id}, which was alerted`)
  expect(text).toMatch(/after an hour or more without a report: 1$/m)
})
