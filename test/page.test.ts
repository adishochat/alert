import { expect, test } from 'vitest'
import { escapeHtml } from '../src/html.ts'
import { COPY, statusText } from '../src/web/copy.ts'
import { renderPage, statusLine, VERSIONS, watchStatus, type PageState, type Version } from '../src/web/page.ts'

const NOW = Date.parse('2026-12-22T12:00:00Z')
const DOWN = 'המערכת לא פעילה כרגע ולא יישלחו התראות עד שתחזור.'
const render = (version: Version, more: Partial<PageState> = {}) =>
  renderPage({ version, healthy: true, lastReadAt: NOW - 12_000, now: NOW, siteKey: 'site-key', nonce: 'NONCE', ...more })
// What a person sees: no tags, styles or scripts.
const seen = (html: string) => html.replace(/<(style|script)\b.*?<\/\1>/gs, '').replace(/<\/?bdi>/g, '').replace(/<[^>]*>/g, '\n')

const own: Record<Version, readonly string[]> = {
  form: [COPY.form.label, COPY.form.button, COPY.form.note],
  ...Object.fromEntries(Object.entries(COPY.cards).map(([name, { heading, lines }]) => [name, [heading, ...lines]])) as Record<keyof typeof COPY.cards, string[]>,
}

test.each(VERSIONS)("%s shows its strings and no other version's", version => {
  const page = seen(render(version, { token: 'x' }))
  for (const text of own[version]) expect(page).toContain(escapeHtml(text))
  for (const other of VERSIONS) for (const text of own[other])
    if (!own[version].some(mine => mine.includes(text)) && text !== COPY.form.button) expect(page).not.toContain(escapeHtml(text))
  for (const text of [COPY.title, COPY.lead, COPY.code, ...COPY.know.flat()]) expect(page).toContain(escapeHtml(text))
})

test.each(VERSIONS)('the sample and the lists show only with the form: %s', version => {
  const page = seen(render(version))
  for (const text of [COPY.sample.heading, COPY.sample.subject, COPY.sample.preview, ...COPY.lists.flatMap(list => [list.heading, ...list.items])])
    expect(page.includes(escapeHtml(text))).toBe(version === 'form')
})

test('the system being down keeps the form and turns the status red', () => {
  const page = render('form', { healthy: false })
  expect(page).toContain('class="status off"')
  expect(seen(page)).toContain(DOWN)
  expect(page).toContain('id="join"')
  expect(render('form')).toContain('class="status"')
})

test.each([
  [0, 'לפני שנייה'], [1000, 'לפני שנייה'], [12_000, 'לפני 12 שניות'], [59_900, 'לפני 59 שניות'], [60_000, 'לפני דקה'], [125_000, 'לפני 2 דקות'],
])('statusLine counts time: %i ms', (ms, ago) => {
  expect(statusLine(true, NOW - ms, NOW)).toBe(`המערכת פעילה. בדיקה אחרונה: ${ago}`)
})

test('without any reading, or when unhealthy, it says so', () => {
  expect(statusLine(true, null, NOW)).toBe(DOWN)
  expect(statusLine(false, NOW, NOW)).toBe(DOWN)
})

test('what was typed comes back escaped after an error', () => {
  const page = render('form', { email: '"><script>alert(1)</script>', error: COPY.errors.address })
  expect(page).not.toContain('<script>alert')
  expect(page).toContain('value="&quot;&gt;&lt;script&gt;alert(1)&lt;/script&gt;"')
  expect(page).toContain('aria-describedby="error"')
  expect(seen(page)).toContain(COPY.errors.address)
})

test('the page is Hebrew, right to left, and the input has a label', () => {
  const page = render('form')
  expect(page).toContain('<html lang="he" dir="rtl">')
  expect(page).toContain('<label for="email">')
  expect(page).toContain('<input id="email" name="email"')
})

test('every style and script has the nonce, and nothing needs an exception', () => {
  for (const version of VERSIONS) {
    const page = render(version, { token: 'x' })
    for (const [tag] of page.matchAll(/<(?:style|script)\b[^>]*>/g)) expect(tag).toContain('nonce="NONCE"')
    expect(page).not.toMatch(/<[^>]+\s(?:style|on\w+)=/)
    expect(page.includes('challenges.cloudflare.com')).toBe(version === 'form')
  }
})

test('the token goes into the form that confirms', () => {
  expect(render('confirm', { token: 'TOKEN' })).toContain('<input type="hidden" name="t" value="TOKEN">')
})

// Runs what the browser gets, not the function here.
function browser() {
  const html = render('form')
  const script = /<script nonce="NONCE">(.*?)<\/script>\n<\/body>/s.exec(html)![1]!
  const source = script.slice(0, script.lastIndexOf('const look ='))
  return new Function(`${source}\nreturn { statusText, watchStatus }`)() as { statusText: typeof statusText; watchStatus: typeof watchStatus }
}

test('the page script counts on, turns the status red after two failed readings, and recovers', async () => {
  const line = { textContent: 'as served', parentElement: { classList: { toggle: (_: string, on: boolean) => { isOff = on } } } }
  let isOff = false, now = 0, reply: () => any = () => ({ healthy: true, lastReadSecondsAgo: 5 })
  const timers: [() => void, number][] = []
  const { watchStatus, statusText } = browser()
  const look = watchStatus(line, statusText, async () => reply(), (run, ms) => timers.push([run, ms]), () => now)
  expect(timers.map(([, ms]) => ms)).toEqual([15_000, 1000])
  const tick = timers[1]![0]
  await look()
  expect(line.textContent).toContain('לפני 5 שניות')
  now = 4000
  tick()
  expect(line.textContent).toContain('לפני 9 שניות')
  reply = () => { throw new Error('offline') }
  await look()
  expect([line.textContent!.includes('פעילה.'), isOff]).toEqual([true, false])
  await look()
  expect([line.textContent, isOff]).toEqual([DOWN, true])
  tick()
  expect(line.textContent).toBe(DOWN)
  reply = () => ({ healthy: true, lastReadSecondsAgo: 1 })
  await look()
  expect([line.textContent!.includes('לפני שנייה'), isOff]).toEqual([true, false])
  reply = () => ({ healthy: false, lastReadSecondsAgo: 1 })
  await look()
  expect([line.textContent, isOff]).toEqual([DOWN, true])
})

test('a page that never reaches the service turns red too', async () => {
  const line = { textContent: 'as served', parentElement: null }
  const { watchStatus, statusText } = browser()
  const look = watchStatus(line, statusText, async () => { throw new Error('offline') }, () => {}, () => 0)
  await look()
  expect(line.textContent).toBe('as served')
  await look()
  expect(line.textContent).toBe(DOWN)
})
