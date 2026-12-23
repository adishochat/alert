import { expect, test } from 'vitest'
import { escapeHtml } from '../src/html.ts'
import { COPY, statusText } from '../src/web/copy.ts'
import { renderPage, statusLine, VERSIONS, watchStatus, type PageState, type Version } from '../src/web/page.ts'

const NOW = Date.parse('2026-12-22T12:00:00Z')
const DOWN = 'המערכת לא פעילה כרגע ולא יישלחו התראות עד שתחזור.'
const render = (version: Version, more: Partial<PageState> = {}) =>
  renderPage({ version, healthy: true, lastReadAt: NOW - 12_000, now: NOW, siteKey: 'site-key', nonce: 'NONCE', contact: 'access@example.com', ...more })
// What a person sees: no tags, styles or scripts.
const seen = (html: string) => html.replace(/<(style|script)\b.*?<\/\1>/gs, '').replace(/<\/?bdi>/g, '').replace(/<[^>]*>/g, '\n')

const own: Record<Version, readonly string[]> = {
  form: [COPY.form.label, COPY.form.button, COPY.form.note],
  accessibility: [COPY.accessibility.heading, COPY.accessibility.intro, COPY.accessibility.updated,
    ...COPY.accessibility.sections.flatMap(({ heading, items }) => [heading, ...items])],
  ...Object.fromEntries(Object.entries(COPY.cards).map(([name, { heading, lines }]) => [name, [heading, ...lines]])) as Record<keyof typeof COPY.cards, string[]>,
}

test.each(VERSIONS)("%s shows its strings and no other version's", version => {
  const page = seen(render(version, { token: 'x' }))
  for (const text of own[version]) expect(page).toContain(escapeHtml(text))
  for (const other of VERSIONS) for (const text of own[other])
    if (!own[version].some(mine => mine.includes(text)) && text !== COPY.form.button && text !== COPY.accessibility.heading) expect(page).not.toContain(escapeHtml(text))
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
  const page = render('form', { email: '"><script>alert(1)</script>', error: 'address' })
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

test('every version has a title of its own, and an error shows in it', () => {
  const title = (html: string) => /<title>(.*?)<\/title>/.exec(html)![1]
  expect(title(render('form'))).toBe('הרשמה · התראה')
  expect(title(render('form', { error: 'address' }))).toBe('שגיאה בהרשמה · התראה')
  expect(title(render('badLink'))).toBe('הקישור לא תקף · התראה')
  expect(title(render('accessibility'))).toBe('הצהרת נגישות · התראה')
})

test('an error is tied to what caused it: the address, or the check of the person', () => {
  const tag = (html: string, name: string) => new RegExp(`<${name} [^>]*>`).exec(html)?.[0] ?? ''
  const form = (html: string) => html.slice(html.indexOf('<form'), html.indexOf('</form>'))
  const address = form(render('form', { error: 'address' })), person = form(render('form', { error: 'person' }))
  expect(tag(address, 'input')).toContain('aria-invalid="true" aria-describedby="error"')
  expect(tag(address, 'button')).toBe('')
  expect(tag(person, 'input')).not.toMatch(/aria-/)
  expect(tag(person, 'button')).toContain('aria-describedby="error"')
  expect(seen(person)).toContain(COPY.errors.person)
})

test('the error about an address shows what one looks like', () => {
  expect(COPY.errors.address).toContain(COPY.form.placeholder)
})

test('the example address has a colour of its own, as the browser\'s is too faint in the dark', () => {
  expect(render('form')).toMatch(/input::placeholder\{color:var\(--soft\);opacity:1\}/)
})

test.each(VERSIONS)('the statement about accessibility is linked from every page: %s', version => {
  expect(render(version)).toContain('<a href="/accessibility">הצהרת נגישות</a>')
})

test('the statement has both ways to report a problem, or only GitHub without an address', () => {
  const both = render('accessibility')
  expect(both).toContain('<a href="mailto:access@example.com" dir="ltr">access@example.com</a>')
  expect(both).toContain('href="https://github.com/adishochat/alert/issues"')
  const one = render('accessibility', { contact: '' })
  expect(one).not.toContain('mailto:')
  expect(one).toContain('href="https://github.com/adishochat/alert/issues"')
})

test('the button that stops the counting is hidden until the script can serve it', () => {
  for (const version of VERSIONS) expect(render(version)).toContain(`<button type="button" class="plain" id="count" hidden>${COPY.count.stop}</button>`)
})

// Runs what the browser gets, not the function here.
function script() {
  return /<script nonce="NONCE">(.*?)<\/script>\n<\/body>/s.exec(render('form'))![1]!
}
function browser() {
  const source = script().slice(0, script().lastIndexOf('let counting ='))
  return new Function(`${source}\nreturn { statusText, watchStatus }`)() as { statusText: typeof statusText; watchStatus: typeof watchStatus }
}

test('the page script counts on, turns the status red after two failed readings, and recovers', async () => {
  const line = { textContent: 'as served', parentElement: { classList: { toggle: (_: string, on: boolean) => { isOff = on } } } }
  let isOff = false, now = 0, reply: () => any = () => ({ healthy: true, lastReadSecondsAgo: 5 })
  const timers: [() => void, number][] = []
  const { watchStatus, statusText } = browser()
  const { look } = watchStatus(line, statusText, async () => reply(), (run, ms) => timers.push([run, ms]), () => now)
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
  const { look } = watchStatus(line, statusText, async () => { throw new Error('offline') }, () => {}, () => 0)
  await look()
  expect(line.textContent).toBe('as served')
  await look()
  expect(line.textContent).toBe(DOWN)
})

test('the counting can be stopped, while a change of state still shows', async () => {
  const line = { textContent: 'as served', parentElement: null }
  let now = 0, counting = true, healthy = true
  const { watchStatus, statusText } = browser()
  const { look, show } = watchStatus(line, statusText, async () => ({ healthy, lastReadSecondsAgo: 5 }), () => {}, () => now, () => counting)
  await look()
  expect(line.textContent).toContain('לפני 5 שניות')
  counting = false
  show()
  expect(line.textContent).toBe('המערכת פעילה.')
  now = 9000
  show()
  expect(line.textContent).toBe('המערכת פעילה.')
  healthy = false
  await look()
  expect(line.textContent).toBe(DOWN)
  healthy = counting = true
  await look()
  expect(line.textContent).toContain('לפני 5 שניות')
})

// The whole script, on a page of a few made-up parts.
function pressed(token = '') {
  const on: Record<string, (event: any) => void> = {}, timers: (() => void)[] = []
  const answer = { value: token }, wait = { textContent: '' }, count = { hidden: true, textContent: '' as string, addEventListener: (_: string, run: any) => { on.count = run } }
  const button = { disabled: false }
  let sent = 0
  const form = {
    addEventListener: (_: string, run: any) => { on.submit = run }, submit: () => { sent++ },
    querySelector: (what: string) => what === 'button' ? button : answer,
  }
  const status = { textContent: 'as served', parentElement: null }
  const parts: Record<string, unknown> = { join: form, wait, count, status }
  const document = { hidden: false, getElementById: (id: string) => parts[id], addEventListener: () => {}, querySelectorAll: () => [button] }
  const run = new Function('document', 'fetch', 'setInterval', 'clearInterval', 'addEventListener', 'AbortSignal', `${script()}
return { checkNeedsPerson, checkIsDone }`)
  const callbacks = run(document, async () => { throw new Error('offline') }, (tick: () => void) => timers.push(tick), () => { timers.pop() },
    (_: string, run: any) => { on.back = run }, { timeout: () => undefined }) as { checkNeedsPerson(): void; checkIsDone(): void }
  let stopped = 0
  on.submit!({ preventDefault: () => { stopped++ } })
  const ticks = (n: number) => { for (let i = 0; i < n; i++) if (timers.length > 2) timers.at(-1)!() }
  return { on, answer, wait, count, button, callbacks, ticks, sent: () => sent, stopped: () => stopped }
}

test('pressing before the check of the person is done says that it waits, then sends', () => {
  const page = pressed()
  expect([page.stopped(), page.button.disabled, page.wait.textContent]).toEqual([1, true, COPY.form.wait])
  page.ticks(10)
  expect(page.sent()).toBe(0)
  page.answer.value = 'token'
  page.ticks(1)
  expect(page.sent()).toBe(1)
})

test('without an answer from the check the form goes after 10 seconds', () => {
  const page = pressed()
  page.ticks(49)
  expect(page.sent()).toBe(0)
  page.ticks(1)
  expect(page.sent()).toBe(1)
})

test('a check that asks the person for something has no time limit', () => {
  const page = pressed()
  page.callbacks.checkNeedsPerson()
  expect(page.wait.textContent).toBe(COPY.form.act)
  page.ticks(500)
  expect(page.sent()).toBe(0)
  page.callbacks.checkIsDone()
  page.ticks(50)
  expect(page.sent()).toBe(1)
})

test('with the check done the form goes at once, and coming back clears the message', () => {
  const page = pressed('token')
  expect([page.stopped(), page.wait.textContent]).toEqual([0, ''])
  const waiting = pressed()
  waiting.on.back!({ persisted: true })
  expect([waiting.button.disabled, waiting.wait.textContent]).toEqual([false, ''])
})

test('the script shows the button for the counting, which turns into its opposite', () => {
  const { count, on } = pressed()
  expect(count.hidden).toBe(false)
  on.count!({})
  expect(count.textContent).toBe(COPY.count.go)
  on.count!({})
  expect(count.textContent).toBe(COPY.count.stop)
})

test('Cloudflare is given the names of the two functions it calls', () => {
  expect(render('form')).toContain('data-before-interactive-callback="checkNeedsPerson" data-after-interactive-callback="checkIsDone"')
})
