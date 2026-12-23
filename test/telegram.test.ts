import { expect, test } from 'vitest'
import { cutText, escapeHtml, plainText } from '../src/html.ts'
import { parseTelegram } from '../src/telegram.ts'

// Made-up posts in the markup of t.me/s pages.
const message = (id: number, time: string, body: string, channel = 'x') => `
<div class="tgme_widget_message_wrap js-widget_message_wrap"><div class="tgme_widget_message text_not_supported_wrap js-widget_message" data-post="${channel}/${id}">
  <div class="tgme_widget_message_bubble">
    <div class="tgme_widget_message_author accent_color"><a class="tgme_widget_message_owner_name" href="https://t.me/${channel}"><span dir="auto">שם הערוץ</span></a></div>
    ${body}
    <div class="tgme_widget_message_footer compact js-message_footer">
      <span class="tgme_widget_message_views">224</span><a class="tgme_widget_message_date" href="https://t.me/${channel}/${id}"><time datetime="${time}" class="time">07:08</time></a>
    </div>
  </div>
</div></div>`
const textDiv = (html: string) => `<div class="tgme_widget_message_text js-message_text" dir="auto">${html}</div>`
const video = '<i class="tgme_widget_message_video_thumb"></i><time class="message_video_duration js-message_video_duration">0:06</time>'
const pageOf = (...messages: string[]) => `<!DOCTYPE html><html><body><section>${messages.join('')}</section></body></html>`

const time = '2026-12-22T07:08:25+00:00'
const page = pageOf(message(101, time, video + textDiv('<b>שורה ראשונה</b><br/>שורה &quot;שנייה&quot;')))

test('reads id, time, text and link', () => {
  expect(parseTelegram('x', page).posts).toEqual([{
    source: 'x', id: '101', at: Date.parse('2026-12-22T07:08:25Z'), text: 'שורה ראשונה\nשורה "שנייה"', url: 'https://t.me/x/101',
  }])
})

test('the link names the channel as the page does, and the post names the source', () => {
  const [post] = parseTelegram('n12', pageOf(message(5, time, textDiv('א'), 'N12chat'))).posts
  expect(post).toMatchObject({ source: 'n12', url: 'https://t.me/N12chat/5' })
})

test('a quoted post is not part of the text', () => {
  const quote = `<a class="tgme_widget_message_reply user-color-default" href="https://t.me/x/90">
    <div class="tgme_widget_message_text js-message_reply_text" dir="auto">ציטוט ישן</div></a>`
  expect(parseTelegram('x', pageOf(message(103, time, quote + textDiv('רק התגובה')))).posts[0]!.text).toBe('רק התגובה')
})

test('nested text divs from an album give the text once', () => {
  const body = textDiv(textDiv('אלבום<br/>שורה') + ' ועוד') + '<div class="tgme_widget_message_reactions">👍 3</div>'
  expect(parseTelegram('x', pageOf(message(104, time, body))).posts.map(p => p.text)).toEqual(['אלבום\nשורה ועוד'])
})

test('a text-less post is not returned, but its id is', () => {
  expect(parseTelegram('x', pageOf(message(102, time, video)))).toEqual({ posts: [], ids: [102], oldestAt: Date.parse(time) })
})

test('ids and the oldest time cover every post on the page', () => {
  const result = parseTelegram('x', pageOf(
    message(7, '2026-12-22T06:00:00+00:00', video),
    message(8, '2026-12-22T06:05:00+00:00', textDiv('א')),
    message(9, '2026-12-22T06:09:00+00:00', textDiv('ב')),
  ))
  expect(result.ids).toEqual([7, 8, 9])
  expect(result.posts.map(p => p.id)).toEqual(['8', '9'])
  expect(result.oldestAt).toBe(Date.parse('2026-12-22T06:00:00Z'))
})

test('a post with no readable time does not borrow another post\'s', () => {
  const broken = message(1, 'bad', textDiv('א'))
  expect(parseTelegram('x', pageOf(broken, message(2, time, textDiv('ב'))))).toMatchObject({ posts: [{ id: '2' }], ids: [1, 2], oldestAt: Date.parse(time) })
})

test('a page with no posts gives an empty result', () => {
  expect(parseTelegram('x', pageOf())).toEqual({ posts: [], ids: [], oldestAt: null })
})

test('cutText drops a channel\'s ending and a quoted older post', () => {
  const cut = ['בתגובה לציוץ של', '🚫 חדשות ישראל']
  expect(cutText('א בתגובה לציוץ של ב', cut)).toBe('א')
  expect(cutText('א\n\n🚫 חדשות ישראל ב בתגובה לציוץ של ג', cut)).toBe('א')
  expect(cutText('בלי סיומת', cut)).toBe('בלי סיומת')
  expect(cutText('בתגובה לציוץ של ב', cut)).toBe('')
  expect(cutText('א', [])).toBe('א')
  expect(cutText('א', undefined)).toBe('א')
})

test('plainText turns breaks and paragraphs into lines and drops other tags', () => {
  expect(plainText('<p>one</p><p>two<br>three<br />four</p> <i style="x"><b>🚫</b></i> <a href="https://e.example/">five</a>'))
    .toBe('one\ntwo\nthree\nfour\n🚫 five')
})

test('plainText collapses spaces and empty lines', () => {
  expect(plainText('  a    b&nbsp;&nbsp;c <br/><br/><br/><br/>   d  ')).toBe('a b c\n\nd')
})

test('plainText decodes entities once and keeps the ones it does not know', () => {
  expect(plainText('&amp;lt; &lt;b&gt; &quot;&apos;&#39;&#33; &#x5D0;&#1488; &rlm;&lrm; &nosuch; &#1114112; a & b'))
    .toBe('&lt; <b> "\'\'! אא \u200f\u200e &nosuch; &#1114112; a & b')
})

test('plainText keeps a surrogate entity as written', () => {
  expect(plainText('&#xD800; &#55296; &#xDFFF; &#xD7FF; &#xE000;')).toBe('&#xD800; &#55296; &#xDFFF; \ud7ff \ue000')
})

test('plainText keeps a bare < that opens no tag', () => {
  expect(plainText('1 < 2 > 0')).toBe('1 < 2 > 0')
})

test('escapeHtml leaves no markup', () => {
  expect(escapeHtml(`<a href="x" title='y'>&</a>`)).toBe('&lt;a href=&quot;x&quot; title=&#39;y&#39;&gt;&amp;&lt;/a&gt;')
})

// Quadratic time would take hours at this size, so the bound can be generous.
const huge = (piece: string) => piece.repeat(Math.ceil(5_000_000 / piece.length))
const post = `<div data-post="x/1"><time datetime="${time}" class="time">`

test('hostile markup at 5 MB is read in linear time', { timeout: 60_000 }, () => {
  const pages = ['<a', '<br ', '</p ', '<div ', '<div class="', '<div class="js-message_text ', '<time datetime="', 'data-post="']
    .map(piece => post + huge(piece))
  pages.push(post + textDiv(huge('<div ')), post + textDiv(huge('<a')), post + textDiv(huge('<br ')), huge(post))
  const began = performance.now()
  for (const page of pages) parseTelegram('x', page)
  for (const piece of ['<a', '<br ', '</p ', '<!', '&a', '\n ']) plainText(huge(piece))
  expect(performance.now() - began).toBeLessThan(30_000)
})
