// What an engine is asked, how sure it has to be, and what is taken from its answer.
import { readFileSync } from 'node:fs'
import { hhmm } from './clock.ts'
import type { Hit } from './events.ts'
import type { EngineErrorReason, EngineName, EventRow, Post, RecentAlert } from './store.ts'

export interface EngineConfig {
  dial: number; middle: number; model: string; effort: string; dailyCalls: number; slowAfterCalls: number; timeoutSeconds: number
}
export interface JudgeConfig {
  claude: EngineConfig & { maxBudgetUsd: number }
  gemini: EngineConfig & { googleDailyLimit: number | null; maxOutputTokens: number }
  openEventGapSeconds: number; slowGapSeconds: number
}
export interface CallResult { raw: unknown; tokensIn: number; tokensOut: number }
export interface Engine { name: EngineName; ask(input: string, signal: AbortSignal): Promise<CallResult> }

// The message must never hold an address, a key or a post's text.
export class EngineError extends Error {
  reason: EngineErrorReason
  constructor(reason: EngineErrorReason, message: string = reason) {
    super(message)
    this.name = 'EngineError'
    this.reason = reason
  }
}

const KINDS = ['new', 'same', 'bigger', 'cleared'] as const
const AREAS = ['north', 'west_bank', 'gaza_border', 'east', 'center', 'neighbor', 'whole_country', 'other', 'unknown'] as const
const WHENS = ['now', 'earlier', 'unclear'] as const

export const answerSchema: object = {
  type: 'object',
  properties: {
    hits: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          id: { type: 'integer' },
          kind: { type: 'string', enum: KINDS },
          event: { type: ['string', 'null'] },
          like: { type: ['string', 'null'] },
          planned: { type: 'boolean' },
          area: { type: 'string', enum: AREAS },
          when: { type: 'string', enum: WHENS },
          sure: { type: 'integer' },
          title: { type: 'string' },
          official: { type: 'boolean' },
        },
        required: ['id', 'kind', 'event', 'like', 'planned', 'area', 'when', 'sure', 'title', 'official'],
      },
    },
  },
  required: ['hits'],
}

// Settings

export function readJudgeConfig(path: string): JudgeConfig {
  const file = asObject(JSON.parse(readFileSync(path, 'utf8')))
  const claude = asObject(file.claude), gemini = asObject(file.gemini)
  const config: JudgeConfig = {
    claude: { ...readEngine('claude', claude), maxBudgetUsd: check('claude.maxBudgetUsd', claude.maxBudgetUsd, isAboveZero) },
    gemini: {
      ...readEngine('gemini', gemini),
      googleDailyLimit: gemini.googleDailyLimit === null ? null
        : check('gemini.googleDailyLimit', gemini.googleDailyLimit, isDailyLimit),
      maxOutputTokens: check('gemini.maxOutputTokens', gemini.maxOutputTokens, isCount),
    },
    openEventGapSeconds: check('openEventGapSeconds', file.openEventGapSeconds, isCount),
    slowGapSeconds: check('slowGapSeconds', file.slowGapSeconds, isCount),
  }
  const { googleDailyLimit } = config.gemini
  if (googleDailyLimit !== null) {
    config.gemini.dailyCalls = Math.min(config.gemini.dailyCalls, Math.floor(googleDailyLimit * 4 / 5))
    config.gemini.slowAfterCalls = Math.floor(config.gemini.dailyCalls * 5 / 8)
  }
  return config
}

function readEngine(name: EngineName, engine: Record<string, unknown>): EngineConfig {
  if (!Object.keys(engine).length) throw new Error(`judge config: ${name} is missing`)
  const field = <T>(key: keyof EngineConfig, is: (value: unknown) => value is T) => check(`${name}.${key}`, engine[key], is)
  return {
    dial: field('dial', isDial),
    middle: field('middle', isMiddle),
    model: field('model', isText),
    effort: field('effort', isText),
    dailyCalls: field('dailyCalls', isCount),
    slowAfterCalls: field('slowAfterCalls', isCount),
    timeoutSeconds: field('timeoutSeconds', isCount),
  }
}

function check<T>(name: string, value: unknown, is: (value: unknown) => value is T): T {
  if (!is(value)) throw new Error(`judge config: ${name} is missing or out of range`)
  return value
}

const isText = (value: unknown): value is string => typeof value === 'string' && value !== ''
const isDial = (value: unknown): value is number => typeof value === 'number' && value >= 0 && value <= 100
// Under 10, the bar would rise from dial 50 to 100.
const isMiddle = (value: unknown): value is number => isDial(value) && value >= 10
const isCount = (value: unknown): value is number => Number.isInteger(value) && (value as number) > 0
// Under 10, there would be next to no calls left, or none.
const isDailyLimit = (value: unknown): value is number => isCount(value) && value >= 10
const isAboveZero = (value: unknown): value is number => Number.isFinite(value) && (value as number) > 0

// How sure an engine must be. Two straight lines: from 100 at dial 1 to the middle at dial 50, and on to 10 at dial 100.
export function bar(dial: number, middle: number): number {
  if (dial === 0) return Infinity
  const line = dial <= 50
    ? Math.min(100, 100 + (middle - 100) * (dial - 1) / 49)
    : middle + (10 - middle) * (dial - 50) / 50
  // So that a `sure` equal to the middle reaches it.
  return Math.round(line * 100) / 100
}

// The input

const POST_CUT = 300, BACKGROUND_CUT = 200, EVENTS_SHOWN = 10, ALERTS_SHOWN = 20

const israelDay = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Jerusalem', day: '2-digit', month: '2-digit' })

export function buildInput(now: number, posts: Post[], open: EventRow[], background: Post[], recent: RecentAlert[]): string {
  const asked = new Set(posts.map(postKey))
  const shown = (post: Post, length: number) =>
    ({ at: hhmm(post.at), source: post.source, text: cut(post.text.replace(/\s+/g, ' '), length) })
  return JSON.stringify({
    now: dayAndTime(now),
    open_events: open.toSorted((a, b) => a.lastRelatedAt - b.lastRelatedAt).slice(-EVENTS_SHOWN)
      .map(e => ({
        event: `e${e.id}`, title: e.title, opened: hhmm(e.openedAt), last: hhmm(e.lastRelatedAt),
        // Before the all-clear is sent, `clearedAt` only says since when it waits.
        ...(e.secondKind === 'cleared' && e.clearedAt !== null ? { cleared: hhmm(e.clearedAt) } : {}),
      })),
    recent_alerts: recent.slice(-ALERTS_SHOWN)
      .map(({ eventId, title, area, at }) => ({ alert: `a${eventId}`, at: dayAndTime(at), area, title })),
    background: background.filter(post => !asked.has(postKey(post))).map(post => shown(post, BACKGROUND_CUT)),
    posts: posts.map((post, id) => ({ id, ...shown(post, POST_CUT) })),
  })
}

const dayAndTime = (at: number) => `${israelDay.format(at)} ${hhmm(at)}`
const postKey = (post: Post) => JSON.stringify([post.source, post.id])

// Never leaves half of a surrogate pair.
function cut(text: string, length: number): string {
  return text.slice(0, length).replace(/[\uD800-\uDBFF]$/, '')
}

// The answer

const TITLE_CUT = 60

export function readHits(raw: unknown, posts: Post[]): { hits: Hit[]; dropped: string[] } {
  const list = asObject(raw).hits
  if (!Array.isArray(list)) throw new EngineError('bad_answer', 'the answer has no list of hits')
  const hits: Hit[] = [], dropped: string[] = [], taken = new Set<number>()
  list.forEach((value, index) => {
    const drop = (why: string) => dropped.push(`entry ${index}: ${why}`)
    const entry = asObject(value)
    const { sure } = entry
    const id = typeof entry.id === 'string' && /^\d+$/.test(entry.id) ? Number(entry.id) : entry.id
    const post = typeof id === 'number' ? posts[id] : undefined
    const kind = KINDS.find(kind => kind === entry.kind)
    if (!post) return drop('not the id of a post asked about')
    if (taken.has(id as number)) return drop('a second entry for one post')
    if (!kind) return drop('unknown kind')
    if (!(typeof sure === 'number' && sure >= 1 && sure <= 100)) return drop('sure is not from 1 to 100')
    taken.add(id as number)
    hits.push({
      post, kind, sure,
      event: typeof entry.event === 'string' && /^[ep]\d+$/.test(entry.event) ? entry.event : null,
      like: typeof entry.like === 'string' && /^a\d+$/.test(entry.like) ? entry.like : null,
      planned: entry.planned === true,
      area: AREAS.find(area => area === entry.area) ?? 'unknown',
      when: WHENS.find(when => when === entry.when) ?? 'unclear',
      title: typeof entry.title === 'string' ? oneLine(entry.title) : '',
      official: entry.official === true,
    })
  })
  return { hits, dropped }
}

// Format characters, such as the direction marks, go first: \s would turn one of them into a space.
export function oneLine(text: string, length = TITLE_CUT): string {
  const clean = text.replace(/[\p{Cf}\p{Cs}]/gu, '').replace(/\s+/g, ' ').replace(/\p{Cc}/gu, '')
  return cut(clean.replace(/ +/g, ' ').trim(), length).trimEnd()
}

// Anything else counts as an object with no fields.
function asObject(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : {}
}
