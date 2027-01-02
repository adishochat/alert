// The event memory: the only place that opens events and decides to send.
import { HOUR, MINUTE } from './clock.ts'
import type { AnswerRow, Area, By, EmailKind, EngineName, EventRow, Kind, Outcome, Post, Store, When } from './store.ts'
import { reportsInvaders } from './words.ts'

export const WEAK_MARGIN = 15, SECOND_CHANNEL_MS = 10 * MINUTE, SAME_AREA_MS = HOUR
// Channels go on repeating a report after it was ruled out, and engines call that `same` or `bigger`: on 30 Nov 2026 one
// did three minutes later. After this long it's taken for a new attack.
export const REPEATS_MS = 15 * MINUTE
// A `same` that names the event is believed for longer. The engines see that it was ruled out, and are told to call danger that
// is back `new`. On 31 Dec 2026 a channel told of a car at the airport 28 minutes after the all-clear, and it became an alert.
export const NAMED_REPEATS_MS = HOUR
// The owner wants a very good reason for a second alert this soon after another. The engines are told to give 80 or more
// to what plainly fits the rule.
const CLOSE_MS = HOUR, GOOD_REASON_SURE = 80
// The owner wants an event that is like an alert of the last week to count as less extreme. The engine says which alert it's
// like, and this is taken off its score. Enough to hold back a second shooting at forces in southern Syria, which Claude gives
// up to 75.
export const LIKE_MS = 7 * 24 * HOUR
const LIKE_LOWERS = 35
// An event of unknown area, such as an alert by words, could be anywhere, so it takes in other reports only briefly.
const UNKNOWN_AREA_MS = 10 * MINUTE
const TOO_OLD_MS = 30 * MINUTE, OTHER_ENGINE_MS = 20_000
const HOURLY_CAP = 5, DAILY_CAP = 10

export interface Hit {
  post: Post; kind: Kind
  event: string | null                                   // "e12" = an open event; "p3" = the event of post 3 in the same answer
  like: string | null                                    // "a12" = it's like the alert about event 12
  planned: boolean                                       // it's part of an operation that Israel or the US began, or comes of one
  area: Area; when: When; sure: number; title: string; official: boolean
}
export interface Answer { by: By; askedAt: number; posts: Post[]; hits: Hit[] }     // posts: all that were asked about, numbered from 0
export interface EmailRequest { eventId: number; kind: EmailKind; title: string; post: Post; firstEmailAt: number | null; by: By[] }
export interface MemoryDeps {
  store: Store; now: () => number
  channelOf: (source: string) => string                  // the same for two sources of one channel
  bar: (engine: EngineName) => number
  available: (engine: EngineName) => boolean             // on, under its cap, and its last call worked
  askNow: (engine: EngineName) => void                   // skip the pacing wait
  queueEmail: (r: EmailRequest) => void
  onCap: () => void
  onError?: (error: unknown) => void                     // for what fails in settleClears, or after an answer was saved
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
  reportingErrors(d, () => {
    for (const event of d.store.openEvents(d.now()))
      if (event.clearedAt !== null && event.secondKind === null)
        reportingErrors(d, () => inOneTurn(d, turn => settleClear(turn, event, event.clearedAt!)))
  })
}

function decide(r: Reading, i: number): Decision {
  const hit = r.hits[i]
  if (!hit || (r.by === 'words' && hit.kind === 'cleared')) return NOTHING
  const strength = strengthOf(r, hit)
  if (strength !== 'strong' && strength !== 'weak') return { eventId: null, outcome: strength }
  const strong = strength === 'strong'
  const { event, kind } = eventFor(r, i, hit, strong)
  if (kind === 'cleared' && !event) return NOTHING
  if (event && event.firstEmailAt !== null) return afterFirstEmail(r, hit, kind, event, strong)
  if (kind === 'cleared') return { eventId: relate(r, event, hit, { closed: true }), outcome: 'none' }
  return beforeFirstEmail(r, hit, event, strong)
}

// 1. Strength

function strengthOf(r: Reading, hit: Hit): 'strong' | 'weak' | 'earlier' | 'below_bar' | 'planned' {
  if (r.by === 'words') return 'strong'
  const bar = r.d.bar(r.by)
  if (hit.kind === 'cleared') return hit.sure >= bar ? 'strong' : 'below_bar'
  if (hit.sure < bar - WEAK_MARGIN) return 'below_bar'
  // The engines give these high scores all the same. On 2 Jan 2027 an operation in Iran and the answer to it sent nine emails.
  // But no operation explains attackers on the ground, and a slip of an engine must not silence them.
  if (hit.planned && !reportsInvaders(hit.post.text)) return 'planned'
  if (hit.when === 'earlier') return 'earlier'
  return hit.sure >= bar && hit.when === 'now' ? 'strong' : 'weak'
}

// 2. Which event

// The kind can change on the way: a `new` that belongs to a known event is `same` or `bigger`.
function eventFor(r: Reading, i: number, hit: Hit, strong: boolean): { event: EventRow | null; kind: Kind } {
  // By the post's time, so that a slow engine still finds an event that was waiting then.
  const open = r.d.store.openEvents(hit.post.at)
  const known = knownEvent(r, i, hit, strong, open)
  if (hit.kind === 'cleared') return { event: known ?? null, kind: 'cleared' }
  if (!known) return eventNearNew(r, open, hit)
  // Nobody was told about this event, but its attack may have gone out under another one: its area was unknown or wrong
  // until now, or its 10 minutes were over. Then it must not send a first email of its own.
  const area = hit.area === 'unknown' ? known.area : hit.area
  const told = known.firstEmailAt === null && area !== 'unknown' && emailedNear(r, open.filter(event => event.area === area), hit)
  if (told) return { event: told, kind: 'bigger' }
  return { event: known, kind: hit.kind === 'new' ? 'same' : hit.kind }
}

// The event the other engine already gave this post, or else the one the hit points at.
function knownEvent(r: Reading, i: number, hit: Hit, strong: boolean, open: EventRow[]): EventRow | undefined {
  // A post's event is always open at the post's own time, unless it was closed; then a sure report must be able to start
  // over.
  const ownId = r.d.store.eventOf(hit.post)
  const own = open.find(event => event.id === ownId)
  const pointedAt = hit.event === null ? undefined : namedEvent(r, i, open)
  if (own && !isOver(own, hit, own === pointedAt) && !(strong && leaves(r, own, hit))) return own
  if (hit.kind === 'new') return undefined
  // The latest event is chosen first and may then turn out to be over: the hit never falls back to an older one.
  const event = hit.event === null ? open.findLast(event => fits(event.area, hit.area)) : pointedAt
  if (!event || isOver(event, hit, event === pointedAt)) return undefined
  // Two engines can give one attack different areas, so soon after an alert, or after its all-clear, the event's name counts
  // for more than the area.
  const named = hit.kind !== 'cleared' && alertedCloseTo(r, event, hit)
    || hit.kind === 'same' && event === pointedAt && event.secondKind === 'cleared'
  return named || fits(event.area, hit.area) ? event : undefined
}

// Whether people were alerted about this event, with no all-clear since, and another post reported it within the hour.
function alertedCloseTo(r: Reading, event: EventRow, hit: Hit): boolean {
  return event.firstEmailAt !== null && event.secondKind !== 'cleared'
    && withoutPost(r, event, hit.post).posts.some(other => apart(other.at, hit.post.at) < CLOSE_MS)
}

// Whether a sure report leaves the event the other engine chose for its post: neither engine can overrule the other, so
// one that sees another attack must still be able to send. Not if this very post already sent an alert; an all-clear isn't one.
function leaves(r: Reading, own: EventRow, hit: Hit): boolean {
  if (own.firstEmailAt === null || hit.kind === 'cleared') return false
  const sent = r.d.store.reports(own.id).some(({ row, post }) =>
    row.outcome === 'email' && row.kind !== 'cleared' && samePost(post, hit.post))
  if (sent) return false
  return hit.kind === 'new' ? !takesIn(r, own, hit) : !fits(withoutPost(r, own, hit.post).area, hit.area)
}

// Whether an all-clear has put the event behind us, so that this hit can't belong to it. `named`: the hit names this event.
function isOver(event: EventRow, hit: Hit, named: boolean): boolean {
  if (event.secondKind !== 'cleared' || event.clearedAt === null || hit.kind === 'cleared') return false
  const since = hit.post.at - event.clearedAt
  if (hit.kind === 'new') return since > 0
  return since >= (named && hit.kind === 'same' ? NAMED_REPEATS_MS : REPEATS_MS)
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

// An event that stays unknown would take in every other area for hours.
function areaWith(event: EventRow, hit: Hit): Area {
  return event.area === 'unknown' ? hit.area : event.area
}

// 3. "New" near an open event

// Reports of one attack come from many places at once, and must not become an email each.
function eventNearNew(r: Reading, open: EventRow[], hit: Hit): { event: EventRow | null; kind: Kind } {
  const emailed = emailedNear(r, open, hit)
  if (emailed) return { event: emailed, kind: 'bigger' }
  // An unknown area isn't enough here: joining the wrong event could make an alert out of two unrelated weak reports.
  const unsent = open.findLast(event => event.firstEmailAt === null && event.area === hit.area && hit.area !== 'unknown'
    && apart(event.lastRelatedAt, hit.post.at) < SAME_AREA_MS)
  if (unsent) return { event: unsent, kind: 'same' }
  return { event: null, kind: 'new' }
}

function emailedNear(r: Reading, open: EventRow[], hit: Hit): EventRow | undefined {
  return open.findLast(event => event.firstEmailAt !== null && takesIn(r, event, hit))
}

// Whether a `new` counts as a further report of an emailed event: from its area, and soon after another report of it.
function takesIn(r: Reading, event: EventRow, hit: Hit): boolean {
  const { at } = hit.post
  // A cleared event still takes in posts from before its all-clear: a slow engine may only now report one.
  if (event.secondKind === 'cleared' && (event.clearedAt === null || at > event.clearedAt)) return false
  const { area, posts } = withoutPost(r, event, hit.post)
  const within = area === 'unknown' ? UNKNOWN_AREA_MS : SAME_AREA_MS
  // Later reports count only if the email went out after this post. If not, they are news to people just like this one.
  const toldSince = event.firstEmailAt! >= at
  return fits(area, hit.area) && posts.some(other => (other.at <= at || toldSince) && apart(other.at, at) < within)
}

// The event as it would be without this post. The other engine may just have put the post there, which would make the
// event look recent and can even have given it its area.
function withoutPost(r: Reading, event: EventRow, post: Post): { area: Area; posts: Post[] } {
  const others = r.d.store.reports(event.id).filter(other => !samePost(other.post, post))
  // The same area as the stored one: from the report that sent the first email, or else the first that knew it.
  const sender = others.find(({ row }) => row.outcome === 'email')
  const area = [sender, ...others].find(other => other && other.row.area !== 'unknown')?.row.area ?? 'unknown'
  return { area, posts: others.map(other => other.post) }
}

// 4. No email yet

function beforeFirstEmail(r: Reading, hit: Hit, event: EventRow | null, isSure: boolean): Decision {
  const old = isOld(r, hit.post), similar = isLikeAnAlert(r, hit, event)
  const strong = isSure && !(similar && hit.sure - LIKE_LOWERS < r.d.bar(r.by as EngineName))
  if (old && !strong) return { eventId: null, outcome: 'too_old' }
  // Not a weak report either: a second channel with the same news doesn't make it more extreme. The event stays open for a
  // report that says more.
  if (similar && !strong) return { eventId: relate(r, event, hit, event ? {} : { waiting: true }), outcome: 'similar' }
  const partner = strong || !event ? null : otherChannelsReport(r, event, hit)
  if (!strong && !partner)
    return { eventId: relate(r, event, hit, event ? {} : { waiting: true }), outcome: 'waits_for_channel' }
  const goodReason = r.by === 'words' || (strong && hit.sure >= GOOD_REASON_SURE)
  if (!old && !goodReason && r.d.store.openEvents(hit.post.at).some(other => alertedCloseTo(r, other, hit)))
    return { eventId: relate(r, event, hit, event ? {} : { waiting: true }), outcome: 'too_close' }
  // From here the event is no longer a mere suspicion, even if its email is held: a later post can still send it.
  const eventId = relate(r, event, hit, { waiting: false })
  if (old) return { eventId, outcome: 'too_old' }
  const by = inOrder(partner ? [partner.by, r.by] : [r.by])
  const outcome = send(r, { eventId, kind: 'first', title: hit.title, post: hit.post, firstEmailAt: null, by })
  // People were told about this area. An earlier weak report may have given the event a wrong one.
  if (outcome === 'email' && hit.area !== 'unknown') r.d.store.updateEvent(eventId, { area: hit.area })
  return { eventId, outcome }
}

function isLikeAnAlert(r: Reading, hit: Hit, event: EventRow | null): boolean {
  if (r.by === 'words') return false
  // Only within one area, so that a slip of the engine can't hold back an attack elsewhere.
  if (hit.like !== null && r.d.store.recentAlerts(hit.post.at - LIKE_MS)
    .some(alert => `a${alert.eventId}` === hit.like && fits(alert.area, hit.area))) return true
  // Claude often says it only about the first post of an event. `bigger` is how an engine says that there's more to it now.
  return hit.kind === 'same' && event !== null
    && r.d.store.reports(event.id).some(({ row }) => row.by === r.by && row.outcome === 'similar')
}

function otherChannelsReport(r: Reading, event: EventRow, hit: Hit): AnswerRow | undefined {
  return r.d.store.waitingReports(event.id).findLast(({ row, post }) =>
    row.outcome === 'waits_for_channel' && row.kind !== 'cleared' && isSecondChannel(r, post, hit.post)
    && apart(post.at, hit.post.at) < SECOND_CHANNEL_MS)?.row
}

// Channels copy each other, so the same words count once.
function isSecondChannel({ d }: Turn, a: Post, b: Post): boolean {
  const words = (post: Post) => post.text.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '')
  return d.channelOf(a.source) !== d.channelOf(b.source) && words(a) !== words(b)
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
  if (!channelsAgree(r, votes)) return 'waits_for_channel'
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
  if (!channelsAgree(turn, votes)) return
  const stand = standOf(turn, engineWithoutVote(votes), votes)
  if (stand === 'disagrees') stopWaiting(turn, event)
  else if (stand === 'agrees' || turn.now - clearedAt >= OTHER_ENGINE_MS) sendClear(turn, event, votes)
}

function savedVotes(turn: Turn, event: EventRow): Vote[] {
  return turn.d.store.waitingReports(event.id).filter(({ row }) => row.kind === 'cleared')
    .map(({ row, post }) => ({ by: row.by, post, title: row.title, official: row.official }))
}

function channelsAgree(turn: Turn, votes: Vote[]): boolean {
  return votes.some(vote => vote.official || votes.some(other => isSecondChannel(turn, vote.post, other.post)))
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
  else turn.d.store.updateEvent(event.id, { clearedAt: post.at })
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
  // On a day of war the day's emails may be used up before attackers come in. The cap of an hour still holds for them.
  const dayIsFull = store.countEmails(turn.now - 24 * HOUR) >= DAILY_CAP && !(r.kind === 'first' && reportsInvaders(r.post.text))
  if (store.countEmails(turn.now - HOUR) >= HOURLY_CAP || dayIsFull) {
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
  const { at } = hit.post
  if (!event) {
    return store.insertEvent({
      title: hit.title, area: hit.area, openedAt: at, lastRelatedAt: at, waiting: false, closed: false,
      firstEmailAt: null, clearedAt: null, secondKind: null, ...change,
    })
  }
  store.updateEvent(event.id, { lastRelatedAt: Math.max(event.lastRelatedAt, at), area: areaWith(event, hit), ...change })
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
  // An error thrown from here would look as if nothing was saved.
  for (const call of afterwards) reportingErrors(d, call)
}

function reportingErrors(d: MemoryDeps, run: () => void): void {
  try {
    run()
  } catch (error) {
    try {
      d.onError?.(error)
    } catch {
      // The rest goes on without the report.
    }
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
