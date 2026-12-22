// Reads the two feeds we follow. They are known formats, so this is no general XML reader.
import { plainText } from './html.ts'
import type { Post } from './store.ts'

function field(item: string, name: string): string {
  const value = new RegExp(`<${name}\\b[^>]*>([\\s\\S]*?)</${name}>`).exec(item)?.[1]?.trim() ?? ''
  return plainText(/^<!\[CDATA\[([\s\S]*)\]\]>$/.exec(value)?.[1] ?? value)
}

export function parseRss(source: string, xml: string): Post[] {
  return [...xml.matchAll(/<item\b[^>]*>([\s\S]*?)<\/item>/g)].flatMap(match => {
    // The description holds markup of its own, which must not be read as the item's fields.
    const item = match[1]!.replace(/<description\b[^>]*>[\s\S]*?<\/description>/, '')
    const url = field(item, 'link')
    const at = Date.parse(field(item, 'pubDate'))
    const text = field(item, 'title').replace(/ - Reuters$/, '')
    if (!text || Number.isNaN(at) || !/^https:\/\/\S+$/.test(url)) return []
    return [{ source, id: field(item, 'guid') || url, at, text, url }]
  })
}
