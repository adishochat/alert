// Turns one version of the page into HTML. There is no other file to load: styles and script are in the page.
import { escapeHtml } from '../html.ts'
import { COPY, statusText } from './copy.ts'

export const VERSIONS = ['form', 'sent', 'confirm', 'ok', 'full', 'busy', 'badLink', 'tryAgain', 'accessibility'] as const
export type Version = typeof VERSIONS[number]
export interface PageState {
  version: Version; healthy: boolean; lastReadAt: number | null; now: number
  error?: 'address' | 'person'; email?: string; token?: string; siteKey: string; nonce: string
  contact: string                         // for problems with accessibility; empty = only GitHub
}

const CODE_URL = 'https://github.com/adishochat/alert'

export function statusLine(healthy: boolean, lastReadAt: number | null, now: number): string {
  return statusText(healthy, lastReadAt === null ? null : (now - lastReadAt) / 1000)
}

// Runs in the browser, as it is written here, so it must use nothing from outside itself. Reads the status every 15
// seconds and counts in between, unless the person stopped the counting: only a change of state shows then. After two readings without an answer the service can't be reached, so it isn't working.
export function watchStatus(
  line: { textContent: string | null; parentElement: { classList: { toggle(name: string, on: boolean): unknown } } | null },
  text: (healthy: boolean, secondsAgo: number | null, counting: boolean) => string,
  read: () => Promise<{ healthy: boolean; lastReadSecondsAgo: number | null }>,
  every: (run: () => void, ms: number) => unknown,
  now: () => number,
  isCounting: () => boolean = () => true,
): { look: () => Promise<void>; show: () => void } {
  let last: { healthy: boolean; ago: number | null; at: number } | null = null
  let failures = 0
  const show = () => {
    if (!last && failures < 2) return
    const healthy = !!last && last.healthy && failures < 2
    line.textContent = text(healthy, last && last.ago !== null ? last.ago + (now() - last.at) / 1000 : null, isCounting())
    line.parentElement?.classList.toggle('off', !healthy)
  }
  const look = async () => {
    try {
      const answer = await read()
      last = { healthy: answer.healthy === true, ago: answer.lastReadSecondsAgo, at: now() }
      failures = 0
    } catch {
      failures++
    }
    show()
  }
  every(look, 15_000)
  every(show, 1000)
  return { look, show }
}

const START = `
let counting = true
const count = document.getElementById('count')
const watch = watchStatus(document.getElementById('status'), statusText, async () => {
  const response = await fetch('/status.json', { cache: 'no-store', signal: AbortSignal.timeout(10000) })
  if (!response.ok) throw new Error()
  return response.json()
}, setInterval, () => Date.now(), () => counting)
watch.look()
count.hidden = false
count.addEventListener('click', () => {
  counting = !counting
  count.textContent = counting ? '${COPY.count.stop}' : '${COPY.count.go}'
  watch.show()
})
document.addEventListener('visibilitychange', () => { if (!document.hidden) watch.look() })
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

const STYLE = `
:root{color-scheme:light dark;--top:#F5F8FC;--bottom:#E1EAF4;--card:#ffffff;--text:#0b1320;--soft:#4b5563;--line:#d3dde8;--button:#0071EC;
--focus:#0062CE;--red:#D70015;--field:#ffffff;--edge:#7d8b9c;--band:#1F4E5F;--foam:#EAF2F2;--dim:#b9d3d8}
@media(prefers-color-scheme:dark){:root{--top:#070B16;--bottom:#111A2E;--card:#1C1C1E;--text:#ffffff;--soft:#b4bccb;--line:#333b4c;--button:#0974DF;
--focus:#3F9EFF;--red:#FF6961;--field:#0f131b;--edge:#77829a;--band:#143a46}}
*{box-sizing:border-box}[hidden]{display:none!important}
html{background:var(--band);-webkit-text-size-adjust:100%}
body{margin:0;min-height:100vh;display:flex;flex-direction:column;background:linear-gradient(var(--top),var(--bottom));color:var(--text);
font:16px/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,"Helvetica Neue",Arial,sans-serif;overflow-wrap:break-word}
main,footer>div{width:100%;max-width:480px;margin:0 auto;padding:26px 20px 22px}
main{flex:1}
h1{font-size:36px;line-height:1.1;margin:0 0 6px}h2{font-size:16px;margin:0 0 4px}h2.big{font-size:22px;line-height:1.3}h3{font-size:16px;margin:16px 0 4px}
p{margin:0 0 6px}p:last-child{margin-bottom:0}
.lead{font-size:18px;line-height:1.4}.soft{font-size:14px;color:var(--soft)}.error{color:var(--red);margin:0 0 10px}
.status{display:flex;gap:9px;align-items:center;font-size:14px;color:var(--soft);margin-top:12px}
.status i{flex:none;width:10px;height:10px;border-radius:50%;background:#34C759}
.status.off{color:var(--red);font-weight:600}.status.off i{background:#FF3B30}
.card{background:var(--card);border-radius:14px;padding:14px 16px;margin-top:16px}
ul{margin:0;padding:0;list-style:none}li{padding:9px 0;border-top:1px solid var(--line);font-size:15px}li:first-child{border:0}
label{font-weight:600}
input[type=email]{display:block;width:100%;height:48px;border:1px solid var(--edge);border-radius:12px;background:var(--field);color:var(--text);
padding:0 14px;margin:6px 0 10px;font:inherit;text-align:right}
/* The browser's own colour is too faint in the dark. */
input::placeholder{color:var(--soft);opacity:1}
button{display:block;width:100%;height:48px;border:0;border-radius:24px;background:var(--button);color:#ffffff;font:inherit;font-weight:600;cursor:pointer;margin:0 0 10px}
form:last-child>button:last-child{margin-bottom:4px}
button.plain{flex:none;width:auto;height:auto;margin:0;padding:4px;background:none;color:var(--soft);font-weight:400;text-decoration:underline}
.status.off .plain{display:none}
#wait:empty{margin:0}
/* Cloudflare's box is never narrower than 300 pixels. */
@media(max-width:371px){.cf-turnstile{margin:0 calc((100% - 300px)/2)}}
main a{color:var(--focus)}
button:disabled{opacity:.6;cursor:default}
input:focus-visible,button:focus-visible,main a:focus-visible{outline:3px solid var(--focus);outline-offset:2px}
.wave{display:block;width:100%;height:20px;margin-bottom:-1px;fill:var(--band)}
footer{background:var(--band);color:var(--dim);font-size:15px}footer p{margin-bottom:10px}footer b{color:var(--foam)}footer a{color:#ffffff}
footer a:focus-visible{outline:3px solid #ffffff;outline-offset:2px}
`

const text = escapeHtml
// Addresses keep their own direction inside Hebrew.
const line = (value: string) => text(value).replace(/[\w.]+@[\w.]+/g, address => `<bdi>${address}</bdi>`)

function form({ email = '', error, siteKey }: PageState): string {
  const { label, placeholder, button, note } = COPY.form
  const wrong = error === 'address' ? ' aria-invalid="true" aria-describedby="error"' : ''
  const message = (of: typeof error) => error === of && of ? `<p class="error" id="error" role="alert">${text(COPY.errors[of])}</p>\n` : ''
  return `<form class="card" id="join" method="post" action="/subscribe">
<label for="email">${label}</label>
<input id="email" name="email" type="email" dir="ltr" required maxlength="254" autocomplete="email" placeholder="${placeholder}" value="${text(email)}"${wrong}>
${message('address')}<div class="cf-turnstile" data-sitekey="${text(siteKey)}" data-language="he" data-size="flexible" data-appearance="interaction-only" data-before-interactive-callback="checkNeedsPerson" data-after-interactive-callback="checkIsDone"></div>
${message('person')}<button${error === 'person' ? ' aria-describedby="error"' : ''}>${button}</button>
<p class="soft" id="wait" role="status"></p>
<p class="soft">${note}</p>
</form>
<section class="card"><h2>${COPY.sample.heading}</h2><p><strong>${text(COPY.sample.subject)}</strong></p><p class="soft">${text(COPY.sample.preview)}</p></section>
${COPY.lists.map(({ heading, items }) =>
    `<section class="card"><h2>${heading}</h2><ul>${items.map(item => `<li>${text(item)}</li>`).join('')}</ul></section>`).join('\n')}`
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

function card(version: Exclude<Version, 'form' | 'accessibility'>, token = ''): string {
  const { heading, lines } = COPY.cards[version]
  const isLast = (i: number) => version === 'sent' && i === lines.length - 1
  return `<section class="card"><h2 class="big">${heading}</h2>
${lines.map((value, i) => `<p${isLast(i) ? ' class="soft"' : ''}>${line(value)}</p>`).join('\n')}
${version === 'confirm' ? `<form method="post" action="/confirm"><input type="hidden" name="t" value="${text(token)}"><button>${COPY.cards.confirm.button}</button></form>\n` : ''}</section>`
}

export function renderPage(state: PageState): string {
  const { version, healthy, lastReadAt, now, nonce } = state
  const isOff = !healthy || lastReadAt === null
  return `<!doctype html>
<html lang="he" dir="rtl">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${titleOf(version, state.error)}</title>
<meta name="description" content="${text(COPY.lead)}">
${version === 'form' ? '' : '<meta name="robots" content="noindex">\n'}<link rel="icon" href="data:,">
<style nonce="${nonce}">${STYLE}</style>
${version === 'form' ? `<script nonce="${nonce}" src="https://challenges.cloudflare.com/turnstile/v0/api.js" async defer></script>\n` : ''}</head>
<body>
<main>
<h1>${COPY.title}</h1>
<p class="lead">${text(COPY.lead)}</p>
<div class="status${isOff ? ' off' : ''}"><i></i><span id="status">${statusLine(healthy, lastReadAt, now)}</span><button type="button" class="plain" id="count" hidden>${COPY.count.stop}</button></div>
${version === 'form' ? form(state) : version === 'accessibility' ? statement(state.contact) : card(version, state.token)}
</main>
<svg class="wave" viewBox="0 0 1200 46" preserveAspectRatio="none" aria-hidden="true"><path d="M0 26C150 4 300 4 450 22S750 44 900 24 1110 8 1200 20V46H0Z"/></svg>
<footer><div>
${COPY.know.map(([strong, rest]) => `<p><b>${text(strong)}</b> ${text(rest)}</p>`).join('\n')}
<p><a href="/accessibility">${COPY.accessibility.heading}</a></p>
<p><a href="${CODE_URL}" rel="noopener">${COPY.code}</a></p>
</div></footer>
<script nonce="${nonce}">${statusText}
${watchStatus}
${START}</script>
</body>
</html>
`
}
