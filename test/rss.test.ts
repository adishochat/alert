import { expect, test } from 'vitest'
import { parseRss } from '../src/rss.ts'

const feed = (...items: string[]) => `<?xml version="1.0" encoding="UTF-8"?><rss version="2.0"><channel>
<title>Feed</title><link>https://feed.example/</link>${items.map(i => `<item>${i}</item>`).join('\n')}</channel></rss>`
const item = (title: string, link: string, date: string, more = '') =>
  `<title>${title}</title><link>${link}</link><pubDate>${date}</pubDate>${more}`

test('rss reads CDATA and plain values', () => {
  const xml = feed(
    item('<![CDATA[כותרת "ראשונה" &amp; עוד]]>', '<![CDATA[https://a.example/1?x=1&y=2]]>',
      '<![CDATA[Tue, 22 Dec 2026 20:00:29 +0200]]>', '<guid><![CDATA[guid-1]]></guid>'),
    item('Second &apos;headline&apos; &lt;here&gt;', 'https://a.example/2?x=1&amp;y=2', 'Tue, 22 Dec 2026 14:06:49 GMT'),
  )
  expect(parseRss('f', xml)).toEqual([
    { source: 'f', id: 'guid-1', at: Date.parse('2026-12-22T18:00:29Z'), text: 'כותרת "ראשונה" & עוד', url: 'https://a.example/1?x=1&y=2' },
    { source: 'f', id: 'https://a.example/2?x=1&y=2', at: Date.parse('2026-12-22T14:06:49Z'), text: "Second 'headline' <here>", url: 'https://a.example/2?x=1&y=2' },
  ])
})

test('rss drops the " - Reuters" ending and ignores the description', () => {
  const xml = feed(item('Troops at the border - Reuters', 'https://a.example/3', 'Tue, 22 Dec 2026 14:06:49 GMT',
    '<guid isPermaLink="false">g3</guid><description><![CDATA[<a href="x"><link>https://other.example/</link>More</a>]]></description>'))
  expect(parseRss('f', xml)).toEqual([expect.objectContaining({ id: 'g3', text: 'Troops at the border', url: 'https://a.example/3' })])
})

test('rss skips an item with an unreadable date', () => {
  const xml = feed(
    item('a', 'https://a.example/a', 'yesterday'),
    '<title>b</title><link>https://a.example/b</link>',
    item('c', 'https://a.example/c', 'Tue, 22 Dec 2026 14:06:49 GMT'),
  )
  expect(parseRss('f', xml).map(p => p.text)).toEqual(['c'])
})

test('rss skips an item without an https link or without a title', () => {
  const date = 'Tue, 22 Dec 2026 14:06:49 GMT'
  const xml = feed(
    item('a', 'http://a.example/a', date), item('b', 'javascript:alert(1)', date),
    `<title>c</title><pubDate>${date}</pubDate><guid>https://a.example/c</guid>`, item('', 'https://a.example/d', date),
  )
  expect(parseRss('f', xml)).toEqual([])
})

// Quadratic time would take hours at this size, so the bound can be generous.
const huge = (piece: string) => piece.repeat(Math.ceil(5_000_000 / piece.length))

test('a hostile feed at 5 MB is read in linear time', { timeout: 60_000 }, () => {
  const feeds = ['<item>', '<item ', '<title>', '<item></item>'].map(huge)
  for (const piece of ['<title>', '<title ', '<description>', '<description ', '<link>', '<a', '<![CDATA['])
    feeds.push(`<item>${huge(piece)}</item>`)
  feeds.push(`<item><title>${huge('<a')}</title></item>`)
  const began = performance.now()
  for (const xml of feeds) parseRss('f', xml)
  expect(performance.now() - began).toBeLessThan(30_000)
})
