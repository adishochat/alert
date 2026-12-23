// Reads the sources and stores their new posts, queueing the ones worth judging.
import { HOUR, MINUTE, type Clock } from './clock.ts'
import { cutText } from './html.ts'
import { parseRss } from './rss.ts'
import type { Source } from './sources.ts'
import type { Post, Store } from './store.ts'
import { parseTelegram } from './telegram.ts'
import { worthJudging } from './words.ts'

export type FetchText = (url: string) => Promise<string>

export function makeFetchText(timeoutMs = 10_000, maxBytes = 5 * 1024 * 1024): FetchText {
  return async url => {
    // The signal also ends the reading of the body.
    const response = await fetch(url, {
      headers: { 'user-agent': 'Mozilla/5.0 (compatible; alert)' }, signal: AbortSignal.timeout(timeoutMs),
    })
    if (response.status !== 200) {
      await response.body?.cancel()
      throw new Error(`HTTP ${response.status}`)
    }
    const chunks: Uint8Array[] = []
    let size = 0
    for await (const chunk of response.body ?? []) {
      size += chunk.byteLength
      if (size > maxBytes) throw new Error('The answer is too large')
      chunks.push(chunk)
    }
    return new TextDecoder().decode(Buffer.concat(chunks))
  }
}

export const fetchText: FetchText = makeFetchText()

const MAX_PAGES = 15
const LONGEST_WAIT = 120_000
const FRESH_MS = 5 * MINUTE

export interface SourceStatus { id: string; kind: Source['kind']; lastOkAt: number | null; failingSince: number | null }

interface Deps {
  store: Store; sources: Source[]; clock: Clock; fetchText: FetchText; onNew: () => void
  log?: (event: string, fields?: Record<string, unknown>) => void
}

interface State { lastOkAt: number | null; failingSince: number | null; failures: number; failedCatchUps: number }
interface Fetched { posts: Post[]; failed?: { error: unknown } }   // failed: a catch-up that is kept although incomplete

export class Reader {
  // When a new post was last read within 5 minutes of its own time. Null if there was none since the start.
  lastFreshAt: number | null = null
  private deps: Deps
  private states = new Map<string, State>()
  private timers = new Map<string, NodeJS.Timeout>()
  private stops = 0                   // a read that began before the last stop() is dropped
  private onNewFailing = false

  constructor(deps: Deps) {
    this.deps = deps
  }

  async readOnce(source: Source): Promise<void> {
    const stops = this.stops
    const state = this.state(source)
    let queued = false
    let failed: Fetched['failed']
    try {
      const fetched = await this.fetchPosts(source, stops)
      if (stops !== this.stops) return
      failed = fetched.failed
      queued = this.save(source, fetched.posts)
    } catch (error) {
      if (stops !== this.stops) return
      failed = { error }
    }
    if (failed) {
      state.failures++
      if (state.failingSince === null) {
        state.failingSince = this.deps.clock.now()
        this.log('source failing', { source: source.id, error: failed.error })
      }
    } else {
      if (state.failingSince !== null) this.log('source recovered', { source: source.id })
      state.lastOkAt = this.deps.clock.now()
      state.failingSince = null
      state.failures = 0
      state.failedCatchUps = 0
    }
    if (queued) this.tellNew()
  }

  delayFor(source: Source): number {
    const usual = source.intervalSeconds * 1000
    return Math.min(usual * 2 ** this.state(source).failures, Math.max(usual, LONGEST_WAIT))
  }

  start(): void {
    this.stop()
    this.deps.sources.forEach((source, i) => this.schedule(source, i * 1000))
  }

  stop(): void {
    this.stops++
    for (const timer of this.timers.values()) clearTimeout(timer)
    this.timers.clear()
  }

  status(): SourceStatus[] {
    return this.deps.sources.map(source => {
      const { lastOkAt, failingSince } = this.state(source)
      return { id: source.id, kind: source.kind, lastOkAt, failingSince }
    })
  }

  // The next read is set only when this one has ended, so reads of one source never overlap.
  private schedule(source: Source, wait: number): void {
    const stops = this.stops
    this.timers.set(source.id, setTimeout(async () => {
      try {
        await this.readOnce(source)
      } finally {
        if (stops === this.stops) this.schedule(source, this.delayFor(source))
      }
    }, wait))
  }

  // All of a catch-up is fetched before any of it is stored: a first failure halfway leaves the last seen id where it
  // was. If it fails again, what did load is kept, so that older pages can't hold back the new posts for good.
  private async fetchPosts(source: Source, stops: number): Promise<Fetched> {
    if (source.kind === 'rss') {
      const posts = parseRss(source.id, await this.deps.fetchText(source.url))
      if (!posts.length) throw new Error('No items in the feed')
      return { posts }
    }
    const { store, clock } = this.deps
    const last = store.hasSource(source.id) ? store.lastPostId(source.id) : null
    const posts: Post[] = []
    let url = source.url
    let before = Infinity
    for (let pages = 1; ; pages++) {
      let page
      try {
        page = parseTelegram(source.id, await this.deps.fetchText(url))
        if (!page.ids.length) throw new Error('No posts on the page')
      } catch (error) {
        if (pages === 1 || stops !== this.stops || ++this.state(source).failedCatchUps < 2) throw error
        return { posts, failed: { error } }
      }
      posts.unshift(...page.posts)               // older pages go first
      const oldest = Math.min(...page.ids)
      const done = last === null || pages === MAX_PAGES || oldest <= Number(last) || oldest >= before
        || (page.oldestAt !== null && clock.now() - page.oldestAt > HOUR)
      if (done || stops !== this.stops) break
      before = oldest
      url = `${source.url}?before=${oldest}`
    }
    // Messages without any text, on every page, mean the markup changed.
    if (!posts.length) throw new Error('No text in any post')
    return { posts }
  }

  // True when something new was queued.
  private save(source: Source, posts: Post[]): boolean {
    const now = this.deps.clock.now()
    const rows = posts.flatMap(post => {
      const text = cutText(post.text, source.cut)
      if (!text) return []
      const at = Math.min(post.at, now)
      return [{ post: { ...post, text, at }, queue: now - at <= HOUR && worthJudging(text), isFresh: Math.abs(now - post.at) <= FRESH_MS }]
    }).sort((a, b) => a.post.at - b.post.at)
    const added = new Set(this.deps.store.addPosts(rows, now))
    // Only when it's new: with a clock that is behind, the time of an old one would come round.
    if (rows.some(row => row.isFresh && added.has(row.post))) this.lastFreshAt = now
    return rows.some(row => row.queue && added.has(row.post))
  }

  // onNew may be async, and a rejection nobody handles ends the process.
  private tellNew(): void {
    const worked = () => {
      if (this.onNewFailing) this.log('onNew recovered')
      this.onNewFailing = false
    }
    const failed = (error: unknown) => {
      if (!this.onNewFailing) this.log('onNew failing', { error })
      this.onNewFailing = true
    }
    try {
      const result: unknown = this.deps.onNew()
      if (result instanceof Promise) result.then(worked, failed)
      else worked()
    } catch (error) {
      failed(error)
    }
  }

  private log(event: string, fields?: Record<string, unknown>): void {
    try {
      this.deps.log?.(event, fields)
    } catch {
      // Reading goes on without the line.
    }
  }

  private state(source: Source): State {
    let state = this.states.get(source.id)
    if (!state) this.states.set(source.id, state = { lastOkAt: null, failingSince: null, failures: 0, failedCatchUps: 0 })
    return state
  }
}
