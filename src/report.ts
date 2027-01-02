// What happened and why, in plain text for the owner's terminal: `npm run report -- 7` for the last 7 days.
import { existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { HOUR, hhmm, israelDay, systemClock } from './clock.ts'
import { cleanTitle } from './email.ts'
import { bar, readJudgeConfig, type JudgeConfig } from './judge.ts'
import { readSettings } from './settings.ts'
import { Store, type AnswerRow, type EmailRow, type EngineName, type Outcome, type Post } from './store.ts'

const ENGINES = ['claude', 'gemini'] as const
const QUIET_MS = HOUR
const DEFAULT_DAYS = 7, MOST_DAYS = 90                    // older rows are pruned

type Answered = ReturnType<Store['answersBetween']>[number]

const WHY: Record<Exclude<Outcome, 'email' | 'none'>, string> = {
  below_bar: 'below the bar', earlier: 'about something earlier', too_old: 'too old to send',
  already_sent: 'the event already had both emails', capped: 'the email cap',
  similar: 'too much like an alert of the last week, and not sure enough for that',
  planned: 'part of a planned operation, or an answer to one',
  too_close: 'not sure enough so soon after another alert', waits_for_channel: 'waiting for a second channel',
  waits_for_official: 'waiting for an official word', waits_for_engine: 'waiting for the other engine',
}

const dayOf = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Jerusalem', day: 'numeric', month: 'short' })
const date = (at: number) => dayOf.format(at)
const moment = (at: number) => `${date(at)} ${hhmm(at)}`
// Titles come from posts: no address may stay in one, and nothing that steers a terminal.
const clean = (title: string) => cleanTitle(title, 80, '')
const where = (post: Post) => `${post.source}/${post.id.replace(/[\p{Cc}\p{Cf}\s@]/gu, '').slice(-40)}`

export function report(store: Store, config: JudgeConfig, from: number, to: number): string {
  const answers = store.answersBetween(from, to)
  // All of them: an event alerted before this span can still be reported in it.
  const emails = store.emailsSince(0)
  const firsts = emails.filter(email => email.kind === 'first' && email.createdAt >= from && email.createdAt < to)
  const alerted = new Set(emails.map(email => email.eventId))
  const raising = new Map(firsts.map(email =>
    [email.eventId, store.reports(email.eventId).find(({ row }) => row.outcome === 'email')]))

  const section = (heading: string, lines: string[]) => [heading, ...(lines.length ? lines : ['none'])].join('\n')
  return [
    `Report from ${moment(from)} to ${moment(to)}, Israel time`,
    section('Alerts', firsts.map(email => alertLines(store, email, emails, raising.get(email.eventId)?.post))),
    section('Days', days(store, config, from, to)),
    section('Hits that sent nothing', answers
      .filter(({ row }) => row.kind !== null && row.outcome !== 'email')
      .map(answer => hitLine(answer, alerted))),
    section('Time from the post, middle and slowest', delays(answers, firsts, raising)),
    `Times that a sure "same" about an alerted event came after an hour or more without a report: ${
      quietSames(store, config, answers, alerted)}`,
  ].join('\n\n') + '\n'
}

function alertLines(store: Store, first: EmailRow, emails: EmailRow[], post: Post | undefined): string {
  // The email itself says who raised it, also when it took both engines. The last such line is the email's own.
  const by = [...first.text.matchAll(/^זוהה על ידי: (.+)$/gm)].at(-1)?.[1] ?? '-'
  const names = by.replace('מילות מפתח', 'words').replace('Claude', 'claude').replace('Gemini', 'gemini').replace(' ו-', ' and ')
  const score = (engine: EngineName) => {
    const row = post && store.answerFor(engine, post)
    return `${engine} ${!row ? '-' : row.kind === null ? 'not listed' : row.sure}`
  }
  const later = emails.find(email => email.eventId === first.eventId && email.kind !== 'first')
  const how = later?.kind === 'cleared' ? 'cleared' : later ? 'got bigger' : 'nothing more'
  const ended = first.state !== 'sent' ? 'not sent' : later && later.state !== 'sent' ? `${how}, not sent` : how
  return [
    `${moment(first.createdAt)}  event ${first.eventId}  ${first.subject}`,
    `  raised by ${names}${post ? `, from ${where(post)} posted ${hhmm(post.at)}` : ''}`,
    `  scores: ${ENGINES.map(score).join(', ')}`,
    `  ended: ${ended}`,
  ].join('\n')
}

function days(store: Store, config: JudgeConfig, from: number, to: number): string[] {
  const list: string[] = []
  for (let day = israelDay(from); day.start < to; day = israelDay(day.end + HOUR)) {
    const lines = ENGINES.map(engine => {
      const calls = store.callsSince(engine, day.start).filter(call => call.at < day.end)
      // Like the cap: a call refused for the sign-in or a limit used nothing.
      const refused = calls.filter(call => call.error === 'login' || call.error === 'limit')
      const failed = calls.filter(call => call.error !== null)
      const reasons = [...new Set(failed.map(call => call.error!))].sort()
        .map(reason => `${reason} ${failed.filter(call => call.error === reason).length}`)
      const sum = (key: 'tokensIn' | 'tokensOut') => calls.reduce((total, call) => total + call[key], 0)
      return `  ${engine}: ${calls.length - refused.length} of ${config[engine].dailyCalls} calls `
        + `(tests ${calls.filter(call => call.test).length}), ${refused.length} refused and not counted, `
        + `${failed.length} failed${reasons.length ? ` (${reasons.join(', ')})` : ''}; `
        // The server that runs Gemini reports no counts.
        + `tokens${engine === 'gemini' ? ' (estimates)' : ''} ${sum('tokensIn')} in, ${sum('tokensOut')} out`
    })
    list.push([date(day.start), ...lines].join('\n'))
  }
  return list
}

function hitLine({ row, post }: Answered, alerted: Set<number>): string {
  const why = row.outcome !== 'none' ? `${row.outcome}: ${WHY[row.outcome as keyof typeof WHY]}`
    : row.eventId === null ? 'nothing to clear'
    : `part of event ${row.eventId}${alerted.has(row.eventId) ? ', which was alerted' : ''}`
  return `${moment(row.answeredAt)}  ${row.by} ${row.kind} ${row.sure}  ${where(post)}  ${why}  "${clean(row.title)}"`
}

function delays(
  answers: Answered[], firsts: EmailRow[], raising: Map<number, { post: Post } | undefined>,
): string[] {
  // Each post once: its first answer of each kind.
  const firstOfEach = (list: Answered[]) =>
    [...new Map(list.toReversed().map(answer => [JSON.stringify([answer.post.source, answer.post.id]), answer])).values()]
  const line = (label: string, times: number[], things: string) => {
    if (!times.length) return `to ${label}: -`
    const sorted = times.toSorted((a, b) => a - b), half = sorted.length >> 1
    const middle = sorted.length % 2 ? sorted[half]! : (sorted[half - 1]! + sorted[half]!) / 2
    return `to ${label}: ${duration(middle)} middle, ${duration(sorted.at(-1)!)} slowest (${times.length} ${things})`
  }
  const answeredBy = (by: AnswerRow['by']) =>
    firstOfEach(answers.filter(({ row }) => row.by === by)).map(({ row, post }) => row.answeredAt - post.at)
  const sent = firsts.flatMap(email => {
    const post = raising.get(email.eventId)?.post
    return email.sentAt !== null && post ? [email.sentAt - post.at] : []
  })
  return [
    line('read', firstOfEach(answers).map(({ post, seenAt }) => seenAt - post.at), 'posts'),
    ...ENGINES.map(engine => line(`${engine} answering`, answeredBy(engine), 'posts')),
    line('sent', sent, 'emails'),
  ]
}

function duration(ms: number): string {
  const seconds = Math.round(ms / 1000)
  return seconds < 60 ? `${seconds} s` : `${Math.floor(seconds / 60)} min ${seconds % 60} s`
}

// A new attack could hide in such a "same". The owner decides later whether a rule is needed.
function quietSames(store: Store, config: JudgeConfig, answers: Answered[], alerted: Set<number>): number {
  return answers.filter(({ row, post }) => {
    if (row.kind !== 'same' || row.by === 'words' || row.eventId === null || !alerted.has(row.eventId)) return false
    if (row.sure < bar(config[row.by].dial, config[row.by].middle)) return false
    const reports = store.reports(row.eventId)
    const own = reports.findIndex(other => other.row.by === row.by && other.post.source === post.source && other.post.id === post.id)
    const before = reports.slice(0, own).filter(other => other.post.source !== post.source || other.post.id !== post.id)
    return before.length > 0 && post.at - Math.max(...before.map(other => other.post.at)) >= QUIET_MS
  }).length
}

function main(): void {
  const text = process.argv[2] ?? String(DEFAULT_DAYS)
  const count = Number(text)
  if (!/^\d+$/.test(text) || count < 1 || count > MOST_DAYS) return fail(`Give a number of days from 1 to ${MOST_DAYS}.`)
  try {
    const { dbPath } = readSettings(process.env)
    if (!existsSync(dbPath)) return fail('There is no database yet. Start the service first, or set ALERT_DB.')
    const config = readJudgeConfig(fileURLToPath(new URL('../config/judge.json', import.meta.url)))
    const store = new Store(dbPath)
    const now = systemClock.now()
    // Whole days, today included.
    process.stdout.write(report(store, config, israelDay(israelDay(now).start - (count - 1) * 24 * HOUR + HOUR * 2).start, now))
    store.close()
  } catch (error) {
    fail(error instanceof Error ? error.message : 'The report failed.')
  }
}

function fail(message: string): void {
  console.error(message)
  process.exitCode = 1
}

if (import.meta.main) main()
