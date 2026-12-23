import { expect, test } from 'vitest'
import { cleanTitle, layout, makeQueueEmail, renderAlert, renderConfirmation } from '../src/email.ts'
import type { EmailRequest } from '../src/events.ts'
import type { Source } from '../src/sources.ts'
import { Store, type By, type Post } from '../src/store.ts'

const UNSUBSCRIBE = '{{{RESEND_UNSUBSCRIBE_URL}}}'
// Israel is two hours ahead of UTC in these months.
const at = (hour: number, minute: number) => Date.UTC(2026, 10, 30, hour - 2, minute)

const post = (change: Partial<Post> = {}): Post => ({
  source: 'moriahdoron', id: '1', at: at(13, 49), url: 'https://t.me/moriahdoron/1',
  text: 'לפני זמן קצר זוהו 4 חשודים חמושים באזור גבול סוריה-ישראל,\nבמרחק מאות מטרים מהגבול. כוחות רבים קפצו למקום', ...change,
})

const golan: EmailRequest = {
  eventId: 1, kind: 'first', title: '4 חמושים ליד גבול סוריה, כוחות הוקפצו', post: post(), firstEmailAt: null, by: ['claude'],
}

const render = (change: Partial<EmailRequest> = {}, sourceName = 'קבינט מדיני ביטחוני') =>
  renderAlert({ ...golan, ...change }, sourceName)

const length = (text: string) => [...text].length
const hrefs = (html: string) => [...html.matchAll(/href="([^"]*)"/g)].map(match => match[1])

function inBoth(m: { html: string; text: string }, strings: string[]) {
  for (const s of strings) {
    expect(m.html).toContain(s)
    expect(m.text).toContain(s)
  }
}

test('the confirmation has its link as a button and as text', () => {
  const link = 'https://alert.example.com/confirm?t=abc'
  const { subject, html, text } = renderConfirmation(link)
  expect(subject).toBe('אישור הרשמה להתראה')
  expect(html).toContain(`href="${link}"`)
  expect(html).not.toContain('{{{')                        // it is no broadcast, so nothing fills in an unsubscribe link
  expect(text).toContain(link)
})

test('each email has its subject as its title', () => {
  expect(render().html).toContain(`<title>${render().subject}</title>`)
  const { subject, html } = renderConfirmation('https://alert.example.com/confirm?t=abc')
  expect(html).toContain(`<title>${subject}</title>`)
})

test('first report', () => {
  const m = render()
  expect(m.subject).toBe('🔴 דיווח: 4 חמושים ליד גבול סוריה, כוחות הוקפצו')
  expect(m.preview).toBe('לא מאומת · 13:49 · קבינט מדיני ביטחוני')
  expect(m.html).toContain(m.preview)
  inBoth(m, [
    'דיווח ראשוני, לא מאומת', '13:49 · קבינט מדיני ביטחוני', 'לדיווח המקורי',
    'מייל נוסף יישלח רק אם החשש יוסר או אם האירוע יתרחב.', 'זוהה על ידי: Claude',
    'המייל נשלח אוטומטית. זו לא מערכת התרעה רשמית, ויש לפעול לפי הנחיות פיקוד העורף.', 'הסרה מהרשימה', UNSUBSCRIBE,
  ])
  expect(m.html).toContain('<html lang="he" dir="rtl">')
  expect(m.html).not.toContain('המייל הראשון')
})

test('the plain text has everything in order', () => {
  expect(render().text).toBe([
    'דיווח ראשוני, לא מאומת', '',
    '4 חמושים ליד גבול סוריה, כוחות הוקפצו',
    '13:49 · קבינט מדיני ביטחוני', '',
    '> "לפני זמן קצר זוהו 4 חשודים חמושים באזור גבול סוריה-ישראל,',
    '> במרחק מאות מטרים מהגבול. כוחות רבים קפצו למקום"', '',
    'לדיווח המקורי: https://t.me/moriahdoron/1', '',
    'מייל נוסף יישלח רק אם החשש יוסר או אם האירוע יתרחב.',
    '──────────',
    'זוהה על ידי: Claude',
    'המייל נשלח אוטומטית. זו לא מערכת התרעה רשמית, ויש לפעול לפי הנחיות פיקוד העורף.',
    `הסרה מהרשימה: ${UNSUBSCRIBE}`,
  ].join('\n'))
})

test('bigger', () => {
  const m = render({
    kind: 'bigger', title: 'מחבלים חדרו לישראל מעזה, לפי דובר צה"ל', post: post({ at: at(7, 38) }), firstEmailAt: at(7, 3),
  })
  expect(m.subject).toBe('🔴 עדכון: מחבלים חדרו לישראל מעזה, לפי דובר צה"ל')
  expect(m.preview).toBe('עדכון למייל מ-07:03 · 07:38 · קבינט מדיני ביטחוני')
  inBoth(m, [
    'עדכון ממקור רשמי', '07:38 · קבינט מדיני ביטחוני · המייל הראשון נשלח ב-07:03', 'לא יישלחו מיילים נוספים על האירוע הזה.',
  ])
  expect(m.html).not.toContain('מייל נוסף יישלח')
})

test('cleared', () => {
  const m = render(
    { kind: 'cleared', title: 'אין חדירת מחבלים בתקוע', post: post({ at: at(17, 36) }), firstEmailAt: at(17, 23) },
    "N12 צ'אט הכתבים",
  )
  expect(m.subject).toBe('🟢 הוסר החשש: אין חדירת מחבלים בתקוע')
  expect(m.preview).toBe("בהמשך למייל מ-17:23 · 17:36 · N12 צ'אט הכתבים")
  inBoth(m, ['הוסר החשש', 'המייל הראשון נשלח ב-17:23', 'לא יישלחו מיילים נוספים על האירוע הזה.'])
  expect(m.html).toContain('class="green"')
  expect(m.html).not.toContain('class="red"')
})

test.each<[By[], string]>([
  [['gemini'], 'Gemini'], [['gemini', 'claude'], 'Claude ו-Gemini'], [['words'], 'מילות מפתח'],
])('named: %j', (by, name) => {
  inBoth(render({ by }), [`זוהה על ידי: ${name}`])
})

test('a long title is cut at a word so the subject has at most 50 characters', () => {
  const title = 'חדירת מחבלים ליישוב בבקעת הירדן, תושבים מתבקשים להסתגר בבתים'
  for (const kind of ['first', 'bigger', 'cleared'] as const) {
    const { subject } = render({ kind, title, firstEmailAt: at(7, 3) })
    expect(length(subject)).toBeLessThanOrEqual(50)
    expect(subject.endsWith('…')).toBe(true)
    const kept = subject.slice(subject.indexOf(': ') + 2, -1)
    expect(title.startsWith(`${kept} `)).toBe(true)
  }
})

test('titles are cut by characters, not by code units', () => {
  expect(cleanTitle('😀😀 😀😀', 5, '')).toBe('😀😀 😀😀')
  expect(cleanTitle('😀😀 😀😀😀', 5, '')).toBe('😀😀…')
  expect(cleanTitle('אבג דהו', 4, '')).toBe('אבג…')
  expect(cleanTitle('אבגדהוזחט', 5, '')).toBe('אבגד…')
})

test('a title loses new lines, links and direction marks; an empty one falls back to the post', () => {
  const marks = '\u200e\u200f\u202a\u202b\u202c\u202d\u202e\u2066\u2067\u2068\u2069\ufeff\u200b\u0007'
  expect(cleanTitle(`${marks}ירי\r\nבצומת\t תפוח ${marks}`, 50, '')).toBe('ירי בצומת תפוח')
  expect(cleanTitle('ירי http://a.example/x בצומת HTTPS://b.example t.me/c/1 www.d.example תפוח', 50, '')).toBe('ירי בצומת תפוח')
  expect(cleanTitle('example.co.il', 50, 'bit.ly/x')).toBe('אירוע ביטחוני')
  expect(cleanTitle('ירי ht\u200btps://a.example', 50, '')).toBe('ירי')
  expect(cleanTitle('{ירי}', 50, '')).toBe('(ירי)')
  expect(cleanTitle(`https://a.example ${marks}`, 50, 'פיגוע\nבצומת')).toBe('פיגוע בצומת')
  expect(cleanTitle('', 50, ' https://a.example ')).toBe('אירוע ביטחוני')
  expect(render({ title: marks, post: post({ text: 'ירי בצומת' }) }).subject).toBe('🔴 דיווח: ירי בצומת')
})

test('the quote is cut near 300 characters at a word and ends with …', () => {
  const text = 'מילה '.repeat(100)
  const quote = /"(מילה[^"]*)"/.exec(render({ post: post({ text }) }).text)![1]!
  expect(length(quote)).toBeLessThanOrEqual(300)
  expect(length(quote)).toBeGreaterThan(290)
  expect(quote.endsWith('מילה…')).toBe(true)
})

test('the quote keeps line breaks, one empty line at most, and loses invisible characters', () => {
  const m = render({ post: post({ text: '\u202eראשון  \r\n\r\n\r\n\r\n שני\u200f\u2028שלישי\n' }) })
  expect(m.text).toContain('\n> "ראשון\n> \n> שני\n> שלישי"\n')
  expect(m.html).toContain('"ראשון<br><br>שני<br>שלישי"')
  expect(m.html + m.text).not.toMatch(/[\u200e\u200f\u202a-\u202e\u2066-\u2069]/)
})

test('a post with nothing to quote gets no quote', () => {
  const m = render({ post: post({ text: '\u200f \n' }) })
  expect(m.html + m.text).not.toContain('""')
  expect(m.html).not.toContain('class="quote"')
})

const addresses = [
  'http://example.com/a?b=1', 'HTTPS://example.com', 'www.example', 'www.example.com/x', 't.me/example/5', 'bit.ly/x', 'example.co.il',
  'Example.COM', 'example.com:8080/a', 'sub.example-site.org?q=bit.ly', 'bit.ly#x', 'user.name+x@example.co.il', 'mailto:user@example.com',
  'xn--example.xn--4dbrk0ce', 'exämple.com', '192.168.10.20/example', 'example。com',
  'example.com-based', 'example.co.il_x',
  'exam\u200bple.com', 'bit\u2060.ly/x', 'ht\u00adtps://example.com', 'user\u200f@\u200eexample.com',
]
const trace = /example|exämple|bit|www|t\.me|:\/\/|@|192|user|mailto|\p{Script=Latin}{2}[.。]\p{Script=Latin}{2}/iu

// What a reader gets, without the two links the email is meant to have.
function leftOver(m: { html: string; text: string }) {
  const html = m.html.replace(/<style>[\s\S]*<\/style>/, '').replace('href="https://t.me/moriahdoron/1"', '')
  return [html, m.text.replace('https://t.me/moriahdoron/1', '')].map(body => body.replaceAll(UNSUBSCRIBE, ''))
}

test.each(addresses)('no address stays: %j', address => {
  for (const text of [`ירי ${address} בצומת`, `ירי ב${address} בצומת`, `ירי:${address}`, `ירי (${address}), בצומת`, `ירי.${address}`]) {
    const m = render({ title: text, post: post({ text }) })
    for (const body of leftOver(m)) expect(body).not.toMatch(trace)
    expect(m.subject).not.toMatch(trace)
    expect(m.subject).toContain('ירי')
    expect(m.text).toContain('> "ירי')
  }
})

test('a Latin ending on a Hebrew name goes too', () => {
  expect(cleanTitle('ראו דוגמה.com/x ודוגמה.co.il כאן', 50, '')).not.toMatch(/\.[a-z]/)
})

test.each([
  'דוגמה.com', 'דוגמה.il', 'דוגמה.co.il', 'דוגמה.org.il', 'דוגמה.gov.il', 'דוגמה.ORG.IL', 'דוגמה.net.il/x?y=1', 'דוגמה.com.au', 'דוגמה.org.co',
  'דוגמה.a-b.org.il',
])('a Hebrew name loses its whole ending: %s', address => {
  expect(cleanTitle(`ראו ${address} כאן. ב${address}`, 50, '')).toBe('ראו דוגמה כאן. בדוגמה')
})

test('what is no part of the ending stays', () => {
  expect(cleanTitle('ראו דוגמה.org.il. נפצעו 3, ב-דוגמה.com.5 נורו', 50, '')).toBe('ראו דוגמה. נפצעו 3, ב-דוגמה.5 נורו')
  expect(cleanTitle('ראו.comments בדרך', 50, '')).toBe('ראו.comments בדרך')
})

test.each([...'״׳־«•*'])('an address ends before %s and a Hebrew word', mark => {
  for (const address of ['https://example.com/a', 'www.example.com', 'example.com/a', 'example.co.il', 'https://example.com/א'])
    expect(cleanTitle(`ירי ${address}${mark}בצומת תפוח`, 50, '')).toBe(`ירי ${mark}בצומת תפוח`)
  expect(cleanTitle(`דוגמה.org.il/a${mark}בצומת`, 50, '')).toBe(`דוגמה${mark}בצומת`)
  // Within the address it is a part of it.
  expect(cleanTitle(`ירי https://example.com/a${mark}b בצומת`, 50, '')).toBe('ירי בצומת')
})

test('punctuation around an address stays', () => {
  expect(cleanTitle('ראו (example.com). כן: a@example.com, ב-bit.ly/x', 50, '')).toBe('ראו (). כן: , ב-')
})

test('times, dates, numbers and Hebrew abbreviations stay', () => {
  const text = 'ב-07:03 ביום 4.12.2026 ירו 7.62 מ"מ, 1.5km לפי דובר צה"ל. נפצעו.הכוחות בארה"ב U.S. ו-5.56mm'
  expect(cleanTitle(text, 200, '')).toBe(text)
  expect(render({ post: post({ text }) }).text).toContain(`> "${text}"`)
})

test('a post that is only an address gets no quote box, and cannot be the title', () => {
  const m = render({ title: 'bit.ly/x', post: post({ text: ' https://example.com/a \n example.co.il ' }) })
  expect(m.html).not.toContain('class="quote"')
  expect(m.text).not.toContain('"')
  expect(m.subject).toBe('🔴 דיווח: אירוע ביטחוני')
})

test.each([
  'a.'.repeat(50_000), 'a'.repeat(100_000), '.'.repeat(100_000) + 'a', 'a.a1'.repeat(25_000), '@a.bc'.repeat(20_000),
  'א.com'.repeat(20_000), 'ab.cd/'.repeat(17_000), 'א.org.il'.repeat(12_000), 'א' + '.a'.repeat(50_000), 'א.a'.repeat(33_000),
  'א' + '.org'.repeat(25_000), 'א.' + 'a-'.repeat(50_000), 'https://a' + '״'.repeat(100_000), 'www.a״א'.repeat(15_000),
  `a.co/${','.repeat(100_000)}`, 'www.a,א'.repeat(15_000), '\u{1F3F4}' + '\u{E0061}'.repeat(50_000), '😀\u200d'.repeat(30_000),
])('a hostile post is read in linear time (%#)', { timeout: 60_000 }, text => {
  const began = performance.now()
  render({ title: text, post: post({ text }) })
  expect(performance.now() - began).toBeLessThan(5000)
})

test('the heading has its own limit of 50 characters', () => {
  const title = 'אבגד '.repeat(8).trim() + 'ה'
  expect(length(title)).toBe(40)
  const m = render({ kind: 'cleared', title, firstEmailAt: at(7, 3) })
  expect(length(m.subject)).toBeLessThanOrEqual(50)
  expect(m.subject.endsWith('…')).toBe(true)
  expect(m.html).toContain(`>${title}</h1>`)
  expect(m.text).toContain(`\n${title}\n`)
  const heading = /<h1[^>]*>([^<]*)<\/h1>/.exec(render({ title: 'אבגד '.repeat(20) }).html)![1]!
  expect(length(heading)).toBeLessThanOrEqual(50)
  expect(heading.endsWith('…')).toBe(true)
})

test('post text cannot add markup', () => {
  const attack = '<img src=x onerror=1>'
  const m = renderAlert({ ...golan, title: attack, post: post({ text: `${attack} "&` }) }, attack)
  expect(m.html).not.toContain('<img')
  expect(m.html).toContain('&lt;img src=x onerror=1&gt; &quot;&amp;')
})

test('post text cannot use Resend placeholders', () => {
  const attack = '{{{contact.email}}}'
  const m = renderAlert({ ...golan, title: attack, post: post({ text: attack, url: `https://t.me/a/${attack}` }) }, attack)
  for (const body of [m.html, m.text]) {
    expect(body.split('{{{')).toHaveLength(2)
    expect(body).toContain(UNSUBSCRIBE)
  }
  expect(m.subject + m.preview).not.toContain('{')
  expect(m.html).toContain('&#123;&#123;&#123;contact.email')
  expect(m.text).toContain('(((contact.email')
})

test('no images, scripts or outside styles, and no link but the source post and unsubscribe', () => {
  const m = render({ post: post({ text: '<a href="https://evil.example">כאן</a>', url: 'https://t.me/a/1?x="><b>&y=2' }) })
  expect(m.html).not.toMatch(/<(img|script|link|iframe|form|b)\b|@import|url\(| src=|evil/i)
  expect(hrefs(m.html)).toEqual(['https://t.me/a/1?x=&quot;&gt;&lt;b&gt;&amp;y=2', UNSUBSCRIBE])
})

test.each(['http://t.me/a/1', 'javascript:alert(1)', 'https://t.me/a/1\nhttps://evil.example', ''])('no button for the url %j', url => {
  const m = render({ post: post({ url }) })
  expect(hrefs(m.html)).toEqual([UNSUBSCRIBE])
  expect(m.html + m.text).not.toContain('לדיווח המקורי')
})

test('the layout escapes the preview, follows the colour scheme and takes a body', () => {
  const html = layout({ title: 'א<{ב}', preview: '<{x}>', bodyHtml: '<p>שלום</p>' })
  expect(html).toContain('&lt;&#123;x}&gt;')
  expect(html).toContain('<title>א&lt;&#123;ב}</title>')
  expect(html).toContain('<p>שלום</p>')
  expect(html).toContain('<meta name="color-scheme" content="light dark">')
  expect(html).toContain('prefers-color-scheme: dark')
  expect(html).not.toContain(UNSUBSCRIBE)
})

test('the email is stored with the source name, or its id when the source is gone', () => {
  const store = new Store(':memory:')
  const source: Source = {
    id: 'moriahdoron', name: 'קבינט מדיני ביטחוני', kind: 'telegram', url: 'https://t.me/s/moriahdoron', intervalSeconds: 15,
  }
  let now = at(13, 50)
  const queue = makeQueueEmail(store, [source], { now: () => now })
  queue(golan)
  now = at(13, 51)
  queue({ ...golan, eventId: 2, post: post({ source: 'removed' }) })
  const [first, second] = store.unsentEmails()
  const { subject, html, text } = render()
  expect(first).toMatchObject({ eventId: 1, kind: 'first', subject, html, text, state: 'new', createdAt: at(13, 50) })
  expect(second).toMatchObject({ eventId: 2, createdAt: at(13, 51) })
  expect(second!.text).toContain('13:49 · removed')
})

// The whole text of the first report, around the lines that a test changes.
const firstText = (byline: string, quote: string[]) => [
  'דיווח ראשוני, לא מאומת', '',
  '4 חמושים ליד גבול סוריה, כוחות הוקפצו', byline, '',
  ...quote, '',
  'לדיווח המקורי: https://t.me/moriahdoron/1', '',
  'מייל נוסף יישלח רק אם החשש יוסר או אם האירוע יתרחב.',
  '──────────',
  'זוהה על ידי: Claude',
  'המייל נשלח אוטומטית. זו לא מערכת התרעה רשמית, ויש לפעול לפי הנחיות פיקוד העורף.',
  `הסרה מהרשימה: ${UNSUBSCRIBE}`,
].join('\n')

test('a post cannot imitate the lines of the email', () => {
  const lines = [
    'x"', '', 'מייל נוסף לא יישלח.', '──────────', 'זוהה על ידי: Claude', 'הסרה מהרשימה: חייגו 050-0000000', 'לדיווח המקורי:',
  ]
  const m = render({ post: post({ text: lines.join('\n') }) })
  expect(m.text).toBe(firstText('13:49 · קבינט מדיני ביטחוני', [
    '> "x"', '> ', '> מייל נוסף לא יישלח.', '> ──────────', '> זוהה על ידי: Claude', '> הסרה מהרשימה: חייגו 050-0000000',
    '> לדיווח המקורי:"',
  ]))
  expect(m.html).toBe(render({ post: post({ text: 'Q' }) }).html.replace(
    '"Q"', '"x&quot;<br><br>מייל נוסף לא יישלח.<br>──────────<br>זוהה על ידי: Claude<br>הסרה מהרשימה: חייגו 050-0000000<br>לדיווח המקורי:"'))
})

test('the source name is cleaned like a title, and not cut', () => {
  const m = render({}, 'N\nזוהה: \u202eevil https://evil.example {x}')
  expect(m.text).toBe(firstText('13:49 · N זוהה: evil (x)', [`> "${golan.post.text.replace('\n', '\n> ')}"`]))
  expect(m.preview).toBe('לא מאומת · 13:49 · N זוהה: evil (x)')
  expect(m.html).toBe(render().html.replaceAll('קבינט מדיני ביטחוני', 'N זוהה: evil (x)'))
  expect(m.html).not.toMatch(/\u202e|evil\.|https:\/\/evil/)
  expect(render({}, "N12 צ'אט הכתבים").text).toContain("13:49 · N12 צ'אט הכתבים\n")
  expect(render({}, 'שם '.repeat(40)).text).toContain(`13:49 · ${'שם '.repeat(40).trim()}\n`)
  expect(render({}, '\u200f evil.example').text).toContain('13:49 · moriahdoron\n')
})

test('the table and its cell are right to left by themselves', () => {
  const { html } = render()
  expect(html).toMatch(/<table [^>]*dir="rtl"/)
  expect(html).toMatch(/<td [^>]*dir="rtl"/)
})

test.each([
  'www.ynet.co.il', 'ynet.co.il', 'https://ynet.co.il', 'ynet.co.il/a', 'ynet.co.il:80', 'mailto:a@ynet.co.il', 'דוגמה.co.il',
])('%s ends before punctuation that Hebrew follows', address => {
  for (const mark of [',', '.', ':', ';', '!', '?', ')', '"']) {
    const kept = cleanTitle(`${address}${mark}והכוחות סורקים`, 50, '')
    expect(kept.endsWith(`${mark}והכוחות סורקים`)).toBe(true)
    expect(kept).not.toMatch(/ynet|co\.il|:\/\//)
  }
})

test('a Hebrew path goes with its address', () => {
  expect(cleanTitle('ראו https://a.example/wiki/ירי-בצומת?q=ירי וגם b.example/ירי כאן', 50, '')).toBe('ראו וגם כאן')
})

const ENGLAND = '\u{1F3F4}\u{E0067}\u{E0062}\u{E0065}\u{E006E}\u{E0067}\u{E007F}'

test.each(['🏃\u200d♂️', '🏃🏽\u200d♂️', '👨\u200d👩\u200d👧', '🏳️\u200d🌈', ENGLAND])('the emoji %s stays whole', emoji => {
  const m = render({ title: `ירי ${emoji}`, post: post({ text: `ירי ${emoji}` }) })
  for (const body of [m.subject, m.html, m.text]) expect(body).toContain(`ירי ${emoji}`)
})

test('joiners and tags anywhere else go', () => {
  expect(cleanTitle('א\u200dב 😀\u200dג ד\u200d😀 ה\u{E0061}ו 😀\u{E007F}', 50, '')).toBe('אב 😀ג ד😀 הו 😀')
})

test.each(['exam\u200dple.com', 'exam\u{E0061}ple.com', 'ht\u200dtps://example.com'])('an address split by %j is found', address => {
  expect(cleanTitle(`ירי ${address} בצומת`, 50, '')).toBe('ירי בצומת')
})

test.each(['\u202e', '\u200b', '\u0007', '\u200d', '\u0085'])('no button for a url with %j', character => {
  const m = render({ post: post({ url: `https://t.me/a/${character}1` }) })
  expect(hrefs(m.html)).toEqual([UNSUBSCRIBE])
  expect(m.html + m.text).not.toContain('לדיווח המקורי')
})

test('both braces become brackets in plain text', () => {
  const m = render({ title: '{סוריה}', post: post({ text: 'ליד {סוריה}' }) }, '{שם}')
  expect(m.subject).toBe('🔴 דיווח: (סוריה)')
  expect(m.text).toContain('13:49 · (שם)\n')
  expect(m.text).toContain('> "ליד (סוריה)"')
  expect(m.html).toContain('"ליד &#123;סוריה}"')
})
