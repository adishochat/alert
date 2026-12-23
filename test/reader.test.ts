import { createServer, type RequestListener, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { HOUR, MINUTE, systemClock } from '../src/clock.ts'
import { fetchText, makeFetchText, Reader } from '../src/reader.ts'
import type { Source } from '../src/sources.ts'
import { Store } from '../src/store.ts'

const NOW = Date.parse('2026-12-22T12:00:00Z')

const channel = (id = 'a', change: Partial<Source> = {}): Source =>
  ({ id, name: id, kind: 'telegram', url: `https://t.me/s/${id}`, intervalSeconds: 15, ...change })
const feed: Source = { id: 'f', name: 'f', kind: 'rss', url: 'https://feed.example/rss', intervalSeconds: 30 }

interface Message { id: number; age?: number; text?: string }   // age in minutes; an empty text is a media post
const message = ({ id, age = 1, text = `ירי ${id}` }: Message) =>
  `<div data-post="x/${id}">${text && `<div class="tgme_widget_message_text js-message_text">${text}</div>`}` +
  `<time datetime="${new Date(NOW - age * MINUTE).toISOString()}" class="time">00:00</time></div>`
const page = (...messages: Message[]) => `<html>${messages.map(message).join('')}</html>`
const range = (from: number, to: number, change: Omit<Message, 'id'> = {}) =>
  Array.from({ length: to - from + 1 }, (_, i) => ({ id: from + i, ...change }))
const rss = (...items: { id: string; age?: number; title?: string }[]) => `<rss><channel>${items.map(({ id, age = 1, title = 'Troops at the border' }) =>
  `<item><title>${title}</title><link>https://feed.example/${id}</link><guid>${id}</guid>` +
  `<pubDate>${new Date(NOW - age * MINUTE).toUTCString()}</pubDate></item>`).join('')}</channel></rss>`

let store: Store
let answers: Map<string, string | Error>
let urls: string[]
let logged: [string, Record<string, unknown> | undefined][]
let onNew: ReturnType<typeof vi.fn<() => void>>

beforeEach(() => {
  vi.useFakeTimers({ now: NOW })
  store = new Store(':memory:')
  answers = new Map()
  urls = []
  logged = []
  onNew = vi.fn<() => void>()
})
afterEach(() => { vi.useRealTimers() })

const answer = async (url: string) => {
  urls.push(url)
  const body = answers.get(url) ?? new Error(`no page for ${url}`)
  if (body instanceof Error) throw body
  return body
}
const reader = (sources: Source[] = [channel()], fetch = answer) =>
  new Reader({ store, sources, clock: systemClock, fetchText: fetch, onNew, log: (event, fields) => { logged.push([event, fields]) } })

const seed = (id: string, source = 'a') =>
  store.addPosts([{ post: { source, id, at: NOW - 2 * HOUR, text: 'old', url: 'https://t.me/x/1' }, queue: false }], 0)
const queued = () => store.queued('claude').map(p => p.id)
const stored = (source = 'a') => store.background(0, []).filter(p => p.source === source)
const count = (source = 'a') => (store as any).db.prepare('SELECT count(*) AS n FROM posts WHERE source = ?').get(source).n as number
const textOf = (id: string) => (store as any).db.prepare('SELECT text FROM posts WHERE id = ?').get(id)?.text
const atOf = (id: string) => (store as any).db.prepare('SELECT at FROM posts WHERE id = ?').get(id)?.at

const A = 'https://t.me/s/a'

test('first read: posts over an hour old are stored but not queued', async () => {
  answers.set(A, page({ id: 1, age: 61 }, { id: 2, age: 59 }))
  await reader().readOnce(channel())
  expect(count()).toBe(2)
  expect(queued()).toEqual(['2'])
})

test('first read asks for one page only', async () => {
  answers.set(A, page(...range(141, 160)))
  await reader().readOnce(channel())
  expect(urls).toEqual([A])
  expect(count()).toBe(20)
})

test('pages back until it reaches the last seen id', async () => {
  seed('100')
  answers.set(A, page(...range(141, 160)))
  answers.set(`${A}?before=141`, page(...range(121, 140)))
  answers.set(`${A}?before=121`, page(...range(101, 120)))
  answers.set(`${A}?before=101`, page(...range(81, 100)))
  await reader().readOnce(channel())
  expect(urls).toHaveLength(4)
  expect(count()).toBe(1 + 79)   // 81 to 99 are on the last page, and 100 was there before
  expect(queued().slice(0, 2)).toEqual(['81', '82'])
})

test('stops paging at a page that reaches posts over an hour old, or after 15 pages', async () => {
  seed('1')
  answers.set(A, page(...range(981, 1000)))
  answers.set(`${A}?before=981`, page({ id: 961, age: 61 }, ...range(962, 980)))
  await reader().readOnce(channel())
  expect(urls).toHaveLength(2)
  expect(queued()).not.toContain('961')
  expect(count()).toBe(1 + 40)

  seed('1', 'b')
  const B = 'https://t.me/s/b'
  for (let i = 0; i < 20; i++) answers.set(i ? `${B}?before=${1001 - 20 * i}` : B, page(...range(981 - 20 * i, 1000 - 20 * i)))
  urls = []
  await reader([channel('b')]).readOnce(channel('b'))
  expect(urls).toHaveLength(15)
  expect(count('b')).toBe(1 + 300)
})

test('a deleted last-seen post does not cause endless paging', async () => {
  seed('100')
  answers.set(A, page({ id: 99 }, { id: 101 }))
  await reader().readOnce(channel())
  expect(urls).toEqual([A])
  expect(queued()).toEqual(['99', '101'])
})

test('a page that adds nothing older ends the catch-up', async () => {
  seed('100')
  answers.set(A, page(...range(141, 160)))
  answers.set(`${A}?before=141`, page(...range(141, 160)))
  await reader().readOnce(channel())
  expect(urls).toHaveLength(2)
  expect(count()).toBe(21)
})

test('a media post counts when deciding how far to page back', async () => {
  seed('100')
  answers.set(A, page({ id: 100, text: '' }, { id: 101 }))
  await reader().readOnce(channel())
  expect(urls).toEqual([A])
})

test('a newest page of media only still pages back to the text behind it', async () => {
  seed('100')
  answers.set(A, page(...range(121, 140, { text: '' })))
  answers.set(`${A}?before=121`, page(...range(100, 120)))
  const r = reader()
  await r.readOnce(channel())
  expect(queued()).toContain('101')
  expect(r.status()[0]!.failingSince).toBeNull()
})

test('a Telegram page with no posts counts as a failure', async () => {
  const r = reader()
  answers.set(A, '<html>Contact @a right away.</html>')
  await r.readOnce(channel())
  expect(r.status()).toEqual([{ id: 'a', kind: 'telegram', lastOkAt: null, failingSince: NOW }])

  // Posts are there, but no text can be read from them.
  answers.set(A, page(...range(1, 3, { text: '' })))
  await r.readOnce(channel())
  expect(r.delayFor(channel())).toBe(60_000)
})

test('an empty page halfway through a catch-up is a failure', async () => {
  seed('100')
  answers.set(A, page(...range(141, 160)))
  answers.set(`${A}?before=141`, '<html></html>')
  const r = reader()
  await r.readOnce(channel())
  expect(count()).toBe(1)
  expect(r.status()[0]!.failingSince).toBe(NOW)
})

test('a feed with no items counts as a failure', async () => {
  answers.set(feed.url, '<rss><channel></channel></rss>')
  const r = reader([feed])
  await r.readOnce(feed)
  expect(r.status()[0]!.failingSince).toBe(NOW)
})

test('a feed is read in one request and follows the same rules', async () => {
  answers.set(feed.url, rss({ id: 'new' }, { id: 'old', age: 61 }, { id: 'calm', title: 'Rates are unchanged' }))
  const r = reader([feed])
  await r.readOnce(feed)
  await r.readOnce(feed)
  expect(urls).toEqual([feed.url, feed.url])
  expect(count('f')).toBe(3)
  expect(queued()).toEqual(['new'])
  expect(onNew).toHaveBeenCalledTimes(1)
})

test('failures wait longer each time, up to 2 minutes, then recover', async () => {
  const r = reader()
  const delays = []
  expect(r.delayFor(channel())).toBe(15_000)
  for (let i = 0; i < 4; i++) {
    await r.readOnce(channel())
    delays.push(r.delayFor(channel()))
    vi.advanceTimersByTime(1000)
  }
  expect(delays).toEqual([30_000, 60_000, 120_000, 120_000])
  expect(r.status()[0]).toMatchObject({ lastOkAt: null, failingSince: NOW })
  expect(logged.map(([event]) => event)).toEqual(['source failing'])

  answers.set(A, page({ id: 1 }))
  await r.readOnce(channel())
  expect(r.delayFor(channel())).toBe(15_000)
  expect(r.status()[0]).toMatchObject({ lastOkAt: NOW + 4000, failingSince: null })
  await r.readOnce(channel())
  expect(logged.map(([event]) => event)).toEqual(['source failing', 'source recovered'])
})

test('a slow source is never read more often because it fails', async () => {
  const slow = channel('a', { intervalSeconds: 300 })
  const r = reader([slow])
  await r.readOnce(slow)
  expect(r.delayFor(slow)).toBe(300_000)
})

test('a failure halfway through a catch-up stores nothing, so the next read starts over', async () => {
  seed('100')
  answers.set(A, page(...range(121, 140)))
  const r = reader()
  await r.readOnce(channel())
  expect(count()).toBe(1)
  expect(onNew).not.toHaveBeenCalled()

  answers.set(`${A}?before=121`, page(...range(100, 120)))
  await r.readOnce(channel())
  expect(count()).toBe(1 + 40)
})

test('from the second failed catch-up in a row, what was fetched is stored and queued', async () => {
  seed('100')
  answers.set(A, page(...range(141, 160)))
  answers.set(`${A}?before=141`, page(...range(121, 140)))
  const r = reader()
  await r.readOnce(channel())
  expect(count()).toBe(1)
  expect(onNew).not.toHaveBeenCalled()

  vi.advanceTimersByTime(1000)
  await r.readOnce(channel())
  expect(count()).toBe(1 + 40)
  expect(queued()).toHaveLength(40)
  expect(queued()[0]).toBe('121')
  expect(onNew).toHaveBeenCalledTimes(1)
  expect(r.status()[0]).toMatchObject({ lastOkAt: null, failingSince: NOW })
  expect(r.delayFor(channel())).toBe(60_000)

  // The next read starts from the new last seen id, which the newest page reaches.
  await r.readOnce(channel())
  expect(r.status()[0]).toMatchObject({ lastOkAt: NOW + 1000, failingSince: null })
  expect(logged.map(([event]) => event)).toEqual(['source failing', 'source recovered'])
})

test('a successful read starts the count of failed catch-ups again', async () => {
  seed('100')
  answers.set(A, page(...range(121, 140)))
  const r = reader()
  await r.readOnce(channel())
  answers.set(`${A}?before=121`, page(...range(100, 120)))
  await r.readOnce(channel())
  answers.set(A, page(...range(181, 200)))
  await r.readOnce(channel())            // ?before=181 is missing
  expect(count()).toBe(1 + 40)
})

test('a failed newest page does not count as a failed catch-up', async () => {
  seed('100')
  const r = reader()
  await r.readOnce(channel())
  answers.set(A, page(...range(121, 140)))
  await r.readOnce(channel())
  expect(count()).toBe(1)
})

test('an async onNew that rejects is logged and does not escape', async () => {
  let id = 0
  const r = reader([channel()], async () => page({ id: ++id }))
  onNew.mockImplementation(async () => { throw new Error('boom') })
  await r.readOnce(channel())
  await r.readOnce(channel())
  await vi.advanceTimersByTimeAsync(0)
  expect(logged.map(([event]) => event)).toEqual(['onNew failing'])
  onNew.mockImplementation(async () => {})
  await r.readOnce(channel())
  await vi.advanceTimersByTimeAsync(0)
  expect(logged.map(([event]) => event)).toEqual(['onNew failing', 'onNew recovered'])
})

test('one source failing leaves the others running', async () => {
  answers.set('https://t.me/s/b', page({ id: 1 }))
  const r = reader([channel('a'), channel('b')])
  r.start()
  await vi.advanceTimersByTimeAsync(2 * MINUTE)
  expect(urls.filter(u => u === 'https://t.me/s/b').length).toBeGreaterThan(5)
  expect(r.status().map(s => s.failingSince === null)).toEqual([false, true])
  r.stop()
})

test('the sources start one second apart, and each waits its delay after a read ends', async () => {
  answers.set(A, page({ id: 1 }))
  answers.set('https://t.me/s/b', page({ id: 1 }))
  const r = reader([channel('a'), channel('b')])
  r.start()
  await vi.advanceTimersByTimeAsync(0)
  expect(urls).toEqual([A])
  await vi.advanceTimersByTimeAsync(1000)
  expect(urls).toEqual([A, 'https://t.me/s/b'])
  await vi.advanceTimersByTimeAsync(14_000)
  expect(urls).toEqual([A, 'https://t.me/s/b', A])
  r.stop()
  await vi.advanceTimersByTimeAsync(HOUR)
  expect(urls).toHaveLength(3)
})

test('reads of one source never overlap', async () => {
  let calls = 0
  const r = reader([channel()], () => { calls++; return new Promise<string>(() => {}) })
  r.start()
  await vi.advanceTimersByTimeAsync(HOUR)
  expect(calls).toBe(1)
  r.stop()
})

test('a read under way when stop is called stores nothing, and asks for nothing more', async () => {
  seed('100')
  let finish: (html: string) => void = () => {}
  let calls = 0
  const r = reader([channel()], () => { calls++; return new Promise<string>(resolve => { finish = resolve }) })
  r.start()
  await vi.advanceTimersByTimeAsync(0)
  r.stop()
  finish(page(...range(121, 140)))
  await vi.advanceTimersByTimeAsync(HOUR)
  expect(calls).toBe(1)
  expect(count()).toBe(1)
  expect(onNew).not.toHaveBeenCalled()
  expect(r.status()[0]).toMatchObject({ lastOkAt: null, failingSince: null })
})

test('an error in the store does not stop the source', async () => {
  answers.set(A, page({ id: 1 }))
  const broken = vi.spyOn(store, 'addPosts').mockImplementation(() => { throw new Error('disk full') })
  const r = reader()
  r.start()
  await vi.advanceTimersByTimeAsync(0)
  expect(r.status()[0]!.failingSince).toBe(NOW)
  broken.mockRestore()
  await vi.advanceTimersByTimeAsync(30_000)
  expect(queued()).toEqual(['1'])
  expect(r.status()[0]!.failingSince).toBeNull()
  r.stop()
})

test('an error in onNew does not stop the source, and is logged once until it works again', async () => {
  let id = 0
  const r = reader([channel()], async () => page({ id: ++id }))
  onNew.mockImplementation(() => { throw new Error('boom') })
  r.start()
  await vi.advanceTimersByTimeAsync(30_000)
  expect(onNew).toHaveBeenCalledTimes(3)
  expect(r.status()[0]!.failingSince).toBeNull()
  onNew.mockImplementation(() => {})
  await vi.advanceTimersByTimeAsync(15_000)
  expect(logged.map(([event]) => event)).toEqual(['onNew failing', 'onNew recovered'])
  r.stop()
})

test('a log that throws does not stop the source', async () => {
  const r = new Reader({ store, sources: [channel()], clock: systemClock, fetchText: answer, onNew, log: () => { throw new Error('closed pipe') } })
  await expect(r.readOnce(channel())).resolves.toBeUndefined()
  expect(r.status()[0]!.failingSince).toBe(NOW)
})

test('a post dated in the future gets the time it was read', async () => {
  answers.set(A, page({ id: 1, age: -10 }))
  await reader().readOnce(channel())
  expect(atOf('1')).toBe(NOW)
})

test('the text is cut before it is stored, and a post with nothing left is skipped', async () => {
  const source = channel('a', { cut: ['⭕'] })
  answers.set(A, page({ id: 1, text: 'שלום ⭕ ירי' }, { id: 2, text: '⭕ ירי' }))
  await reader([source]).readOnce(source)
  expect(textOf('1')).toBe('שלום')
  expect(count()).toBe(1)
  expect(queued()).toEqual([])   // the security word was in the part that was cut
})

test('a post without a security word is stored but not queued', async () => {
  answers.set(A, page({ id: 1, text: 'מזג אוויר' }, { id: 2 }))
  await reader().readOnce(channel())
  expect(count()).toBe(2)
  expect(queued()).toEqual(['2'])
  expect(stored().map(p => p.id)).toEqual(['2'])
})

test('onNew is called once per read that queued something, and not otherwise', async () => {
  const r = reader()
  answers.set(A, page({ id: 1 }, { id: 2 }))
  await r.readOnce(channel())
  expect(onNew).toHaveBeenCalledTimes(1)
  await r.readOnce(channel())
  answers.set(A, page({ id: 2 }, { id: 3, text: 'מזג אוויר' }))
  await r.readOnce(channel())
  expect(onNew).toHaveBeenCalledTimes(1)
})

describe('fetchText', () => {
  let server: Server | undefined
  beforeEach(() => { vi.useRealTimers() })
  afterEach(() => { server?.closeAllConnections(); server?.close() })

  const serve = async (handle: RequestListener) => {
    server = createServer(handle)
    await new Promise<void>(resolve => server!.listen(0, '127.0.0.1', resolve))
    return `http://127.0.0.1:${(server.address() as AddressInfo).port}/`
  }

  test('reads a 200 answer as text and names itself', async () => {
    const url = await serve((request, response) => response.end(`שלום ${request.headers['user-agent']}`))
    expect(await fetchText(url)).toBe('שלום Mozilla/5.0 (compatible; alert)')
  })

  test('throws on a non-200 answer', async () => {
    const url = await serve((_, response) => { response.statusCode = 429; response.end('slow down') })
    await expect(fetchText(url)).rejects.toThrow('HTTP 429')
  })

  test('stops reading once the answer is over the size limit', async () => {
    // Never ends, so only a limit checked while reading can finish this.
    const url = await serve((_, response) => { response.write('x'.repeat(2000)) })
    await expect(makeFetchText(5000, 1000)(url)).rejects.toThrow('too large')
  })

  test('the time limit covers a silent server', async () => {
    const url = await serve(() => {})
    await expect(makeFetchText(100)(url)).rejects.toThrow(/timeout/i)
  })

  test('the time limit covers the body too', async () => {
    const url = await serve((_, response) => { response.write('start') })
    await expect(makeFetchText(100)(url)).rejects.toThrow(/timeout/i)
  })
})

describe('the last fresh post', () => {
  const at = (id: number, minutes: number) => page({ id, age: minutes })

  test.each([[5, true], [-5, true], [5.1, false], [-5.1, false], [35, false], [-35, false]])(
    'one that is %s minutes old: %s', async (age, isFresh) => {
      answers.set(A, at(1, age))
      const r = reader()
      expect(r.lastFreshAt).toBeNull()
      await r.readOnce(channel())
      expect(r.lastFreshAt).toBe(isFresh ? NOW : null)
    })

  test('counts when it is read for the first time, not when its time comes', async () => {
    answers.set(A, at(1, -35))                               // the server's clock is behind
    const r = reader()
    await r.readOnce(channel())
    vi.setSystemTime(NOW + 35 * MINUTE)
    await r.readOnce(channel())
    expect(r.lastFreshAt).toBeNull()
  })

  test('is in the past while a page stands still', async () => {
    answers.set(A, at(1, 0))
    const r = reader()
    await r.readOnce(channel())
    vi.setSystemTime(NOW + MINUTE)
    await r.readOnce(channel())
    expect(r.lastFreshAt).toBe(NOW)
    answers.set(A, page({ id: 1, age: 0 }, { id: 2, age: -1 }))
    await r.readOnce(channel())
    expect(r.lastFreshAt).toBe(NOW + MINUTE)
  })

  test('a post that can not be saved is none', async () => {
    answers.set(A, at(1, 0))
    vi.spyOn(store, 'addPosts').mockImplementation(() => { throw new Error('disk full') })
    const r = reader()
    await r.readOnce(channel())
    expect(r.lastFreshAt).toBeNull()
  })

  test('a feed has them too', async () => {
    answers.set(feed.url, rss({ id: '1', age: 2 }))
    const r = reader([feed])
    await r.readOnce(feed)
    expect(r.lastFreshAt).toBe(NOW)
  })
})
