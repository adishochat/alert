// Says what the runs mean: which cases pass, which middles would fit, and what a person has to read.
import { readFileSync } from 'node:fs'
import { HOUR, hhmm, MINUTE } from '../src/clock.ts'
import { cleanTitle } from '../src/email.ts'
import { bar, type JudgeConfig } from '../src/judge.ts'
import type { AnswerRow, EngineName, Post } from '../src/store.ts'
import type { Span } from './fetch.ts'
import { samePost, type Problem, type Run, type Sent } from './simulate.ts'

const MOST_EVENTS = 30
// The service has doubtful answers too, and in seven weeks there are always some.
const QUESTIONS_PER_DOUBTFUL = 100

export const SETS = ['both', 'claude', 'gemini'] as const
export type SetName = (typeof SETS)[number]
export type Runs = Record<SetName, Run>
// A list of names: the channels that weren't downloaded for this window. An empty one: they were, but have no posts there.
export type Result = Runs | string[]

// The cases

// With `first`, an email must go out, and the first one must be about one of `posts` ("source/id"): those that report the
// event, from the first usable report to the next one. Without it, none may.
// `added`: made-up posts, for what never happened. They come among the window's real ones, and their ids are "added-1" and on.
export interface Case { name: string; window: Span; first?: Span & { posts: string[] }; added?: Post[] }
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
  type Added = { source: string; at: string; text: string }[]
  const window = ({ name, window, added }: { name: string; window: Times; added?: Added }): Case => ({
    name, window: span(window),
    ...(added && { added: added.map(({ source, at, text }, i) => ({ source, id: `added-${i + 1}`, at: israelTime(at), text, url: '' })) }),
  })
  const mustSend = file.mustSend.map(one => {
    const { from, to } = span(one.first)
    return { ...window(one), first: { from, to: to + MINUTE, posts: one.posts } }      // all of the last minute
  })
  return { full: span(file.full), cases: [...mustSend, ...file.mustNot.map(window)], toPrint: file.toPrint.map(window) }
}

// The verdict

// 'not proven': it would be a pass, but it hangs on answers that nobody could read, or that the service wouldn't have had.
export type Verdict = 'pass' | 'fail' | 'not proven' | 'unfinished'

export const verdict = (one: Case, run: Run): Verdict => judged(one, run).said

// The verdict, and the run that gave it. A fail on the first answers stays a fail: they are all that the service would
// have had. And while the run on them hasn't reached its end, it can still become one.
function judged(one: Case, run: Run): { said: Verdict; by: Run } {
  const { first } = run
  const said = verdictOf(one, run), before = first && verdictOf(one, first)
  return before === 'fail' || (before === 'unfinished' && said !== 'fail') ? { said: before, by: first! } : { said, by: run }
}

function verdictOf(one: Case, { emails: [email], problems, stopped }: Run): Verdict {
  if (email) {
    if (!isAbout(one, email.post)) return 'fail'
    // Nothing that comes later can change the first email.
    return problems.some(problem => problem.at <= email.at) ? 'not proven' : 'pass'
  }
  if (stopped) return 'unfinished'
  return one.first ? 'fail' : problems.length ? 'not proven' : 'pass'
}

export const where = (post: Post) => `${post.source}/${post.id}`
const isAbout = ({ first }: Case, post: Post) => first !== undefined && first.posts.includes(where(post))
const isIn = (span: Span, { at }: { at: number }) => at >= span.from && at < span.to

export const eventsWithEmail = (run: Run) => Math.max(eventsOf(run), run.first ? eventsOf(run.first) : 0)
const eventsOf = (run: Run) => new Set(run.emails.map(email => email.eventId)).size

// The middles

interface Score { name: string; sure: number }
export interface Middle { mustSend: Score[]; mustNot: Score[]; suggested: number | null; cases: number }

// From the runs of one engine alone. Only a report that something happens now can send by itself.
// A case that failed on the first answers has its scores from them, also when that run stopped early.
export function middleFor(runs: { of: Case; run: Run }[]): Middle {
  const mustSend: Score[] = [], mustNot: Score[] = []
  const usable = runs.flatMap(({ of, run }) => {
    const { said, by } = judged(of, run)
    if (said === 'fail' && by === run.first) return [{ of, run: by }]
    return run.stopped || said === 'unfinished' || said === 'not proven' ? [] : [{ of, run }]
  })
  for (const { of, run } of usable) {
    const { name, first } = of
    const reports = run.answers.filter(({ row }) =>
      row.by !== 'words' && row.kind !== null && row.kind !== 'cleared' && row.when === 'now')
    const highest = (some: typeof reports) => Math.max(0, ...some.map(({ row }) => row.sure))
    if (!first) {
      mustNot.push({ name, sure: highest(reports) })
      continue
    }
    const about = reports.filter(({ post }) => isAbout(of, post)), sure = highest(about)
    mustSend.push({ name, sure })
    // An email about something else would fail the case too, if it could come first.
    const until = about.find(({ row }) => row.sure === sure)?.post.at ?? first.from
    const other = highest(reports.filter(({ post }) => !isAbout(of, post) && post.at < until))
    if (other) mustNot.push({ name: `${name}, something else`, sure: other })
  }
  const suggested = suggestMiddle(mustSend.map(one => one.sure), mustNot.map(one => one.sure))
  return { mustSend, mustNot, suggested, cases: usable.length }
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
    doubtfulText(run.map(({ runs }) => runs), Array.isArray(full) ? [] : [full]),
    '',
    '== To read. None of this fails',
    ...toPrint.flatMap(one => all.filter(({ runs }) => holds(runs.both.span, one.window))
      .flatMap(({ name, runs }) => SETS.map(set => printed(one, name, set, runs[set])))),
    ...SETS.flatMap(set => toRead(set, all.map(({ name, runs }) => ({ name, run: runs[set] })), config)),
  ].join('\n') + '\n'
}

function caseText(one: Case, result: Result, config: JudgeConfig): string {
  const rule = one.first
    ? `must send about one of its ${one.first.posts.length} posts, ${hhmm(one.first.from)} to ${hhmm(one.first.to - MINUTE)}` : 'must not send'
  const lines = [`${one.name}, ${moment(one.window.from)}: ${rule}`]
  if (Array.isArray(result)) return [...lines, `  MISSING     ${missingText(result)}`].join('\n')
  for (const set of SETS) {
    const { said, by: run } = judged(one, result[set]), [first] = run.emails
    const word = { pass: 'pass', fail: 'FAIL', 'not proven': 'NOT PROVEN', unfinished: 'unfinished' }[said]
    const about = !first ? ['no email'] : one.first && !isAbout(one, first.post) ? ['the first email is about something else'] : []
    const { claude, gemini } = replacedIn([result[set]])
    const remarks = [
      ...(run === result[set] ? [] : [said === 'fail' ? FAILED_FIRST : UNFINISHED_FIRST]), ...about, ...endOf(run),
      ...(claude + gemini ? [replacedText([result[set]])] : []),
    ]
    lines.push(`  ${set.padEnd(6)}  ${word.padEnd(10)}  ${remarks.join('; ')}`.trimEnd())
    lines.push(...emailsOf(result[set]).map(({ email, note }) => `      ${emailText(email, config)}${note}`))
  }
  return lines.join('\n')
}

const missingText = (channels: string[]) => channels.length ? `not downloaded: ${list(channels)}` : 'no posts in this window'

const endOf = ({ stopped, problems }: Run) =>
  [...(stopped ? [`stopped at ${moment(stopped.at)}`] : []), ...(problems.length ? [problemText(problems)] : [])]

function problemText(problems: Problem[]): string {
  const count = (kind: Problem['kind']) => problems.filter(problem => problem.kind === kind).length
  return `answers: ${count('unreadable')} unreadable, ${count('dropped')} with dropped entries, ${count('late')} late`
}

const FAILED_FIRST = 'failed on the first answers', UNFINISHED_FIRST = 'the run on the first answers has not ended'

function replacedIn(runs: Run[]): Record<EngineName, number> {
  const all = runs.flatMap(run => run.first ? [run, run.first] : [run])
  const count = (name: EngineName) => new Set(all.flatMap(run => [...run.replaced[name]])).size
  return { claude: count('claude'), gemini: count('gemini') }
}

function replacedText(runs: Run[]): string {
  const { claude, gemini } = replacedIn(runs)
  return `answers replaced: claude ${claude}, gemini ${gemini}`
}

// All that went out, with the first answers or with the new ones.
function emailsOf({ emails, first }: Run): { email: Sent; note: string }[] {
  if (!first) return emails.map(email => ({ email, note: '' }))
  const notIn = (others: Sent[]) => (email: Sent) => !others.some(other => other.kind === email.kind && samePost(other.post, email.post))
  return [
    ...emails.map(email => ({ email, note: notIn(first.emails)(email) ? '  (new answers only)' : '' })),
    ...first.emails.filter(notIn(emails)).map(email => ({ email, note: '  (first answers only)' })),
  ].sort((a, b) => a.email.at - b.email.at)
}

// How much of the result doesn't come from the engines' own judging, as the service would have seen it.
function doubts(runs: Run[]): string {
  const byWords = runs.flatMap(run => run.emails).filter(({ by }) => by.every(one => one === 'words')).length
  return `${problemText(runs.flatMap(run => run.problems))}; emails from words alone: ${byWords}; ${replacedText(runs)}`
}

function doubtfulText(cases: Runs[], full: Runs[]): string {
  // The three sets share many questions.
  const count = (runs: Runs[]) => new Set(runs.flatMap(one => SETS.flatMap(set => [...one[set].doubtful]))).size
  const inCases = count(cases), inFull = count(full)
  return `Doubtful questions: ${inCases} in the cases, ${inFull} in the whole span${inCases + inFull
    ? '. To ask them once more: npm run replay -- cases --ask-again --max-calls <n>, and the same with full' : ''}`
}

function emailText(email: Sent, config: JudgeConfig): string {
  const { kind, at, post, by, report } = email
  return `${hhmm(at)}  ${kind.padEnd(7)}  ${by.join(' and ')}${report && by.length === 1 && report.by !== 'words' ? ` ${report.sure}` : ''}, `
    + `${Math.round((at - post.at) / 1000)} s after ${where(post)} of ${hhmm(post.at)}  "${cleanTitle(email.title, 60, '')}"`
    + (kind === 'first' && report && !isSure(report, config) ? '  (only with a second channel)' : '')
}

function totals(set: SetName, cases: { of: Case; result: Result }[]): string {
  const count = (which: typeof cases, kind: string) => {
    const said = which.map(({ of, result }) => Array.isArray(result) ? 'missing' : verdict(of, result[set]))
    const number = (word: string) => said.filter(one => one === word).length
    return `${number('pass')} of ${which.length} ${kind} pass, ${number('fail')} fail, ${number('not proven')} not proven`
      + ['unfinished', 'missing'].filter(number).map(word => `, ${number(word)} ${word}`).join('')
  }
  return `${set}: ${count(cases.filter(({ of }) => of.first), 'must-send')}; ${count(cases.filter(({ of }) => !of.first), 'must-not')}; `
    + doubts(cases.flatMap(({ result }) => Array.isArray(result) ? [] : [result[set]]))
}

function middleText(name: EngineName, config: JudgeConfig, runs: { of: Case; run: Run }[], total: number): string {
  const { mustSend, mustNot, suggested, cases } = middleFor(runs)
  const scores = (list: Score[]) => list.map(({ name, sure }) => `${name} ${sure}`).join(', ') || '-'
  return [
    `${name}: now ${config[name].middle}, suggested ${suggested ?? 'none'}${
      cases < total ? `, from ${cases} of the ${total} cases (the others are unfinished, missing or not proven)` : ''}`,
    `  must send, lowest first:  ${scores(mustSend.toSorted((a, b) => a.sure - b.sure))}`,
    `  must not, highest first:  ${scores(mustNot.toSorted((a, b) => b.sure - a.sure))}`,
  ].join('\n')
}

function fullText(full: Result, cases: Case[], config: JudgeConfig): string[] {
  if (Array.isArray(full)) return [`MISSING: ${missingText(full)}`]
  return SETS.flatMap(set => {
    const run = full[set], events = eventsWithEmail(run)
    const held = run.answers.filter(({ row }) => row.outcome === 'capped').length
    const questions = run.asked.claude + run.asked.gemini, doubtful = run.doubtful.size
    const stopped = run.stopped ?? run.first?.stopped
    return [
      `${set}: ${events} events with an email, at most ${MOST_EVENTS} pass${
        events > MOST_EVENTS ? ': FAIL' : stopped ? ': unfinished'
          : doubtful * QUESTIONS_PER_DOUBTFUL > questions ? ': not proven' : ''}${
        run.first && eventsOf(run.first) > MOST_EVENTS ? `; ${FAILED_FIRST}` : ''}${
        stopped ? `; ${run.stopped ? '' : `${UNFINISHED_FIRST}; `}stopped at ${moment(stopped.at)}` : ''}; ${
        doubtful} of ${questions} questions doubtful, at most 1 in ${QUESTIONS_PER_DOUBTFUL}; ${doubts([run])}${
        held ? `; the cap of 5 an hour and 10 a day held back ${held}` : ''}`,
      ...emailsOf(run).map(({ email, note }) => {
        const inCase = cases.find(one => isIn(one.window, email.post))
        return `  ${dayOf.format(email.at)} ${emailText(email, config)}  ${email.post.url}${inCase ? `  [${inCase.name}]` : ''}${note}`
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
  const problems = run.problems.filter(problem => isIn(one.window, problem))
  return `${one.name} (${name}, ${set}): ${said}${problems.length ? `; ${problemText(problems)}` : ''}`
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
