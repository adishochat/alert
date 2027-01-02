// The database. Only this file touches node:sqlite.
import { mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import { DatabaseSync, type SQLInputValue } from 'node:sqlite'
import { HOUR, MINUTE } from './clock.ts'

export interface Post { source: string; id: string; at: number; text: string; url: string }
export type EngineName = 'claude' | 'gemini'
export type By = EngineName | 'words'
// The last three before `unknown` are no places: each is for one kind of event, so that it can't merge with an attack nearby.
export type Area = 'north' | 'west_bank' | 'gaza_border' | 'east' | 'center' | 'neighbor' | 'whole_country' | 'other' | 'unknown'
export interface EventRow {
  id: number; title: string; area: Area; openedAt: number; lastRelatedAt: number
  waiting: boolean                                  // only weak reports so far; not an alert until a second channel has it
  closed: boolean                                   // ruled out before anyone was told about it
  firstEmailAt: number | null                       // when the first email was queued
  clearedAt: number | null                          // since when an all-clear has waited for the other engine; once
                                                    // it's sent, the time of the post that cleared the event
  secondKind: 'bigger' | 'cleared' | null
}
export type Kind = 'new' | 'same' | 'bigger' | 'cleared'
export type When = 'now' | 'earlier' | 'unclear'
export type Outcome = 'email' | 'none' | 'below_bar' | 'earlier' | 'too_old' | 'already_sent' | 'capped' | 'too_close' | 'similar' | 'planned'
  | 'waits_for_channel' | 'waits_for_official' | 'waits_for_engine'
export interface AnswerRow {
  by: By; source: string; postId: string; kind: Kind | null    // null = the engine didn't list the post
  area: Area; when: When; sure: number; title: string; official: boolean; eventId: number | null; outcome: Outcome; askedAt: number; answeredAt: number
}
export type EngineErrorReason = 'timeout' | 'login' | 'limit' | 'busy' | 'bad_answer' | 'other'
export interface CallRow {
  engine: EngineName; at: number; ms: number; error: EngineErrorReason | null
  posts: number; tokensIn: number; tokensOut: number; test: boolean
}
export type EmailKind = 'first' | 'bigger' | 'cleared'
export type EmailState = 'new' | 'drafted' | 'sent' | 'failed'
export interface EmailRow {
  id: number; eventId: number; kind: EmailKind; subject: string; html: string; text: string
  state: EmailState; broadcastId: string | null; createdAt: number; sentAt: number | null; attempts: number
}

// An alert as the page shows it. `source` is the id in the sources file, and `at` the time of the post.
export interface Alert { subject: string; source: string; at: number }

// An event people were told about, as the engines see it. `at` is when its first email was queued.
export interface RecentAlert { eventId: number; title: string; area: Area; at: number }

// Someone who asked to join and got a link.
export interface PendingRow { tokenHash: string; email: string | null; createdAt: number; confirmedAt: number | null }

const KEPT = 90 * 24 * HOUR
// Enough for the past hour, also during an event: an engine must still see the first of two attacks when the second comes.
const BACKGROUND_POSTS = 40

// Only add to this list, and only tables or nullable columns: a rollback runs older code on the newer database.
const MIGRATIONS = [`
  CREATE TABLE posts (
    source TEXT NOT NULL, id TEXT NOT NULL, at INTEGER NOT NULL, text TEXT NOT NULL, url TEXT NOT NULL,
    seenAt INTEGER NOT NULL,
    passed INTEGER NOT NULL,           -- the word check
    claude TEXT, gemini TEXT,          -- 'queued', then how it left; null if never queued
    PRIMARY KEY (source, id)
  ) STRICT;
  CREATE INDEX posts_at ON posts (at);
  CREATE INDEX posts_claude ON posts (at) WHERE claude = 'queued';
  CREATE INDEX posts_gemini ON posts (at) WHERE gemini = 'queued';
  CREATE TABLE events (
    id INTEGER PRIMARY KEY AUTOINCREMENT, title TEXT NOT NULL, area TEXT NOT NULL,
    openedAt INTEGER NOT NULL, lastRelatedAt INTEGER NOT NULL, waiting INTEGER NOT NULL, closed INTEGER NOT NULL,
    firstEmailAt INTEGER, clearedAt INTEGER, secondKind TEXT
  ) STRICT;
  CREATE TABLE answers (
    "by" TEXT NOT NULL, source TEXT NOT NULL, postId TEXT NOT NULL, kind TEXT, area TEXT NOT NULL, "when" TEXT NOT NULL,
    sure REAL NOT NULL, title TEXT NOT NULL, official INTEGER NOT NULL, eventId INTEGER, outcome TEXT NOT NULL,
    askedAt INTEGER NOT NULL, answeredAt INTEGER NOT NULL
  ) STRICT;
  CREATE INDEX answers_post ON answers (source, postId);
  CREATE INDEX answers_event ON answers (eventId);
  CREATE TABLE emails (
    id INTEGER PRIMARY KEY AUTOINCREMENT, eventId INTEGER NOT NULL, kind TEXT NOT NULL,
    subject TEXT NOT NULL, html TEXT NOT NULL, text TEXT NOT NULL, state TEXT NOT NULL, broadcastId TEXT,
    createdAt INTEGER NOT NULL, sentAt INTEGER, attempts INTEGER NOT NULL
  ) STRICT;
  CREATE TABLE calls (
    engine TEXT NOT NULL, at INTEGER NOT NULL, ms INTEGER NOT NULL, error TEXT,
    posts INTEGER NOT NULL, tokensIn INTEGER NOT NULL, tokensOut INTEGER NOT NULL, test INTEGER NOT NULL
  ) STRICT;
  CREATE INDEX calls_engine ON calls (engine, at);
  CREATE TABLE stored ("key" TEXT PRIMARY KEY, value TEXT NOT NULL) STRICT;
`, `
  CREATE TABLE pending (
    tokenHash TEXT PRIMARY KEY, email TEXT,   -- null once it was confirmed: from then on only Resend has it
    createdAt INTEGER NOT NULL, confirmedAt INTEGER
  ) STRICT;
`]

// Columns are named like the fields, so a row needs only its booleans turned back.
type Row = Record<string, any>
const toPost = ({ source, id, at, text, url }: Row): Post => ({ source, id, at, text, url })
const toEvent = (row: Row) => ({ ...row, waiting: !!row.waiting, closed: !!row.closed }) as EventRow
const toAnswer = (row: Row) => ({ ...row, official: !!row.official }) as AnswerRow
const toCall = (row: Row) => ({ ...row, test: !!row.test }) as CallRow

const bound = (value: unknown) => (typeof value === 'boolean' ? Number(value) : value) as SQLInputValue

export class Store {
  private db: DatabaseSync

  constructor(path: string) {
    if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true })
    this.db = new DatabaseSync(path)
    // The timeout comes first: another process may hold the file while these run.
    this.db.exec('PRAGMA busy_timeout=5000; PRAGMA journal_mode=WAL')
    this.tx(() => {
      const version = this.get('PRAGMA user_version')!.user_version as number
      for (let i = version; i < MIGRATIONS.length; i++) {
        this.db.exec(MIGRATIONS[i]!)
        this.db.exec(`PRAGMA user_version=${i + 1}`)
      }
    })
  }

  tx<T>(run: () => T): T {
    if (this.db.isTransaction) return run()
    // IMMEDIATE, so that waiting for another writer happens here and not halfway through.
    this.db.exec('BEGIN IMMEDIATE')
    try {
      const result = run()
      this.db.exec('COMMIT')
      return result
    } catch (error) {
      // SQLite has already rolled back after some errors.
      if (this.db.isTransaction) this.db.exec('ROLLBACK')
      throw error
    }
  }

  addPosts(posts: { post: Post; queue: boolean }[], seenAt: number): Post[] {
    return this.tx(() => posts.filter(({ post, queue }) => {
      const state = queue ? 'queued' : null
      return this.run(
        `INSERT INTO posts (source, id, at, text, url, seenAt, passed, claude, gemini)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT (source, id) DO NOTHING`,
        post.source, post.id, post.at, post.text, post.url, seenAt, queue, state, state,
      ).changes > 0
    }).map(({ post }) => post))
  }

  hasSource(source: string): boolean {
    return !!this.get('SELECT 1 FROM posts WHERE source = ? LIMIT 1', source)
  }

  lastPostId(source: string): string | null {
    // Compared as text, longest first, so that no id is too big for a number.
    const row = this.get(
      `SELECT id FROM posts WHERE source = ? AND id <> '' AND id NOT GLOB '*[^0-9]*'
       ORDER BY length(ltrim(id, '0')) DESC, ltrim(id, '0') DESC LIMIT 1`, source)
    return row ? row.id : null
  }

  queued(engine: EngineName): Post[] {
    return this.all(`SELECT * FROM posts WHERE ${engine} = 'queued' ORDER BY at, rowid`).map(toPost)
  }

  leaveQueue(engine: EngineName, posts: Post[], state: 'answered' | 'failed' | 'expired'): void {
    this.tx(() => {
      for (const { source, id } of posts)
        this.run(`UPDATE posts SET ${engine} = ? WHERE source = ? AND id = ? AND ${engine} = 'queued'`, state, source, id)
    })
  }

  // Posts after `since` that were queued and that nobody has answered, neither an engine nor the words. Oldest first.
  unanswered(since: number): { post: Post; queuedFor: EngineName[] }[] {
    return this.all(
      `SELECT * FROM posts p WHERE passed = 1 AND at > ?
       AND NOT EXISTS (SELECT 1 FROM answers a WHERE a.source = p.source AND a.postId = p.id) ORDER BY at, rowid`, since)
      .map(row => ({ post: toPost(row), queuedFor: (['claude', 'gemini'] as const).filter(engine => row[engine] === 'queued') }))
  }

  background(since: number, except: Post[]): Post[] {
    const skipped = new Set(except.map(p => JSON.stringify([p.source, p.id])))
    return this.all('SELECT * FROM posts WHERE passed = 1 AND at >= ? ORDER BY at DESC, rowid DESC', since)
      .filter(row => !skipped.has(JSON.stringify([row.source, row.id])))
      .slice(0, BACKGROUND_POSTS).reverse().map(toPost)
  }

  // The newest related post comes last.
  openEvents(now: number): EventRow[] {
    return this.all(
      `SELECT * FROM events WHERE closed = 0 AND lastRelatedAt > CASE WHEN waiting THEN ? ELSE ? END
       ORDER BY lastRelatedAt, id`, now - 10 * MINUTE, now - 12 * HOUR).map(toEvent)
  }

  // The events people were told about after `since`, oldest first. Not those that were ruled out, or whose email never went out.
  recentAlerts(since: number): RecentAlert[] {
    return this.all(
      `SELECT id AS eventId, title, area, firstEmailAt AS at FROM events e
       WHERE firstEmailAt > ? AND ifnull(secondKind, '') <> 'cleared' AND EXISTS
         (SELECT 1 FROM emails WHERE eventId = e.id AND kind = 'first' AND state <> 'failed')
       ORDER BY firstEmailAt, id`, since)
      .map(row => ({ ...row }) as RecentAlert)
  }

  insertEvent(e: Omit<EventRow, 'id'>): number {
    return this.insert('events', e)
  }

  updateEvent(id: number, change: Partial<Omit<EventRow, 'id'>>): void {
    this.update('events', id, change)
  }

  insertEmail(e: Pick<EmailRow, 'eventId' | 'kind' | 'subject' | 'html' | 'text' | 'createdAt'>): number {
    return this.insert('emails', { ...e, state: 'new', attempts: 0 })
  }

  unsentEmails(): EmailRow[] {
    return this.all(`SELECT * FROM emails WHERE state IN ('new', 'drafted') ORDER BY createdAt, id`)
      .map(row => ({ ...row }) as EmailRow)
  }

  updateEmail(id: number, change: Partial<EmailRow>): void {
    this.update('emails', id, change)
  }

  countEmails(since: number): number {
    return this.get(`SELECT count(*) AS n FROM emails WHERE createdAt >= ? AND state <> 'failed'`, since)!.n
  }

  logAnswer(a: AnswerRow): void {
    this.insert('answers', a)
  }

  answerFor(by: By, post: Post): AnswerRow | null {
    const row = this.get(
      'SELECT * FROM answers WHERE "by" = ? AND source = ? AND postId = ? ORDER BY answeredAt DESC, rowid DESC LIMIT 1',
      by, post.source, post.id)
    return row ? toAnswer(row) : null
  }

  // Whether an engine said after `since` that a post was about an operation under way, or came of one.
  hasPlanned(since: number): boolean {
    return !!this.get(`SELECT 1 FROM answers WHERE outcome = 'planned' AND answeredAt > ? LIMIT 1`, since)
  }

  eventOf(post: Post): number | null {
    const row = this.get(
      `SELECT eventId FROM answers WHERE source = ? AND postId = ? AND eventId IS NOT NULL
       ORDER BY answeredAt DESC, rowid DESC LIMIT 1`, post.source, post.id)
    return row ? row.eventId : null
  }

  // All answers of an event, in the order they came.
  reports(eventId: number): { row: AnswerRow; post: Post }[] {
    return this.answersWithPosts('a.eventId = ? ORDER BY a.rowid', eventId)
  }

  // Oldest post first.
  waitingReports(eventId: number): { row: AnswerRow; post: Post }[] {
    return this.answersWithPosts(`a.eventId = ? AND a.outcome GLOB 'waits_*' ORDER BY p.at, a.rowid`, eventId)
  }

  private answersWithPosts(where: string, eventId: number): { row: AnswerRow; post: Post }[] {
    // The post's columns are renamed where they would hide the answer's.
    return this.all(
      `SELECT a.*, p.id AS pId, p.at AS pAt, p.text AS pText, p.url AS pUrl
       FROM answers a JOIN posts p ON p.source = a.source AND p.id = a.postId WHERE ${where}`, eventId)
      .map(({ pId, pAt, pText, pUrl, ...row }) =>
        ({ row: toAnswer(row), post: { source: row.source, id: pId, at: pAt, text: pText, url: pUrl } }))
  }

  // For the report: the answers given from `from` up to `to`, in the order they came.
  answersBetween(from: number, to: number): { row: AnswerRow; post: Post; seenAt: number }[] {
    // The post's columns are renamed where they would hide the answer's.
    return this.all(
      `SELECT a.*, p.id AS pId, p.at AS pAt, p.text AS pText, p.url AS pUrl, p.seenAt
       FROM answers a JOIN posts p ON p.source = a.source AND p.id = a.postId
       WHERE a.answeredAt >= ? AND a.answeredAt < ? ORDER BY a.rowid`, from, to)
      .map(({ pId, pAt, pText, pUrl, seenAt, ...row }) =>
        ({ row: toAnswer(row), post: { source: row.source, id: pId, at: pAt, text: pText, url: pUrl }, seenAt }))
  }

  emailsSince(since: number): EmailRow[] {
    return this.all('SELECT * FROM emails WHERE createdAt >= ? ORDER BY createdAt, id', since)
      .map(row => ({ ...row }) as EmailRow)
  }

  // The first emails that went out, each with the post that sent it. Newest post first.
  lastAlerts(count: number): Alert[] {
    return this.all(
      `SELECT e.subject, p.source, p.at FROM emails e
       JOIN answers a ON a.rowid = (SELECT min(rowid) FROM answers WHERE eventId = e.eventId AND outcome = 'email')
       JOIN posts p ON p.source = a.source AND p.id = a.postId
       WHERE e.kind = 'first' AND e.state = 'sent' ORDER BY p.at DESC, e.id DESC LIMIT ?`, count)
      .map(({ subject, source, at }) => ({ subject, source, at }))
  }

  close(): void {
    this.db.close()
  }

  logCall(c: CallRow): void {
    this.insert('calls', c)
  }

  callsSince(engine: EngineName, since: number): CallRow[] {
    return this.all('SELECT * FROM calls WHERE engine = ? AND at >= ? ORDER BY at, rowid', engine, since).map(toCall)
  }

  getValue(key: string): string | null {
    const row = this.get('SELECT value FROM stored WHERE "key" = ?', key)
    return row ? row.value : null
  }

  setValue(key: string, value: string | null): void {
    if (value === null) this.run('DELETE FROM stored WHERE "key" = ?', key)
    else this.run('INSERT INTO stored ("key", value) VALUES (?, ?) ON CONFLICT ("key") DO UPDATE SET value = excluded.value', key, value)
  }

  addPending(tokenHash: string, email: string, createdAt: number): void {
    this.insert('pending', { tokenHash, email, createdAt, confirmedAt: null })
  }

  pending(tokenHash: string): PendingRow | null {
    const row = this.get('SELECT * FROM pending WHERE tokenHash = ?', tokenHash)
    return row ? { ...row } as PendingRow : null
  }

  countPending(email: string, since: number): number {
    return this.get('SELECT count(*) AS n FROM pending WHERE lower(email) = lower(?) AND createdAt > ?', email, since)!.n
  }

  // All links sent to this address count as used, so that it isn't kept here for the others.
  confirmPending(email: string, confirmedAt: number): void {
    this.run('UPDATE pending SET email = NULL, confirmedAt = ? WHERE lower(email) = lower(?)', confirmedAt, email)
  }

  deletePending(upTo: number): void {
    this.run('DELETE FROM pending WHERE createdAt <= ?', upTo)
  }

  prune(now: number): void {
    const old = now - KEPT
    this.tx(() => {
      const open = JSON.stringify(this.openEvents(now).map(e => e.id))
      const isOpen = (column: string) => `ifnull(${column} IN (SELECT value FROM json_each(?)), 0)`
      this.run(`DELETE FROM emails WHERE createdAt < ? AND state NOT IN ('new', 'drafted') AND NOT ${isOpen('eventId')}`, old, open)
      this.run(`DELETE FROM answers WHERE answeredAt < ? AND NOT ${isOpen('eventId')}`, old, open)
      // An unsent email keeps its event.
      this.run(
        `DELETE FROM events WHERE lastRelatedAt < ? AND NOT ${isOpen('id')}
         AND id NOT IN (SELECT eventId FROM emails WHERE state IN ('new', 'drafted'))`, old, open)
      this.run(
        `DELETE FROM posts WHERE at < ? AND NOT EXISTS
         (SELECT 1 FROM answers a WHERE a.source = posts.source AND a.postId = posts.id AND ${isOpen('a.eventId')})`, old, open)
      this.run('DELETE FROM calls WHERE at < ?', old)
    })
  }

  private run(sql: string, ...values: unknown[]) {
    return this.db.prepare(sql).run(...values.map(bound))
  }

  private get(sql: string, ...values: unknown[]): Row | undefined {
    return this.db.prepare(sql).get(...values.map(bound))
  }

  private all(sql: string, ...values: unknown[]): Row[] {
    return this.db.prepare(sql).all(...values.map(bound))
  }

  // Table and column names come from this program's own types, never from data.
  private insert(table: string, row: object): number {
    const names = Object.keys(row).map(name => `"${name}"`)
    const { lastInsertRowid } = this.run(
      `INSERT INTO ${table} (${names.join(', ')}) VALUES (${names.map(() => '?').join(', ')})`, ...Object.values(row))
    return Number(lastInsertRowid)
  }

  private update(table: string, id: number, change: object): void {
    const entries = Object.entries(change).filter(([name, value]) => name !== 'id' && value !== undefined)
    if (!entries.length) return
    this.run(`UPDATE ${table} SET ${entries.map(([name]) => `"${name}" = ?`).join(', ')} WHERE id = ?`,
      ...entries.map(([, value]) => value), id)
  }
}
