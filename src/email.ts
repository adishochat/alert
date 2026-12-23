// Writes the alert email. The post, the title and the source's name come from outside: each goes through `asHtml` or
// `asText`, because Resend fills in anything in a broadcast that looks like {{{…}}}.
import { hhmm, type Clock } from './clock.ts'
import type { EmailRequest } from './events.ts'
import { escapeHtml } from './html.ts'
import { nameOf, type Source } from './sources.ts'
import type { By, EmailKind, Store } from './store.ts'

export interface Rendered { subject: string; preview: string; html: string; text: string }

const SUBJECT_MAX = 50, HEADING_MAX = 50, QUOTE_MAX = 300
const UNSUBSCRIBE = '{{{RESEND_UNSUBSCRIBE_URL}}}'

const LAST_EMAIL = 'לא יישלחו מיילים נוספים על האירוע הזה.'
const KINDS: Record<EmailKind, { prefix: string; label: string; color: 'red' | 'green'; lead: string; next: string }> = {
  first: {
    prefix: '🔴 דיווח: ', label: 'דיווח ראשוני, לא מאומת', color: 'red', lead: 'לא מאומת',
    next: 'מייל נוסף יישלח רק אם החשש יוסר או אם האירוע יתרחב.',
  },
  bigger: { prefix: '🔴 עדכון: ', label: 'עדכון ממקור רשמי', color: 'red', lead: 'עדכון למייל', next: LAST_EMAIL },
  cleared: { prefix: '🟢 הוסר החשש: ', label: 'הוסר החשש', color: 'green', lead: 'בהמשך למייל', next: LAST_EMAIL },
}

const COLORS = {
  light: {
    page: '#F5F8FC', card: '#ffffff', text: '#0b1320', secondary: '#4b5563', redBack: '#fde7e9', red: '#D70015',
    greenBack: '#dff4e4', green: '#1b7a35', quote: '#eef3f9', line: '#d3dde8', button: '#0071EC',
  },
  dark: {
    page: '#070B16', card: '#1C1C1E', text: '#ffffff', secondary: '#b4bccb', redBack: '#4a1d20', red: '#FF6961',
    greenBack: '#173d22', green: '#30D158', quote: '#2a2f3a', line: '#333b4c', button: '#0974DF',
  },
}
const light = COLORS.light, dark = COLORS.dark
const FONT = `-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Arial,sans-serif`

const asHtml = (value: string) => escapeHtml(value).replaceAll('{', '&#123;')
const asText = (value: string) => value.replaceAll('{', '(').replaceAll('}', ')')

// Control and direction characters, which can reorder the text around them. White space is left for the caller. The first
// group is what stays: the tags that spell out a flag, and the joiner between two emoji.
const invisible =
  /(\u{1F3F4}[\u{E0020}-\u{E007F}]+|(?<=\p{Extended_Pictographic}[\uFE0F\p{Emoji_Modifier}]?)\u200D(?=\p{Extended_Pictographic}))|(?![\t\n\v\f\r])[\p{Cc}\p{Cf}]/gu
const withoutInvisible = (text: string) => text.replace(invisible, (_, kept?: string) => kept ?? '')
// Mail programs turn bare addresses into links, so none from a post may stay. All patterns here must be linear.
// What is left of an address once it has begun. It ends before punctuation that a Hebrew letter follows.
const tail = String.raw`(?:(?![,;:!?.()\[\]{}<>"'“”‘’…|–—״׳־«•*][א-ת])\S)*`
const links = new RegExp(String.raw`(?:(?:https?|ftp|tg):\/\/|mailto:|www\.)${tail}`, 'giu')
// The whole Latin ending on a Hebrew name, such as .org.il.
const ending = String.raw`(?:\.[a-z\d\-]+)*?\.(?:com|net|org|info|il)(?![a-z])(?:\.[a-z]{2,})*`
const hebrewNames = new RegExp(String.raw`(?<=\p{Script=Hebrew})${ending}(?:(?=\/)${tail})?`, 'giu')
// Letters that aren't Hebrew, digits and dots. Each whole run is matched once, which keeps the search linear.
const runs = /(?<![[\p{L}\p{M}\p{N}_\-.。．｡]--\p{Script=Hebrew}])[[\p{L}\p{M}\p{N}_\-.。．｡]--\p{Script=Hebrew}]+/gv
const localPart = /^[[\p{L}\p{M}\p{N}.!#$%&'*+\-=?^_`\{\|\}~]--\p{Script=Hebrew}]$/v
const path = new RegExp(String.raw`(?::\d+)?(?:(?=\/|[?#]\S)${tail})?`, 'yu')

function isAddress(run: string): boolean {
  const labels = run.split(/[.。．｡]/)
  if (labels.length === 4 && labels.every(label => /^\d{1,3}$/.test(label))) return true
  // A name and then an ending of letters, so times, dates and numbers are not addresses.
  return labels.some((label, i) => i > 0 && labels[i - 1] !== '' && /^(?:\p{L}[\p{L}\p{M}]+(?![\p{L}\p{M}\p{N}])|xn--[a-z0-9\-]{2})/iu.test(label))
}

function withoutAddresses(text: string): string {
  const rest = text.replace(links, '').replace(hebrewNames, '')
  let kept = '', done = 0
  for (const match of rest.matchAll(runs)) {
    let from = match.index, to = from + match[0].length
    if (from < done) continue
    // Punctuation around an address stays, and is no part of it.
    while (from < to && '.-'.includes(rest[from]!)) from++
    while (to > from && '.-'.includes(rest[to - 1]!)) to--
    if (!isAddress(rest.slice(from, to))) continue
    if (rest[from - 1] === '@') {
      from--
      while (from > done && localPart.test(rest[from - 1]!)) from--
    }
    path.lastIndex = to
    path.exec(rest)
    kept += rest.slice(done, from)
    done = path.lastIndex || to
  }
  return kept + rest.slice(done)
}

function cut(text: string, max: number): string {
  const chars = [...text]
  if (chars.length <= max) return text
  const kept = chars.slice(0, max - 1).join('')
  const midWord = !/\s/.test(chars[max - 1]!)
  return `${(midWord ? kept.replace(/\s+\S*$/, '') : kept).trimEnd()}…`
}

export function cleanTitle(raw: string, max: number, fallback: string): string {
  const clean = (text: string) => withoutAddresses(withoutInvisible(text))
    .replaceAll('{', '(').replaceAll('}', ')').replace(/\s+/g, ' ').trim()
  return cut(clean(raw) || clean(fallback) || 'אירוע ביטחוני', max)
}

function quoted(text: string): string {
  const lines = withoutAddresses(withoutInvisible(text.replace(/\r\n?|[\u2028\u2029]/g, '\n')))
    .replace(/[^\S\n]+/g, ' ')
    .replace(/ ?\n ?/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
  return cut(lines, QUOTE_MAX)
}

function detectedBy(by: By[]): string {
  const engines = [by.includes('claude') && 'Claude', by.includes('gemini') && 'Gemini'].filter(Boolean)
  return engines.join(' ו-') || 'מילות מפתח'
}

export function renderAlert(r: EmailRequest, sourceName: string): Rendered {
  const kind = KINDS[r.kind]
  const heading = cleanTitle(r.title, HEADING_MAX, r.post.text)
  const subject = kind.prefix + asText(cleanTitle(r.title, SUBJECT_MAX - [...kind.prefix].length, r.post.text))
  const name = cleanTitle(sourceName, Infinity, r.post.source)
  const time = hhmm(r.post.at)
  const first = r.kind === 'first' || r.firstEmailAt === null ? null : hhmm(r.firstEmailAt)
  const preview = [first ? `${kind.lead} מ-${first}` : kind.lead, time, name].join(' · ')
  const byline = [time, name, ...(first ? [`המייל הראשון נשלח ב-${first}`] : [])].join(' · ')
  const quote = quoted(r.post.text)
  const url = /^https:\/\/[^\s\p{Cc}\p{Cf}]+$/u.test(r.post.url) ? r.post.url : null
  const detected = `זוהה על ידי: ${detectedBy(r.by)}`
  const notOfficial = 'המייל נשלח אוטומטית. זו לא מערכת התרעה רשמית, ויש לפעול לפי הנחיות פיקוד העורף.'
  const button = 'לדיווח המקורי', unsubscribe = 'הסרה מהרשימה'
  const small = `class="secondary" style="margin:8px 0 0;font-size:13px;color:${light.secondary}"`

  const bodyHtml = [
    `<span class="${kind.color}" style="display:inline-block;padding:4px 10px;border-radius:6px;font-size:14px;font-weight:bold;background:${light[`${kind.color}Back`]};color:${light[kind.color]}">${kind.label}</span>`,
    `<h1 class="text" style="margin:12px 0 4px;font-size:26px;font-weight:bold;line-height:1.3;color:${light.text}">${asHtml(heading)}</h1>`,
    `<p class="secondary" style="margin:0;font-size:14px;color:${light.secondary}">${asHtml(byline)}</p>`,
    quote && `<div class="quote text" style="margin:16px 0 0;padding:12px 16px;border-radius:8px;font-size:16px;line-height:1.5;background:${light.quote};color:${light.text}">"${asHtml(quote).replaceAll('\n', '<br>')}"</div>`,
    url && `<p style="margin:16px 0 0"><a class="button" href="${asHtml(url)}" style="display:inline-block;padding:12px 24px;border-radius:8px;font-size:16px;font-weight:bold;text-decoration:none;background:${light.button};color:#ffffff">${button}</a></p>`,
    `<p class="text" style="margin:16px 0;font-size:15px;line-height:1.5;color:${light.text}">${kind.next}</p>`,
    `<div class="line" style="border-top:1px solid ${light.line}"></div>`,
    `<p ${small}>${detected}</p>`,
    `<p ${small}>${notOfficial}</p>`,
    `<p ${small}><a class="secondary" href="${UNSUBSCRIBE}" style="color:${light.secondary}">${unsubscribe}</a></p>`,
  ].filter(Boolean).join('\n')

  const text = [
    kind.label, '',
    asText(heading), asText(byline), '',
    // Every line is marked, so that a post can't pass its own lines off as the email's.
    ...(quote ? [`"${asText(quote)}"`.replace(/^/gm, '> '), ''] : []),
    ...(url ? [`${button}: ${asText(url)}`, ''] : []),
    kind.next, '──────────', detected, notOfficial, `${unsubscribe}: ${UNSUBSCRIBE}`,
  ].join('\n')

  return { subject, preview: asText(preview), html: layout({ title: subject, preview, bodyHtml }), text }
}

// `title` and `preview` are plain text; `bodyHtml` is put in as it is. The classes are what the dark version recolours.
export function layout(parts: { title: string; preview: string; bodyHtml: string }): string {
  return `<!doctype html>
<html lang="he" dir="rtl">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="color-scheme" content="light dark">
<title>${asHtml(parts.title)}</title>
<style>
@media (prefers-color-scheme: dark) {
  .page { background: ${dark.page} !important }
  .card { background: ${dark.card} !important }
  .text { color: ${dark.text} !important }
  .secondary { color: ${dark.secondary} !important }
  .red { background: ${dark.redBack} !important; color: ${dark.red} !important }
  .green { background: ${dark.greenBack} !important; color: ${dark.green} !important }
  .quote { background: ${dark.quote} !important }
  .line { border-color: ${dark.line} !important }
  .button { background: ${dark.button} !important }
}
</style>
</head>
<body class="page" style="margin:0;padding:16px 8px;background:${light.page};font-family:${FONT}">
<div style="display:none;max-height:0;overflow:hidden">${asHtml(parts.preview)}</div>
<table role="presentation" dir="rtl" align="center" width="560" cellpadding="0" cellspacing="0" style="width:100%;max-width:560px;margin:0 auto">
<tr><td class="card" dir="rtl" style="padding:24px 20px;border-radius:12px;text-align:right;overflow-wrap:anywhere;word-break:break-word;background:${light.card};font-family:${FONT}">
${parts.bodyHtml}
</td></tr>
</table>
</body>
</html>
`
}

export function renderConfirmation(link: string): Omit<Rendered, 'preview'> {
  const heading = 'נשארה לחיצה אחת', button = 'אישור ההרשמה'
  const subject = 'אישור הרשמה להתראה'
  const lead = 'כדי לסיים את ההרשמה להתראות, צריך לאשר שהכתובת הזו שלך.'
  const small = 'הקישור תקף ל-48 שעות. אם לא נרשמת, אפשר להתעלם מהמייל הזה ולא יישלח דבר נוסף.'
  const bodyHtml = [
    `<h1 class="text" style="margin:0 0 8px;font-size:26px;font-weight:bold;line-height:1.3;color:${light.text}">${heading}</h1>`,
    `<p class="text" style="margin:0;font-size:16px;line-height:1.5;color:${light.text}">${lead}</p>`,
    `<p style="margin:16px 0"><a class="button" href="${asHtml(link)}" style="display:inline-block;padding:12px 24px;border-radius:8px;font-size:16px;font-weight:bold;text-decoration:none;background:${light.button};color:#ffffff">${button}</a></p>`,
    `<div class="line" style="border-top:1px solid ${light.line}"></div>`,
    `<p class="secondary" style="margin:8px 0 0;font-size:13px;color:${light.secondary}">${small}</p>`,
  ].join('\n')
  return {
    subject,
    html: layout({ title: subject, preview: 'נשארה לחיצה אחת לסיום ההרשמה', bodyHtml }),
    text: [heading, '', lead, '', `${button}: ${link}`, '', small].join('\n'),
  }
}

export function makeQueueEmail(store: Store, sources: Source[], clock: Clock): (r: EmailRequest) => void {
  return r => {
    const sourceName = nameOf(sources, r.post.source)
    const { subject, html, text } = renderAlert(r, sourceName)
    store.insertEmail({ eventId: r.eventId, kind: r.kind, subject, html, text, createdAt: clock.now() })
  }
}
