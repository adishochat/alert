// Reads the public web page of a channel (t.me/s/<channel>). Post text can't forge the markup: the page escapes it.
import { plainText } from './html.ts'
import type { Post } from './store.ts'

export interface TelegramPage { posts: Post[]; ids: number[]; oldestAt: number | null }   // ids include text-less posts

// A quoted post's class is js-message_reply_text, so it doesn't match.
const TEXT_START = /<div\b[^>]*\bclass="[^"]*\bjs-message_text\b[^"]*"[^>]*>/

// An album wraps its text in two nested divs, so the closing tag is found by counting.
function textOf(message: string): string {
  const start = TEXT_START.exec(message)
  if (!start) return ''
  const inner = message.slice(start.index + start[0].length)
  let depth = 1
  for (const tag of inner.matchAll(/<(\/?)div\b[^>]*>/g)) {
    depth += tag[1] ? -1 : 1
    if (!depth) return plainText(inner.slice(0, tag.index))
  }
  return ''
}

export function parseTelegram(source: string, html: string): TelegramPage {
  const page: TelegramPage = { posts: [], ids: [], oldestAt: null }
  const starts = [...html.matchAll(/data-post="(\w+)\/(\d+)"/g)]
  starts.forEach((start, i) => {
    const [, channel, id] = start
    const message = html.slice(start.index, starts[i + 1]?.index)
    page.ids.push(Number(id))
    const at = Date.parse(/<time datetime="([^"]*)" class="time">/.exec(message)?.[1] ?? '')
    if (Number.isNaN(at)) return
    page.oldestAt = Math.min(at, page.oldestAt ?? at)
    const text = textOf(message)
    if (text) page.posts.push({ source, id: id!, at, text, url: `https://t.me/${channel}/${id}` })
  })
  return page
}
