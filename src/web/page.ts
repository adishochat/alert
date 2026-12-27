// Turns one version of the page into HTML. There is no other file to load: styles and script are in the page.
import { hhmm } from '../clock.ts'
import { escapeHtml } from '../html.ts'
import type { Alert } from '../store.ts'
import { COPY } from './copy.ts'

export const VERSIONS = ['form', 'sent', 'already', 'confirm', 'ok', 'full', 'busy', 'badLink', 'tryAgain', 'accessibility'] as const
export type Version = typeof VERSIONS[number]
export interface PageState {
  version: Version; healthy: boolean; lastReadAt: number | null
  error?: 'address' | 'person'; email?: string; token?: string; siteKey: string; nonce: string
  contact: string                         // for problems with accessibility; empty = only GitHub
  alerts: readonly Alert[]
}

export const ALERTS_SHOWN = 3
// When the rule in use was merged. What was sent before then followed another rule, and isn't shown.
export const NEW_RULE_SINCE = Date.parse('2026-12-24T21:52:26Z')

// Sent alerts that the owner took off the page. Each is known by its subject and the minute of its first post, the time
// the page shows, so a later alert with the same words still shows.
export const HIDDEN: readonly { subject: string; minute: string }[] = [
  // 26 Dec 2026, 19:59, from Gemini alone: a shooting with no sign of the border or of attackers.
  { subject: '🔴 דיווח: פצוע קשה מירי בגליל', minute: '2026-12-26T17:59:00Z' },
]
const MINUTE = 60_000
const isHidden = ({ subject, at }: Alert) =>
  HIDDEN.some(hidden => hidden.subject === subject && at - at % MINUTE === Date.parse(hidden.minute))
// Asked of the database, so that the hidden ones don't leave the list short.
export const ALERTS_ASKED = ALERTS_SHOWN + HIDDEN.length

// `sent` are the newest alerts in the database, newest first. The earlier cases are all older.
export function lastAlerts(sent: readonly Alert[]): Alert[] {
  return [...sent.filter(alert => alert.at >= NEW_RULE_SINCE && !isHidden(alert)), ...COPY.alerts.earlier].slice(0, ALERTS_SHOWN)
}

const CODE_URL = 'https://github.com/adishochat/alert'

// Runs in the browser, as it is written here, so it must use nothing from outside itself. Reads the status every 15
// seconds and shows a warning only while the system is down. After two readings without an answer the service can't be
// reached, so it isn't working.
export function watchStatus(
  line: { textContent: string | null }, warning: string,
  read: () => Promise<{ healthy: boolean; lastReadSecondsAgo: number | null }>,
  every: (run: () => void, ms: number) => unknown,
): () => Promise<void> {
  let failures = 0
  // Writing the same words again could make a screen reader repeat them.
  const show = (words: string) => { if (line.textContent !== words) line.textContent = words }
  const look = async () => {
    try {
      const answer = await read()
      failures = 0
      show(answer.healthy === true && answer.lastReadSecondsAgo !== null ? '' : warning)
    } catch {
      if (++failures >= 2) show(warning)
    }
  }
  every(look, 15_000)
  return look
}

// Runs before anything is drawn, so that the page doesn't flash in the other colours.
const THEME = `try {
  const chosen = localStorage.getItem('theme')
  if (chosen === 'light' || chosen === 'dark') document.documentElement.dataset.theme = chosen
} catch {}`

const START = `
const look = watchStatus(document.getElementById('down'), '${COPY.down}', async () => {
  const response = await fetch('/status.json', { cache: 'no-store', signal: AbortSignal.timeout(10000) })
  if (!response.ok) throw new Error()
  return response.json()
}, setInterval)
look()
// As in the dashboard: a choice is kept only while it differs from the device. Choosing what the device shows follows it again.
const root = document.documentElement, theme = document.getElementById('theme')
theme.hidden = false
theme.addEventListener('click', () => {
  const device = matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'
  const next = (root.dataset.theme || device) === 'dark' ? 'light' : 'dark'
  if (next === device) delete root.dataset.theme
  else root.dataset.theme = next
  try {
    if (next === device) localStorage.removeItem('theme')
    else localStorage.setItem('theme', next)
  } catch {}
})
// Cloudflare's box follows the device by itself, but not a choice.
const check = document.querySelector('.cf-turnstile')
if (check && root.dataset.theme) check.dataset.theme = root.dataset.theme
document.addEventListener('visibilitychange', () => { if (!document.hidden) look() })
// Whoever is quicker than the person check waits for it here, instead of being refused.
const form = document.getElementById('join'), wait = document.getElementById('wait')
// Cloudflare calls these two around a check that the person has to do something for. That may take as long as it takes.
let isPersonBusy = false, isWaiting = false
const tell = () => { if (wait) wait.textContent = !isWaiting ? '' : isPersonBusy ? '${COPY.form.act}' : '${COPY.form.wait}' }
function checkNeedsPerson() { isPersonBusy = true; tell() }
function checkIsDone() { isPersonBusy = false; tell() }
form?.addEventListener('submit', event => {
  const button = form.querySelector('button'), ready = () => form.querySelector('[name=cf-turnstile-response]')?.value
  if (button.disabled) return event.preventDefault()
  button.disabled = true
  if (ready()) return
  event.preventDefault()
  isWaiting = true
  tell()
  let left = 50
  const timer = setInterval(() => {
    if (!ready() && (isPersonBusy || --left)) return
    clearInterval(timer)
    form.submit()
  }, 200)
})
// Going back can bring this page out of the browser's memory as it was left.
addEventListener('pageshow', event => {
  if (!event.persisted) return
  document.querySelectorAll('button').forEach(b => { b.disabled = false })
  isWaiting = false
  tell()
})
`

const DARK = `color-scheme:dark;--top:#070B16;--bottom:#111A2E;--card:#1C1C1E;--text:#ffffff;--soft:#b4bccb;--line:#333b4c;--button:#0974DF;
--focus:#3F9EFF;--red:#FF6961;--field:#0f131b;--edge:#77829a;--band:#143a46;--fill:rgba(120,120,128,.32)`

const STYLE = `
:root{color-scheme:light;--top:#F5F8FC;--bottom:#E1EAF4;--card:#ffffff;--text:#0b1320;--soft:#4b5563;--line:#d3dde8;--button:#0071EC;
--focus:#0062CE;--red:#D70015;--field:#ffffff;--edge:#7d8b9c;--band:#1F4E5F;--dim:#b9d3d8;--fill:rgba(120,120,128,.16)}
@media(prefers-color-scheme:dark){:root:not([data-theme=light]){${DARK}}}
:root[data-theme=dark]{${DARK}}
*{box-sizing:border-box}[hidden]{display:none!important}
html{background:var(--band);-webkit-text-size-adjust:100%}
body{margin:0;min-height:100vh;display:flex;flex-direction:column;background:linear-gradient(var(--top),var(--bottom));color:var(--text);
font:16px/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,"Helvetica Neue",Arial,sans-serif;overflow-wrap:break-word}
main,footer>div{width:100%;max-width:480px;margin:0 auto;padding:26px 20px 22px}
main{flex:1}
.top{display:flex;align-items:center;justify-content:space-between;gap:12px;margin-bottom:6px}
h1{font-size:36px;line-height:1.1;margin:0}h2{font-size:16px;margin:0 0 4px}h2.big{font-size:22px;line-height:1.3}h3{font-size:16px;margin:16px 0 4px}
p{margin:0 0 6px}p:last-child{margin-bottom:0}p.apart{margin-top:20px}
.lead{font-size:18px;line-height:1.4}.soft{font-size:14px;color:var(--soft)}.error{color:var(--red);margin:0 0 10px}
.down{display:flex;gap:9px;align-items:center;margin:12px 0 0;font-size:14px;font-weight:600;color:var(--red)}.down:empty{margin:0}
.down:not(:empty)::before{content:"";flex:none;width:10px;height:10px;border-radius:50%;background:#FF3B30}
.card{background:var(--card);border-radius:14px;padding:14px 16px;margin-top:16px}
ul{margin:0;padding:0;list-style:none}li{padding:9px 0;border-top:1px solid var(--line);font-size:15px}li:first-child{border:0}
label{font-weight:600}
input[type=email]{display:block;width:100%;height:48px;border:1px solid var(--edge);border-radius:12px;background:var(--field);color:var(--text);
padding:0 14px;margin:6px 0 10px;font:inherit;text-align:right}
/* The browser's own colour is too faint in the dark. */
input::placeholder{color:var(--soft);opacity:1}
button{display:block;width:100%;height:48px;border:0;border-radius:24px;background:var(--button);color:#ffffff;font:inherit;font-weight:600;cursor:pointer;margin:0 0 10px}
form:last-child>button:last-child{margin-bottom:4px}
main a.button{display:grid;place-items:center;height:48px;margin:10px 0 4px;border-radius:24px;background:var(--button);color:#ffffff;font-weight:600;text-decoration:none}
button.theme{flex:none;display:grid;place-items:center;width:44px;height:44px;margin:0;border-radius:50%;background:var(--fill);color:var(--text)}
#wait:empty{margin:0}
/* Cloudflare's box is never narrower than 300 pixels. */
@media(max-width:371px){.cf-turnstile{margin:0 calc((100% - 300px)/2)}}
main a{color:var(--focus)}
main h1 a{color:inherit;text-decoration:none}
button:disabled{opacity:.6;cursor:default}
input:focus-visible,button:focus-visible,main a:focus-visible{outline:3px solid var(--focus);outline-offset:2px}
.wave{display:block;width:100%;height:20px;margin-bottom:-1px;fill:var(--band)}
footer{background:var(--band);color:var(--dim);font-size:15px}footer p{margin-bottom:10px}footer a{color:#ffffff}
footer a:focus-visible{outline:3px solid #ffffff;outline-offset:2px}
`

// The half-filled circle of the dashboard.
const HALF = '<svg width="20" height="20" viewBox="0 0 16 16" aria-hidden="true"><circle cx="8" cy="8" r="6.25" fill="none" stroke="currentColor" stroke-width="1.5"/><path d="M8 1.75a6.25 6.25 0 0 1 0 12.5z" fill="currentColor"/></svg>'

const text = escapeHtml
// Addresses keep their own direction inside Hebrew.
const line = (value: string) => text(value).replace(/[\w.]+@[\w.]+/g, address => `<bdi>${address}</bdi>`)

const dayInIsrael = new Intl.DateTimeFormat('he-IL', { timeZone: 'Asia/Jerusalem', day: 'numeric', month: 'long' })

function alertItem({ subject, source, at }: Alert): string {
  const about = [COPY.alerts.lead, `${dayInIsrael.format(at)}, ${hhmm(at)}`, source].join(' · ')
  return `<li><strong>${text(subject)}</strong><p class="soft">${text(about)}</p></li>`
}

function form({ email = '', error, siteKey, alerts }: PageState): string {
  const { label, placeholder, button } = COPY.form
  const wrong = error === 'address' ? ' aria-invalid="true" aria-describedby="error"' : ''
  const message = (of: typeof error) => error === of && of ? `<p class="error" id="error" role="alert">${text(COPY.errors[of])}</p>\n` : ''
  return `<form class="card" id="join" method="post" action="/subscribe">
<label for="email">${label}</label>
<input id="email" name="email" type="email" dir="ltr" required maxlength="254" autocomplete="email" placeholder="${placeholder}" value="${text(email)}"${wrong}>
${message('address')}<div class="cf-turnstile" data-sitekey="${text(siteKey)}" data-language="he" data-size="flexible" data-appearance="interaction-only" data-before-interactive-callback="checkNeedsPerson" data-after-interactive-callback="checkIsDone"></div>
${message('person')}<button${error === 'person' ? ' aria-describedby="error"' : ''}>${button}</button>
<p class="soft" id="wait" role="status"></p>
</form>
<section class="card"><h2>${COPY.alerts.heading}</h2><ul>${alerts.map(alertItem).join('')}</ul></section>`
}

function statement(contact: string): string {
  const { heading, intro, sections, report, updated, back } = COPY.accessibility
  const list = (items: readonly string[]) => `<ul>${items.map(item => `<li>${item}</li>`).join('')}</ul>`
  return `<section class="card"><h2 class="big">${heading}</h2>
<p>${text(intro)}</p>
${sections.map(({ heading, items }) => `<h3>${heading}</h3>${list(items.map(text))}`).join('\n')}
<h3>${report.heading}</h3>
<p>${report.line}</p>
${list([
    ...(contact ? [`${report.email} <a href="mailto:${text(contact)}" dir="ltr">${text(contact)}</a>`] : []),
    `<a href="${CODE_URL}/issues" rel="noopener">${report.github}</a> ${report.note}`,
  ])}
<p class="soft">${updated}</p>
<p><a href="/">${back}</a></p></section>`
}

function titleOf(version: Version, error?: PageState['error']): string {
  const own = version === 'form' ? (error ? COPY.errors.title : COPY.form.button)
    : version === 'accessibility' ? COPY.accessibility.heading : COPY.cards[version].heading
  return `${own} · ${COPY.title}`
}

// The pages for an address that is on the list.
const WITH_SHORTCUT: readonly Version[] = ['ok', 'already']

function shortcut(): string {
  const { line: words, button, url } = COPY.shortcut
  return `<p class="apart">${text(words)}</p>\n<a class="button" href="${text(url)}" rel="noopener">${text(button)}</a>\n`
}

function card(version: Exclude<Version, 'form' | 'accessibility'>, token = ''): string {
  const { heading, lines } = COPY.cards[version]
  const lastClass = version === 'sent' ? ' class="soft"' : version === 'ok' ? ' class="apart"' : ''
  return `<section class="card"><h2 class="big">${heading}</h2>
${lines.map((value, i) => `<p${i === lines.length - 1 ? lastClass : ''}>${line(value)}</p>`).join('\n')}
${version === 'confirm' ? `<form method="post" action="/confirm"><input type="hidden" name="t" value="${text(token)}"><button>${COPY.cards.confirm.button}</button></form>\n` : ''}${WITH_SHORTCUT.includes(version) ? shortcut() : ''}</section>`
}

export function renderPage(state: PageState): string {
  const { version, healthy, lastReadAt, nonce } = state
  const isDown = !healthy || lastReadAt === null
  return `<!doctype html>
<html lang="he" dir="rtl">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${titleOf(version, state.error)}</title>
<meta name="description" content="${text(COPY.lead)}">
${version === 'form' ? '' : '<meta name="robots" content="noindex">\n'}<link rel="icon" href="data:,">
<script nonce="${nonce}">${THEME}</script>
<style nonce="${nonce}">${STYLE}</style>
${version === 'form' ? `<script nonce="${nonce}" src="https://challenges.cloudflare.com/turnstile/v0/api.js" async defer></script>\n` : ''}</head>
<body>
<main>
<div class="top"><h1><a href="/"${version === 'form' ? ' aria-current="page"' : ''}>${COPY.title}</a></h1><button type="button" class="theme" id="theme" aria-label="${COPY.theme}" hidden>${HALF}</button></div>
<p class="lead">${text(COPY.lead)}</p>
<p class="down" id="down" role="status">${isDown ? COPY.down : ''}</p>
${version === 'form' ? form(state) : version === 'accessibility' ? statement(state.contact) : card(version, state.token)}
</main>
<svg class="wave" viewBox="0 0 1200 46" preserveAspectRatio="none" aria-hidden="true"><path d="M0 26C150 4 300 4 450 22S750 44 900 24 1110 8 1200 20V46H0Z"/></svg>
<footer><div>
${COPY.know.map(value => `<p>${text(value)}</p>`).join('\n')}
<p><a href="/accessibility">${COPY.accessibility.heading}</a></p>
<p><a href="${CODE_URL}" rel="noopener">${COPY.code}</a></p>
</div></footer>
<script nonce="${nonce}">${watchStatus}
${START}</script>
</body>
</html>
`
}
