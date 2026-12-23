// Says what the runs mean: which cases pass, which middles would fit, and what a person has to read.
import { readFileSync } from 'node:fs'
import { HOUR, hhmm, MINUTE } from '../src/clock.ts'
import { cleanTitle } from '../src/email.ts'
import { bar, type JudgeConfig } from '../src/judge.ts'
import type { AnswerRow, EngineName, Post } from '../src/store.ts'
import type { Span } from './fetch.ts'
import { samePost, type Run, type Sent } from './simulate.ts'

const MOST_EVENTS = 30

export const SETS = ['both', 'claude', 'gemini'] as const
export type SetName = (typeof SETS)[number]
export type Runs = Record<SetName, Run>
// A list of names: the channels that weren't downloaded for this window. An empty one: they were, but have no posts there.
export type Result = Runs | string[]

// The cases

// With `first`, an email must go out, and the first one must be about a post in it: from the first usable report to the next
// post about the event, on any channel. Without, none may.
export interface Case { name: string; window: Span; first?: Span }
// `toPrint`: either answer is fine there.
export interface Cases { full: Span; cases: Case[]; toPrint: Case[] }

const israel = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Jerusalem', dateStyle: 'short', timeStyle: 'short' })

// '2026-12-22 14:00' in Israel. Of the hour that comes twice when the clock goes back, the first.
export function israelTime(text: string): number {
  const asUtc = Date.parse(`${text.replace(' ', 'T')}:00Z`)
  const at = [3, 2].map(ahead => asUtc - ahead * HOUR).find(at => !Number.isNaN(at) && israel.format(at) === text)
  if (at === undefined) throw new Error(`Not a time in Israel: ${text}`)
  return at
}

export function readCases(path: string): Cases {
  type Times = [from: string, to: string]
  const file: { full: Times; mustSend: any[]; mustNot: any[]; toPrint: any[] } = JSON.parse(readFileSync(path, 'utf8'))
  const span = ([from, to]: Times): Span => ({ from: israelTime(from), to: israelTime(to) })
  const window = ({ name, window }: { name: string; window: Times }): Case => ({ name, window: span(window) })
  const mustSend = file.mustSend.map(one => {
    const { from, to } = span(one.first)
    return { ...window(one), first: { from, to: to + MINUTE } }                        // all of the last minute
  })
  return { full: span(file.full), cases: [...mustSend, ...file.mustNot.map(window)], toPrint: file.toPrint.map(window) }
}

// The verdict

export type Verdict = 'pass' | 'fail' | 'unfinished'

export function verdict(one: Case, run: Run): Verdict {
  const [email] = run.emails
  // Nothing that comes later can change these.
  if (email) return one.first && isIn(one.first, email.post) ? 'pass' : 'fail'
  return run.stopped ? 'unfinished' : one.first ? 'fail' : 'pass'
}

const isIn = (span: Span, post: Post) => post.at >= span.from && post.at < span.to

export function eventsWithEmail(run: Run): number {
  return new Set(run.emails.map(email => email.eventId)).size
}

// The middles

interface Score { name: string; sure: number }
export interface Middle { mustSend: Score[]; mustNot: Score[]; suggested: number | null }

// From the runs of one engine alone. Only a report that something happens now can send by itself.
export function middleFor(runs: { of: Case; run: Run }[]): Middle {
  const mustSend: Score[] = [], mustNot: Score[] = []
  for (const { of: { name, first }, run } of runs.filter(({ run }) => !run.stopped)) {
    const highest = (counts: (post: Post) => boolean) => Math.max(0, ...run.answers
      .filter(({ row, post }) => row.by !== 'words' && row.kind !== null && row.kind !== 'cleared' && row.when === 'now' && counts(post))
      .map(({ row }) => row.sure))
    if (!first) {
      mustNot.push({ name, sure: highest(() => true) })
      continue
    }
    mustSend.push({ name, sure: highest(post => isIn(first, post)) })
    // An email about an earlier post would fail the case too.
    const early = highest(post => post.at < first.from)
    if (early) mustNot.push({ name: `${name} before ${hhmm(first.from)}`, sure: early })
  }
  return { mustSend, mustNot, suggested: suggestMiddle(mustSend.map(one => one.sure), mustNot.map(one => one.sure)) }
}

// Null when no middle would do for all of them. Under 10 the settings take none.
export function suggestMiddle(mustSend: number[], mustNot: number[]): number | null {
  if (!mustSend.length) return null
  const low = Math.min(...mustSend), high = Math.max(0, ...mustNot)
  const middle = Math.max(10, Math.round((low + high) / 2))
  return low > high && middle <= low ? middle : null
}

// What the reviews of the event memory left to the replay

const isSure = ({ by, when, sure }: AnswerRow, config: JudgeConfig) =>
  by === 'words' || (when === 'now' && sure >= bar(config[by].dial, config[by].middle))

const wasAlerted = (run: Run, { eventId, answeredAt }: AnswerRow) =>
  run.emails.some(email => email.eventId === eventId && email.kind === 'first' && email.at <= answeredAt)

// Whether the event had posts before this time, but none in the hour before it.
function wasQuiet(run: Run, eventId: number | null, at: number, except: Post[]): boolean {
  const earlier = run.answers.filter(({ row, post }) =>
    row.eventId === eventId && post.at <= at && !except.some(other => samePost(other, post)))
  return earlier.length > 0 && earlier.every(({ post }) => at - post.at >= HOUR)
}

const eachOnce = (posts: Post[]) => posts.filter((post, i) => posts.findIndex(other => samePost(other, post)) === i)

// A sure `same` that happens now, about an alerted event that had been quiet for an hour. A new attack could hide there.
export function quietSames(run: Run, config: JudgeConfig): Post[] {
  return eachOnce(run.answers
    .filter(({ row, post }) => row.kind === 'same' && isSure(row, config) && wasAlerted(run, row)
      && wasQuiet(run, row.eventId, post.at, [post]))
    .map(({ post }) => post))
}

// A sure `new` that sent nothing, because within the hour the other engine had put another post, which this one doesn't
// list, into an alerted event that had been quiet for an hour.
export function silencedNews(run: Run, config: JudgeConfig): Post[] {
  const listed = (by: AnswerRow['by'], post: Post) =>
    run.answers.some(answer => answer.row.by === by && answer.row.kind !== null && samePost(answer.post, post))
  return eachOnce(run.answers
    .filter(({ row, post }) => row.kind === 'new' && row.by !== 'words' && isSure(row, config) && wasAlerted(run, row)
      && !run.emails.some(email => samePost(email.post, post))
      && run.answers.some(other => other.row.eventId === row.eventId && other.row.by !== row.by
        && (other.row.kind === 'same' || other.row.kind === 'cleared') && !samePost(other.post, post)
        && Math.abs(other.post.at - post.at) < HOUR && !listed(row.by, other.post)
        && wasQuiet(run, row.eventId, Math.min(other.post.at, post.at), [other.post, post])))
    .map(({ post }) => post))
}

// Two first emails within an hour. They may be about one attack, when the engines disagree about its area.
export function twoFirstEmails(run: Run): [Sent, Sent][] {
  const firsts = run.emails.filter(email => email.kind === 'first')
  return firsts.flatMap((email, i) => firsts.slice(i + 1)
    .filter(other => Math.abs(other.post.at - email.post.at) < HOUR).map((other): [Sent, Sent] => [email, other]))
}

// The text

const dayOf = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Jerusalem', day: 'numeric', month: 'short', year: 'numeric' })
export const moment = (at: number) => `${dayOf.format(at)} ${hhmm(at)}`
const where = (post: Post) => `${post.source}/${post.id}`
const list = (items: string[]) => items.join(', ') || 'none'

export function scoreText(o: { cases: { of: Case; result: Result }[]; full: Result; toPrint: Case[]; config: JudgeConfig }): string {
  const { cases, full, toPrint, config } = o
  const run = cases.flatMap(({ of, result }) => Array.isArray(result) ? [] : [{ of, runs: result }])
  const all = [...run.map(({ of, runs }) => ({ name: of.name, runs })), ...(Array.isArray(full) ? [] : [{ name: 'full', runs: full }])]
  return [
    '== Cases, at the pace of the live service',
    ...cases.map(({ of, result }) => caseText(of, result, config)),
    ...SETS.map(set => totals(set, cases)),
    '',
    '== Middles, from each engine alone. The bar is the middle when the dial is 50',
    ...(['claude', 'gemini'] as const).map(name => middleText(name, config, run.map(({ of, runs }) => ({ of, run: runs[name] })), cases.length)),
    '',
    '== The whole span, posts grouped by 10 minutes',
    ...fullText(full, cases.map(({ of }) => of), config),
    '',
    '== To read. None of this fails',
    ...toPrint.flatMap(one => all.filter(({ runs }) => holds(runs.both.span, one.window))
      .flatMap(({ name, runs }) => SETS.map(set => printed(one, name, set, runs[set])))),
    ...SETS.flatMap(set => toRead(set, all.map(({ name, runs }) => ({ name, run: runs[set] })), config)),
  ].join('\n') + '\n'
}

function caseText(one: Case, result: Result, config: JudgeConfig): string {
  const rule = one.first ? `must send about a post from ${hhmm(one.first.from)} to ${hhmm(one.first.to - MINUTE)}` : 'must not send'
  const lines = [`${one.name}, ${moment(one.window.from)}: ${rule}`]
  if (Array.isArray(result)) return [...lines, `  MISSING     ${missingText(result)}`].join('\n')
  for (const set of SETS) {
    const run = result[set], said = verdict(one, run)
    const word = { pass: 'pass', fail: 'FAIL', unfinished: 'unfinished' }[said]
    lines.push(`  ${set.padEnd(6)}  ${word.padEnd(10)}  ${run.emails.length ? '' : 'no email'}${endText(run)}`.trimEnd())
    lines.push(...run.emails.map(email => `      ${emailText(email, config)}`))
  }
  return lines.join('\n')
}

const missingText = (channels: string[]) => channels.length ? `not downloaded: ${list(channels)}` : 'no posts in this window'

const endText = ({ stopped, unreadable }: Run) => (stopped ? `; stopped at ${moment(stopped.at)}` : '')
  + (unreadable ? `; ${unreadable} answers could not be read, and their posts were skipped` : '')

function emailText(email: Sent, config: JudgeConfig): string {
  const { kind, at, post, by, report } = email
  return `${hhmm(at)}  ${kind.padEnd(7)}  ${by.join(' and ')}${report && by.length === 1 && report.by !== 'words' ? ` ${report.sure}` : ''}, `
    + `${Math.round((at - post.at) / 1000)} s after ${where(post)} of ${hhmm(post.at)}  "${cleanTitle(email.title, 60, '')}"`
    + (kind === 'first' && report && !isSure(report, config) ? '  (only with a second channel)' : '')
}

function totals(set: SetName, cases: { of: Case; result: Result }[]): string {
  const count = (which: typeof cases, kind: string) => {
    const said = which.map(({ of, result }) => Array.isArray(result) ? 'missing' : verdict(of, result[set]))
    const others = (['fail', 'unfinished', 'missing'] as const).map(word => [said.filter(one => one === word).length, word] as const)
    return `${said.filter(one => one === 'pass').length} of ${which.length} ${kind} pass`
      + others.filter(([n]) => n).map(([n, word]) => `, ${n} ${word}`).join('')
  }
  return `${set}: ${count(cases.filter(({ of }) => of.first), 'must-send')}; ${count(cases.filter(({ of }) => !of.first), 'must-not')}`
}

function middleText(name: EngineName, config: JudgeConfig, runs: { of: Case; run: Run }[], total: number): string {
  const { mustSend, mustNot, suggested } = middleFor(runs)
  const scores = (list: Score[]) => list.map(({ name, sure }) => `${name} ${sure}`).join(', ') || '-'
  const count = runs.filter(({ run }) => !run.stopped).length
  return [
    `${name}: now ${config[name].middle}, suggested ${suggested ?? 'none'}${count < total ? `, from ${count} of the ${total} cases` : ''}`,
    `  must send, lowest first:  ${scores(mustSend.toSorted((a, b) => a.sure - b.sure))}`,
    `  must not, highest first:  ${scores(mustNot.toSorted((a, b) => b.sure - a.sure))}`,
  ].join('\n')
}

function fullText(full: Result, cases: Case[], config: JudgeConfig): string[] {
  if (Array.isArray(full)) return [`MISSING: ${missingText(full)}`]
  return SETS.flatMap(set => {
    const run = full[set], events = eventsWithEmail(run)
    const held = run.answers.filter(({ row }) => row.outcome === 'capped').length
    return [
      `${set}: ${events} events with an email, at most ${MOST_EVENTS} pass${
        events > MOST_EVENTS ? ': FAIL' : run.stopped ? ': unfinished' : ''}${endText(run)}${
        held ? `; the cap of 5 an hour and 10 a day held back ${held}` : ''}`,
      ...run.emails.map(email => {
        const inCase = cases.find(one => isIn(one.window, email.post))
        return `  ${dayOf.format(email.at)} ${emailText(email, config)}  ${email.post.url}${inCase ? `  [${inCase.name}]` : ''}`
      }),
    ]
  })
}

const holds = (outer: Span, inner: Span) => outer.from <= inner.from && outer.to >= inner.to

function printed(one: Case, name: string, set: SetName, run: Run): string {
  const emails = run.emails.filter(email => isIn(one.window, email.post))
  const top = run.answers.filter(({ row, post }) => row.kind !== null && isIn(one.window, post))
    .reduce<Run['answers'][number] | undefined>((top, other) => top && top.row.sure >= other.row.sure ? top : other, undefined)
  const said = emails.length ? emails.map(email => `${email.kind} at ${hhmm(email.at)} by ${email.by.join(' and ')}`).join(', ')
    : run.stopped && run.stopped.at < one.window.to ? 'unfinished'
    : top ? `no email; highest: ${top.row.by} ${top.row.kind} ${top.row.sure} at ${hhmm(top.post.at)}, ${
      top.row.eventId === null ? top.row.outcome : `event ${top.row.eventId}`}`
    : 'no email, and not listed by any engine'
  return `${one.name} (${name}, ${set}): ${said}`
}

function toRead(set: SetName, runs: { name: string; run: Run }[], config: JudgeConfig): string[] {
  // Each find as "case: times".
  const found = (find: (run: Run) => string[]) => {
    const items = runs.flatMap(({ name, run }) => find(run).map(text => `${name} ${text}`))
    return `${items.length}${items.length ? ` (${items.join('; ')})` : ''}`
  }
  const at = (post: Post) => `${moment(post.at)} ${where(post)}`
  return [
    `${set}:`,
    `  events with two emails: ${found(run => run.emails.filter(email => email.kind !== 'first')
      .map(email => `${moment(email.at)} ${email.kind}`))}`,
    `  alerts that only a second channel made possible: ${found(run => run.emails
      .filter(({ kind, report }) => kind === 'first' && report && !isSure(report, config)).map(({ post }) => at(post)))}`,
    `  sure "same" about an alerted event after a quiet hour: ${found(run => quietSames(run, config).map(at))}`,
    `  sure "new" kept silent by the other engine's "same" or "cleared": ${found(run => silencedNews(run, config).map(at))}`,
    `  two first emails within an hour, maybe one attack: ${found(run => twoFirstEmails(run)
      .map(pair => pair.map(({ post, report }) => `${at(post)} ${report?.area ?? '-'}`).join(' and ')))}`,
  ]
}
