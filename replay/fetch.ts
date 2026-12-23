// The past posts: downloads them from the channels' public pages into a folder, and reads them back.
import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import type { Clock } from '../src/clock.ts'
import { cutText } from '../src/html.ts'
import type { FetchText } from '../src/reader.ts'
import type { Source } from '../src/sources.ts'
import type { Post } from '../src/store.ts'
import { parseTelegram } from '../src/telegram.ts'

const PAGE_EVERY_MS = 1000
// Two pages. Nearer than this, reading on is cheaper than searching.
const NEAR_IDS = 40

export interface Span { from: number; to: number }           // `to` is not part of it

// Every post with an id from `oldest` up to, but not including, `before`. Where a channel begins, both `oldest` and the
// times are 0.
interface Page { before: number; oldest: number; oldestAt: number; newestAt: number; posts: Post[] }

// One JSON value a line. Each starts its own line, so that one cut off by a crash spoils no other.
export function appendRecord(path: string, value: unknown): void {
  mkdirSync(dirname(path), { recursive: true })
  appendFileSync(path, `\n${JSON.stringify(value)}`)
}

export function readRecords(path: string): any[] {
  if (!existsSync(path)) return []
  return readFileSync(path, 'utf8').split('\n').filter(Boolean).flatMap(line => {
    try {
      return [JSON.parse(line)]
    } catch {
      return []
    }
  })
}

export class Archive {
  private dir: string
  private sources: Source[]
  private stored = new Map<string, { pages: Page[]; done: Span[] }>()

  constructor(dir: string, sources: Source[]) {
    this.dir = dir
    this.sources = sources
    for (const { id } of sources) {
      const records = readRecords(this.path(id))
      this.stored.set(id, {
        pages: records.filter(record => record.posts), done: records.flatMap(record => record.done ? [record.done] : []),
      })
    }
  }

  // By time, each once, and cut like the reader cuts them.
  posts(span: Span = { from: -Infinity, to: Infinity }): Post[] {
    return this.sources.flatMap(source => {
      const byId = new Map<string, Post>()
      // The first text stands: saved answers are about that one.
      for (const page of this.pages(source.id))
        for (const post of page.posts) if (!byId.has(post.id)) byId.set(post.id, post)
      return [...byId.values()].filter(post => post.at >= span.from && post.at < span.to)
        .map(post => ({ ...post, text: cutText(post.text, source.cut) })).filter(post => post.text)
        .sort((a, b) => a.at - b.at || Number(a.id) - Number(b.id))
    }).sort((a, b) => a.at - b.at)
  }

  // The sources that weren't downloaded for all of this span.
  missing(span: Span): string[] {
    return this.sources.map(source => source.id)
      .filter(id => !this.stored.get(id)!.done.some(done => done.from <= span.from && done.to >= span.to))
  }

  pages(source: string): Page[] {
    return this.stored.get(source)!.pages
  }

  addPage(source: string, page: Page): void {
    appendRecord(this.path(source), page)
    this.pages(source).push(page)
  }

  addDone(source: string, done: Span): void {
    appendRecord(this.path(source), { done })
    this.stored.get(source)!.done.push(done)
  }

  private path(source: string): string {
    return join(this.dir, 'posts', `${source}.jsonl`)
  }
}

interface Deps {
  archive: Archive; sources: Source[]; spans: Span[]; fetchText: FetchText; clock: Clock
  sleep: (ms: number) => Promise<unknown>
  print: (line: string) => void
}

// Every page is saved as it comes, so the next run goes on where this one stopped. Throws at the first error.
export async function download({ archive, sources, spans, fetchText, clock, sleep, print }: Deps): Promise<void> {
  let nextAt = 0, count = 0

  for (const source of sources) {
    try {
      for (const span of spans) if (archive.missing(span).includes(source.id)) await get(source, span)
    } catch (error) {
      throw new Error(`${source.id}: ${error instanceof Error ? error.message : error}`)
    }
    print(`${source.id}: done, ${count} pages so far`)
  }

  async function get(source: Source, span: Span): Promise<void> {
    const startedAt = clock.now()
    let before = await idAfter(source, span.to)
    for (;;) {
      const page = await pageBefore(source, before)
      before = page.oldest
      if (page.oldestAt < span.from) break
    }
    archive.addDone(source.id, { from: span.from, to: Math.min(span.to, startedAt) })
  }

  // Pages go back from an id, never from a time. This finds an id above every post before `to`, and not far above.
  async function idAfter(source: Source, to: number): Promise<number> {
    let low = 0, high = Infinity
    // Narrows the search with what a page shows. Returns the id when the page has posts from both sides of `to`.
    const narrow = (page: Page): number | undefined => {
      if (page.newestAt < to) low = Math.max(low, page.before)
      else if (page.oldestAt >= to) high = Math.min(high, page.oldest)
      else return page.before
    }
    for (const page of archive.pages(source.id)) {
      const found = narrow(page)
      if (found !== undefined) return found
    }
    if (high === Infinity) {
      const newest = await load(source)
      const found = narrow(newest) ?? (newest.newestAt < to ? newest.before : undefined)
      if (found !== undefined) return found
    }
    while (high - low > NEAR_IDS) {
      const found = narrow(await pageBefore(source, Math.ceil((low + high) / 2)))
      if (found !== undefined) return found
    }
    return high
  }

  async function pageBefore(source: Source, before: number): Promise<Page> {
    return archive.pages(source.id).find(page => page.oldest < before && before <= page.before) ?? load(source, before)
  }

  async function load(source: Source, before?: number): Promise<Page> {
    await sleep(Math.max(0, nextAt - clock.now()))
    nextAt = clock.now() + PAGE_EVERY_MS
    const html = await fetchText(before === undefined ? source.url : `${source.url}?before=${before}`)
    const { ids, oldestAt, posts } = parseTelegram(source.id, html)
    if (++count % 25 === 0) print(`${source.id}: ${count} pages, now at ${new Date(oldestAt ?? 0).toISOString().slice(0, 16)} UTC`)
    let page: Page
    if (ids.length) {
      if (oldestAt === null) throw new Error('No times on the page')
      if (before !== undefined && Math.max(...ids) >= before) throw new Error('Not the page that was asked for')
      page = {
        before: before ?? Math.max(...ids) + 1, oldest: Math.min(...ids), oldestAt,
        newestAt: Math.max(oldestAt, ...posts.map(post => post.at)), posts,
      }
    } else {
      if (before === undefined) throw new Error('No posts on the page')
      // Where the channel begins, or a page that isn't what it should be: then the newest page shows no posts either.
      await load(source)
      page = { before, oldest: 0, oldestAt: 0, newestAt: 0, posts }
    }
    archive.addPage(source.id, page)
    return page
  }
}
