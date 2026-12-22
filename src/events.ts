// The event memory: the only place that opens events and decides to send.
import { HOUR, MINUTE } from './clock.ts'
import type { AnswerRow, Area, By, EmailKind, EngineName, EventRow, Kind, Outcome, Post, Store, When } from './store.ts'

export const WEAK_MARGIN = 15, SECOND_CHANNEL_MS = 10 * MINUTE, SAME_AREA_MS = HOUR
const TOO_OLD_MS = 30 * MINUTE, OTHER_ENGINE_MS = 20_000
const HOURLY_CAP = 5, DAILY_CAP = 10

export interface Hit {
  post: Post; kind: Kind
  event: string | null                                   // "e12" = an open event; "p3" = the event of post 3 in the same answer
  area: Area; when: When; sure: number; title: string; official: boolean
}
export interface Answer { by: By; askedAt: number; posts: Post[]; hits: Hit[] }     // posts: all that were asked about, numbered from 0
export interface EmailRequest { eventId: number; kind: EmailKind; title: string; post: Post; firstEmailAt: number | null; by: By[] }
export interface MemoryDeps {
  store: Store; now: () => number
  bar: (engine: EngineName) => number
  available: (engine: EngineName) => boolean             // on, under its cap, and its last call worked
  askNow: (engine: EngineName) => void                   // skip the pacing wait
  queueEmail: (r: EmailRequest) => void
  onCap: () => void
}

// One transaction. `afterwards` runs only once everything is saved.
interface Turn { d: MemoryDeps; now: number; afterwards: (() => void)[] }
// An answer being worked through: `hits` and `eventIds` are numbered like its posts.
interface Reading extends Turn { by: By; hits: (Hit | undefined)[]; eventIds: (number | null)[] }
interface Decision { eventId: number | null; outcome: Outcome }

const NOTHING: Decision = { eventId: null, outcome: 'none' }

export function applyAnswer(d: MemoryDeps, a: Answer): void {
  inOneTurn(d, turn => {
    const hits = a.posts.map(post => a.hits.find(hit => samePost(hit.post, post)))
    const reading: Reading = { ...turn, by: a.by, hits, eventIds: a.posts.map(() => null) }
    // `new` comes first, so that a hit can point at a later post.
    const isNew = (i: number) => hits[i]?.kind === 'new'
    const order = [...a.posts.keys()]
    for (const i of [...order.filter(isNew), ...order.filter(i => !isNew(i))]) {
      const decision = decide(reading, i)
      reading.eventIds[i] = decision.eventId
      d.store.logAnswer(answerRow(a, a.posts[i]!, hits[i], decision, turn.now))
    }
    if (a.by !== 'words') d.store.leaveQueue(a.by, a.posts, 'answered')
  })
}

// Sends the all-clears that have waited long enough for the other engine. Everything is worked out from the store, so a
// restart loses none. It runs every second, so whatever fails is simply tried again.
export function settleClears(d: MemoryDeps): void {
  ignoringErrors(() => {
    for (const event of d.store.openEvents(d.now()))
      if (event.clearedAt !== null && event.secondKind === null)
        ignoringErrors(() => inOneTurn(d, turn => settleClear(turn, event, event.clearedAt!)))
  })
}

function decide(r: Reading, i: number): Decision {
  const hit = r.hits[i]
  if (!hit || (r.by === 'words' && hit.kind === 'cleared')) return NOTHING
  const strength = strengthOf(r, hit)
  if (strength !== 'strong' && strength !== 'weak') return { eventId: null, outcome: strength }
  const strong = strength === 'strong'
  const { event, kind } = eventFor(r, i, hit)
  if (kind === 'cleared' && !event) return NOTHING
  if (event && event.firstEmailAt !== null) return afterFirstEmail(r, hit, kind, event, strong)
  if (kind === 'cleared') return { eventId: relate(r, event, hit, { closed: true }), outcome: 'none' }
  return beforeFirstEmail(r, hit, event, strong)
}

// 1. Strength

function strengthOf(r: Reading, hit: Hit): 'strong' | 'weak' | 'earlier' | 'below_bar' {
  if (r.by === 'words') return 'strong'
  const bar = r.d.bar(r.by)
  if (hit.kind === 'cleared') return hit.sure >= bar ? 'strong' : 'below_bar'
  if (hit.sure < bar - WEAK_MARGIN) return 'below_bar'
  if (hit.when === 'earlier') return 'earlier'
  return hit.sure >= bar && hit.when === 'now' ? 'strong' : 'weak'
}

// 2. Which event

// The kind can change on the way: a `new` that belongs to a known event is `same` or `bigger`.
function eventFor(r: Reading, i: number, hit: Hit): { event: EventRow | null; kind: Kind } {
  // By the post's time, so that a slow engine still finds an event that was waiting then.
  const open = r.d.store.openEvents(hit.post.at)
  // The other engine may have placed this post already. A post's event is always open at the post's own time, unless it
  // was closed; then a sure report must be able to start over.
  const ownId = r.d.store.eventOf(hit.post)
  const own = open.find(event => event.id === ownId)
  if (own) return { event: own, kind: hit.kind === 'new' ? 'same' : hit.kind }

  if (hit.kind !== 'new') {
    const event = hit.event === null ? open.findLast(event => fits(event.area, hit.area)) : namedEvent(r, i, open)
    if (event && fits(event.area, hit.area)) return { event, kind: hit.kind }
    if (hit.kind === 'cleared') return { event: null, kind: 'cleared' }
  }
  return eventNearNew(open, hit)
}

// Follows "p3" from post to post. Posts that name each other, or nothing real, name no event.
function namedEvent(r: Reading, from: number, open: EventRow[]): EventRow | undefined {
  const passed = new Set<number>()
  for (let i = from; !passed.has(i);) {
    passed.add(i)
    const hit = r.hits[i]
    // The event a `new` hit names counts for nothing.
    const name = hit && hit.kind !== 'new' ? hit.event : null
    const [, letter, digits] = name?.match(/^([ep])(\d+)$/) ?? []
    if (!letter) return undefined
    if (letter === 'e') return open.find(event => event.id === Number(digits))
    i = Number(digits)
    const eventId = r.eventIds[i] ?? null
    if (eventId !== null) return open.find(event => event.id === eventId)
  }
  return undefined
}

function fits(a: Area, b: Area): boolean {
  return a === b || a === 'unknown' || b === 'unknown'
}

// 3. "New" near an open event

// Reports of one attack come from many places at once, and must not become an email each.
function eventNearNew(open: EventRow[], hit: Hit): { event: EventRow | null; kind: Kind } {
  const emailed = open.findLast(event => event.firstEmailAt !== null && event.secondKind !== 'cleared'
    && fits(event.area, hit.area) && apart(event.lastRelatedAt, hit.post.at) < SAME_AREA_MS)
  if (emailed) return { event: emailed, kind: 'bigger' }
  // An unknown area isn't enough here: joining the wrong event could make an alert out of two unrelated weak reports.
  const waiting = open.findLast(event => event.waiting && event.area === hit.area && hit.area !== 'unknown')
  if (waiting) return { event: waiting, kind: 'same' }
  return { event: null, kind: 'new' }
}

// 4. No email yet

function beforeFirstEmail(r: Reading, hit: Hit, event: EventRow | null, strong: boolean): Decision {
  const old = isOld(r, hit.post)
  if (old && !strong) return { eventId: null, outcome: 'too_old' }
  const partner = strong || !event ? null : otherChannelsReport(r, event, hit)
  if (!strong && !partner)
    return { eventId: relate(r, event, hit, event ? {} : { waiting: true }), outcome: 'waits_for_channel' }
  // From here the event is no longer a mere suspicion, even if its email is held: a later post can still send it.
  const eventId = relate(r, event, hit, { waiting: false })
  if (old) return { eventId, outcome: 'too_old' }
  const by = inOrder(partner ? [partner.by, r.by] : [r.by])
  return { eventId, outcome: send(r, { eventId, kind: 'first', title: hit.title, post: hit.post, firstEmailAt: null, by }) }
}

function otherChannelsReport(r: Reading, event: EventRow, hit: Hit): AnswerRow | undefined {
  return r.d.store.waitingReports(event.id).findLast(({ row, post }) =>
    row.outcome === 'waits_for_channel' && row.kind !== 'cleared' && isSecondChannel(post, hit.post)
    && apart(post.at, hit.post.at) < SECOND_CHANNEL_MS)?.row
}

// Channels copy each other, so the same words count once.
function isSecondChannel(a: Post, b: Post): boolean {
  const words = (post: Post) => post.text.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '')
  return a.source !== b.source && words(a) !== words(b)
}

// 5. Email already sent

function afterFirstEmail(r: Reading, hit: Hit, kind: Kind, event: EventRow, strong: boolean): Decision {
  const eventId = relate(r, event, hit)
  if (kind === 'cleared') return { eventId, outcome: event.secondKind ? 'already_sent' : voteToClear(r, hit, event) }
  if (kind !== 'bigger') return { eventId, outcome: 'none' }
  if (event.secondKind) return { eventId, outcome: 'already_sent' }
  if (!strong || !hit.official) return { eventId, outcome: 'waits_for_official' }
  if (isOld(r, hit.post)) return { eventId, outcome: 'too_old' }
  const { title, post } = hit
  return { eventId, outcome: send(r, { eventId, kind: 'bigger', title, post, firstEmailAt: event.firstEmailAt, by: [r.by] }) }
}

// An all-clear needs an official word or two channels, and then both engines.
interface Vote { by: By; post: Post; title: string; official: boolean }

function voteToClear(r: Reading, hit: Hit, event: EventRow): Outcome {
  const votes = [...savedVotes(r, event), { ...hit, by: r.by }]
  if (!channelsAgree(votes)) return 'waits_for_channel'
  const other = engineWithoutVote(votes)
  const stand = standOf(r, other, votes)
  if (stand === 'agrees') return sendClear(r, event, votes)
  if (stand === 'disagrees') stopWaiting(r, event)
  else {
    r.d.store.updateEvent(event.id, { clearedAt: event.clearedAt ?? r.now })
    r.afterwards.push(() => r.d.askNow(other!))
  }
  return 'waits_for_engine'
}

function settleClear(turn: Turn, event: EventRow, clearedAt: number): void {
  const votes = savedVotes(turn, event)
  if (!channelsAgree(votes)) return
  const stand = standOf(turn, engineWithoutVote(votes), votes)
  if (stand === 'disagrees') stopWaiting(turn, event)
  else if (stand === 'agrees' || turn.now - clearedAt >= OTHER_ENGINE_MS) sendClear(turn, event, votes)
}

function savedVotes(turn: Turn, event: EventRow): Vote[] {
  return turn.d.store.waitingReports(event.id).filter(({ row }) => row.kind === 'cleared')
    .map(({ row, post }) => ({ by: row.by, post, title: row.title, official: row.official }))
}

function channelsAgree(votes: Vote[]): boolean {
  return votes.some(vote => vote.official || votes.some(other => isSecondChannel(vote.post, other.post)))
}

function engineWithoutVote(votes: Vote[]): EngineName | undefined {
  return (['claude', 'gemini'] as const).find(engine => !votes.some(vote => vote.by === engine))
}

// Where the engine without a vote stands, judged on the newest clearing post.
function standOf({ d }: Turn, engine: EngineName | undefined, votes: Vote[]): 'agrees' | 'disagrees' | 'silent' {
  if (!engine) return 'agrees'
  // Looked at before `available`: an engine that read the post and disagreed still does when it can't be reached.
  const answer = d.store.answerFor(engine, newestOf(votes).post)
  if (answer && !(answer.kind === 'cleared' && answer.sure >= d.bar(engine))) return 'disagrees'
  return d.available(engine) ? 'silent' : 'agrees'
}

function sendClear(turn: Turn, event: EventRow, votes: Vote[]): Outcome {
  const { title, post } = newestOf(votes)
  const outcome = send(turn, {
    eventId: event.id, kind: 'cleared', title, post, firstEmailAt: event.firstEmailAt, by: inOrder(votes.map(vote => vote.by)),
  })
  if (outcome === 'capped') stopWaiting(turn, event)
  return outcome
}

// Until the next vote. Without this, settleClears would report the cap every second, and an all-clear after a
// disagreement would find its 20 seconds already over.
function stopWaiting(turn: Turn, event: EventRow): void {
  turn.d.store.updateEvent(event.id, { clearedAt: null })
}

function newestOf(votes: Vote[]): Vote {
  return votes.reduce((newest, vote) => vote.post.at >= newest.post.at ? vote : newest)
}

// Shared

function send(turn: Turn, r: EmailRequest): Outcome {
  const { d } = turn, { store } = d
  if (store.countEmails(turn.now - HOUR) >= HOURLY_CAP || store.countEmails(turn.now - 24 * HOUR) >= DAILY_CAP) {
    turn.afterwards.push(() => d.onCap())
    return 'capped'
  }
  d.queueEmail(r)
  store.updateEvent(r.eventId, r.kind === 'first' ? { title: r.title, firstEmailAt: turn.now } : { secondKind: r.kind })
  return 'email'
}

// Adds the hit's post to the event, or opens one for it.
function relate(turn: Turn, event: EventRow | null, hit: Hit, change: Partial<Omit<EventRow, 'id'>> = {}): number {
  const { store } = turn.d
  const { area, title, post: { at } } = hit
  if (!event) {
    return store.insertEvent({
      title, area, openedAt: at, lastRelatedAt: at, waiting: false, closed: false,
      firstEmailAt: null, clearedAt: null, secondKind: null, ...change,
    })
  }
  store.updateEvent(event.id, {
    lastRelatedAt: Math.max(event.lastRelatedAt, at),
    // An event that stays unknown would take in every other area for hours.
    area: event.area === 'unknown' ? area : event.area, ...change,
  })
  return event.id
}

function answerRow(a: Answer, post: Post, hit: Hit | undefined, decision: Decision, answeredAt: number): AnswerRow {
  const { kind, area, when, sure, title, official } = hit
    ?? { kind: null, area: 'unknown', when: 'unclear', sure: 0, title: '', official: false }
  return {
    by: a.by, source: post.source, postId: post.id, kind, area, when, sure, title, official, ...decision,
    askedAt: a.askedAt, answeredAt,
  }
}

function inOneTurn(d: MemoryDeps, run: (turn: Turn) => void): void {
  const afterwards: (() => void)[] = []
  d.store.tx(() => run({ d, now: d.now(), afterwards }))
  for (const call of afterwards) call()
}

function ignoringErrors(run: () => void): void {
  try {
    run()
  } catch {
    // The caller tries again.
  }
}

function inOrder(by: By[]): By[] {
  return (['claude', 'gemini', 'words'] as const).filter(name => by.includes(name))
}

function isOld(turn: Turn, post: Post): boolean {
  return turn.now - post.at >= TOO_OLD_MS
}

function apart(a: number, b: number): number {
  return Math.abs(a - b)
}

function samePost(a: Post, b: Post): boolean {
  return a.source === b.source && a.id === b.id
}
