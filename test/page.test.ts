import { expect, test } from 'vitest'
import { escapeHtml } from '../src/html.ts'
import { COPY } from '../src/web/copy.ts'
import { HIDDEN, lastAlerts, NEW_RULE_SINCE, renderPage, VERSIONS, watchStatus, type PageState, type Version } from '../src/web/page.ts'

const NOW = Date.parse('2026-12-22T12:00:00Z')
const DOWN = 'המערכת לא פעילה כרגע ולא יישלחו התראות עד שתחזור.'
const ALERTS = [
  { subject: '🔴 דיווח: ירי בצומת <א>', source: 'ערוץ & אחד', at: Date.parse('2026-12-22T22:30:00Z') },
  { subject: '🔴 דיווח: חדירה ליישוב', source: 'ynet', at: Date.parse('2026-07-01T04:05:00Z') },
]
const render = (version: Version, more: Partial<PageState> = {}) =>
  renderPage({ version, healthy: true, lastReadAt: NOW - 12_000, siteKey: 'site-key', nonce: 'NONCE', contact: 'access@example.com', alerts: ALERTS, ...more })
// What a person sees: no tags, styles or scripts.
const seen = (html: string) => html.replace(/<(style|script)\b.*?<\/\1>/gs, '').replace(/<\/?bdi>/g, '').replace(/<[^>]*>/g, '\n')

const own: Record<Version, readonly string[]> = {
  form: [COPY.form.label, COPY.form.button],
  accessibility: [COPY.accessibility.heading, COPY.accessibility.intro, COPY.accessibility.updated,
    ...COPY.accessibility.sections.flatMap(({ heading, items }) => [heading, ...items])],
  ...Object.fromEntries(Object.entries(COPY.cards).map(([name, { heading, lines }]) => [name, [heading, ...lines]])) as Record<keyof typeof COPY.cards, string[]>,
}

test.each(VERSIONS)("%s shows its strings and no other version's", version => {
  const page = seen(render(version, { token: 'x' }))
  for (const text of own[version]) expect(page).toContain(escapeHtml(text))
  for (const other of VERSIONS) for (const text of own[other])
    if (!own[version].some(mine => mine.includes(text)) && text !== COPY.form.button && text !== COPY.accessibility.heading) expect(page).not.toContain(escapeHtml(text))
  for (const text of [COPY.title, COPY.lead, COPY.code, ...COPY.know]) expect(page).toContain(escapeHtml(text))
})

test.each(VERSIONS)('the dove is on the page once: %s', version => {
  expect(seen(render(version, { token: 'x' })).split('🕊').length - 1).toBe(1)
})

test.each(VERSIONS)('the Apple shortcut is offered only once the address is on the list: %s', version => {
  const { line, button, url } = COPY.shortcut
  const page = render(version, { token: 'x' }), onList = version === 'ok' || version === 'already'
  expect(page.includes(`<a class="button" href="${url}" rel="noopener">${button}</a>`)).toBe(onList)
  expect(seen(page).includes(line)).toBe(onList)
})

test.each(VERSIONS)('the title leads back to the main page: %s', version => {
  const current = version === 'form' ? ' aria-current="page"' : ''
  expect(render(version, { token: 'x' })).toContain(`<h1><a href="/"${current}>${COPY.title}</a></h1>`)
})

test.each(VERSIONS)('the last alerts show only with the form: %s', version => {
  const page = seen(render(version))
  for (const text of [COPY.alerts.heading, ...ALERTS.map(alert => alert.subject)])
    expect(page.includes(escapeHtml(text))).toBe(version === 'form')
})

test('each alert has its date and time in Israel, and who reported it', () => {
  const page = render('form')
  expect([...page.matchAll(/<li><strong>(.*?)<\/strong><p class="soft">(.*?)<\/p><\/li>/g)].map(([, ...parts]) => parts)).toEqual([
    ['🔴 דיווח: ירי בצומת &lt;א&gt;', 'לא מאומת · 23 בדצמבר, 00:30 · ערוץ &amp; אחד'],
    ['🔴 דיווח: חדירה ליישוב', 'לא מאומת · 1 ביולי, 07:05 · ynet'],
  ])
})

test('the page shows the last three alerts that were sent, and earlier cases only until there are three', () => {
  const { earlier } = COPY.alerts
  const sent = (n: number) => ({ subject: `alert ${n}`, source: 'ynet', at: NEW_RULE_SINCE + n })
  expect(lastAlerts([])).toEqual(earlier)
  expect(lastAlerts([sent(1)])).toEqual([sent(1), earlier[0], earlier[1]])
  expect(lastAlerts([sent(2), sent(1)])).toEqual([sent(2), sent(1), earlier[0]])
  expect(lastAlerts([sent(3), sent(2), sent(1)])).toEqual([sent(3), sent(2), sent(1)])
  expect(earlier.map(alert => alert.at)).toEqual(earlier.map(alert => alert.at).toSorted((a, b) => b - a))
})

test('alerts sent under the rule before are not shown', () => {
  const { earlier } = COPY.alerts
  const sent = (at: string) => ({ subject: at, source: 'ynet', at: Date.parse(at) })
  const car = sent('2026-12-23T12:59:50Z'), north = sent('2026-12-24T21:23:00Z'), first = sent('2026-12-24T21:52:26Z')
  expect(lastAlerts([north, car])).toEqual(earlier)
  expect(lastAlerts([first, north, car])).toEqual([first, ...earlier])
})

test('an alert the owner took off is not shown, but another with the same words at another time is', () => {
  const { earlier } = COPY.alerts
  const galilee = '🔴 דיווח: פצוע קשה מירי בגליל'
  const at = (iso: string) => ({ subject: galilee, source: 'ynet', at: Date.parse(iso) })
  const syria = { subject: '🔴 דיווח: ירי בסמוך למוצב צה"ל בדרום סוריה', source: 'ch', at: Date.parse('2026-12-26T22:41:00Z') }
  expect(HIDDEN.map(hidden => hidden.subject)).toContain(galilee)
  expect(lastAlerts([syria, at('2026-12-26T17:59:42Z')])).toEqual([syria, ...earlier])
  const later = at('2027-01-05T10:00:00Z')
  expect(lastAlerts([later, syria, at('2026-12-26T17:59:00Z')])).toEqual([later, syria, earlier[0]])
})

test('only the system being down shows on the page, and the form stays', () => {
  for (const down of [render('form', { healthy: false }), render('form', { lastReadAt: null })]) {
    expect(down).toContain(`<p class="down" id="down" role="status">${DOWN}</p>`)
    expect(down).toContain('id="join"')
  }
  for (const version of VERSIONS) {
    expect(render(version)).toContain('<p class="down" id="down" role="status"></p>')
    expect(seen(render(version))).not.toMatch(/המערכת לא|הספירה/)
  }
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

test('the button for the colours is hidden until the script can serve it, and has a name', () => {
  for (const version of VERSIONS)
    expect(render(version)).toContain(`<button type="button" class="theme" id="theme" aria-label="${COPY.theme}" hidden>`)
})

test('the colours follow the device, unless the person chose others', () => {
  const page = render('form'), dark = /@media\(prefers-color-scheme:dark\)\{:root:not\(\[data-theme=light\]\)\{(.*?)\}\}/s.exec(page)![1]!
  expect(dark).toContain('--top:#070B16')
  expect(page).toContain(`:root[data-theme=dark]{${dark}}`)
})

// Runs what the browser gets, not the function here.
function script() {
  const page = render('form'), tag = '<script nonce="NONCE">'
  return page.slice(page.lastIndexOf(tag) + tag.length, page.lastIndexOf('</script>'))
}
function headScript() {
  return /<script nonce="NONCE">(.*?)<\/script>/s.exec(render('form').split('</head>')[0]!)![1]!
}
function browser() {
  const source = script().slice(0, script().lastIndexOf('const look ='))
  return new Function(`${source}\nreturn watchStatus`)() as typeof watchStatus
}

test('the page script says that the system is down after two failed readings, and stops saying it', async () => {
  const line = { textContent: '' as string | null }, timers: number[] = []
  let reply: () => any = () => ({ healthy: true, lastReadSecondsAgo: 5 })
  const look = browser()(line, DOWN, async () => reply(), (_, ms) => timers.push(ms))
  expect(timers).toEqual([15_000])
  const after = async (next: typeof reply) => { reply = next; await look(); return line.textContent }
  const offline = () => { throw new Error('offline') }
  expect(await after(reply)).toBe('')
  expect(await after(offline)).toBe('')
  expect(await after(offline)).toBe(DOWN)
  expect(await after(() => ({ healthy: true, lastReadSecondsAgo: 1 }))).toBe('')
  expect(await after(offline)).toBe('')
  expect(await after(() => ({ healthy: false, lastReadSecondsAgo: 1 }))).toBe(DOWN)
  expect(await after(() => ({ healthy: true, lastReadSecondsAgo: null }))).toBe(DOWN)
})

test('the warning is written once, so that a screen reader does not repeat it', async () => {
  let writes = 0, value = ''
  const line = { get textContent() { return value }, set textContent(next: string) { writes++; value = next } }
  const look = browser()(line, DOWN, async () => ({ healthy: false, lastReadSecondsAgo: 1 }), () => {})
  for (let i = 0; i < 3; i++) await look()
  expect([value, writes]).toEqual([DOWN, 1])
})

// The whole script, on a page of a few made-up parts.
function pressed(token = '', { isDark = false, stored = {} as Record<string, string>, blocked = false } = {}) {
  const on: Record<string, (event: any) => void> = {}, timers: (() => void)[] = []
  const answer = { value: token }, wait = { textContent: '' }
  const button = { disabled: false }
  let sent = 0
  const form = {
    addEventListener: (_: string, run: any) => { on.submit = run }, submit: () => { sent++ },
    querySelector: (what: string) => what === 'button' ? button : answer,
  }
  const theme = { hidden: true, addEventListener: (_: string, run: any) => { on.theme = run } }
  const parts: Record<string, unknown> = { join: form, wait, theme, down: { textContent: '' } }
  const root = { dataset: {} as Record<string, string> }, check = { dataset: {} as Record<string, string> }
  const refuse = () => { throw new Error('blocked') }
  const localStorage = blocked ? { getItem: refuse, setItem: refuse, removeItem: refuse } : {
    getItem: (key: string) => stored[key] ?? null, setItem: (key: string, value: string) => { stored[key] = value }, removeItem: (key: string) => { delete stored[key] },
  }
  const document = { hidden: false, documentElement: root, querySelector: () => check, getElementById: (id: string) => parts[id], addEventListener: () => {}, querySelectorAll: () => [button] }
  new Function('document', 'localStorage', headScript())(document, localStorage)
  const run = new Function('document', 'fetch', 'setInterval', 'clearInterval', 'addEventListener', 'AbortSignal', 'localStorage', 'matchMedia', `${script()}
return { checkNeedsPerson, checkIsDone }`)
  const callbacks = run(document, async () => { throw new Error('offline') }, (tick: () => void) => timers.push(tick), () => { timers.pop() },
    (_: string, run: any) => { on.back = run }, { timeout: () => undefined }, localStorage, () => ({ matches: isDark })) as { checkNeedsPerson(): void; checkIsDone(): void }
  let stopped = 0
  on.submit!({ preventDefault: () => { stopped++ } })
  const ticks = (n: number) => { for (let i = 0; i < n; i++) if (timers.length > 1) timers.at(-1)!() }
  return { on, answer, wait, theme, root, check, stored, button, callbacks, ticks, sent: () => sent, stopped: () => stopped }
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

test.each([[false, 'dark'], [true, 'light']])('the button switches the colours and keeps only what differs from the device: dark device %s', (isDark, other) => {
  const { theme, root, stored, on } = pressed('', { isDark })
  expect([theme.hidden, root.dataset, stored]).toEqual([false, {}, {}])
  on.theme!({})
  expect([root.dataset, stored]).toEqual([{ theme: other }, { theme: other }])
  on.theme!({})
  expect([root.dataset, stored]).toEqual([{}, {}])
})

test('a choice is back on the next page, also in the check of the person, and anything else stored is ignored', () => {
  const page = pressed('', { stored: { theme: 'dark' } })
  expect([page.root.dataset, page.check.dataset]).toEqual([{ theme: 'dark' }, { theme: 'dark' }])
  page.on.theme!({})
  expect([page.root.dataset, page.stored]).toEqual([{}, {}])
  const odd = pressed('', { stored: { theme: 'purple' } })
  expect([odd.root.dataset, odd.check.dataset]).toEqual([{}, {}])
})

test('where the browser refuses to store, the button still switches', () => {
  const { root, on } = pressed('', { blocked: true })
  on.theme!({})
  expect(root.dataset).toEqual({ theme: 'dark' })
  on.theme!({})
  expect(root.dataset).toEqual({})
})

test('Cloudflare is given the names of the two functions it calls', () => {
  expect(render('form')).toContain('data-before-interactive-callback="checkNeedsPerson" data-after-interactive-callback="checkIsDone"')
})
