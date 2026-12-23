// Reads the two feeds we follow. They are known formats, so this is no general XML reader.
import { plainText } from './html.ts'
import type { Post } from './store.ts'

// Found with indexOf: a lazy pattern searches to the end again from every tag that is never closed.
function* elements(xml: string, name: string) {
  const open = new RegExp(`<${name}\\b[^<>]*>`, 'g')
  const close = `</${name}>`
  for (let tag = open.exec(xml); tag; tag = open.exec(xml)) {
    const from = open.lastIndex
    const to = xml.indexOf(close, from)
    if (to < 0) return
    open.lastIndex = to + close.length
    yield { start: tag.index, end: open.lastIndex, body: xml.slice(from, to) }
  }
}

const first = (xml: string, name: string) => elements(xml, name).next().value

function field(item: string, name: string): string {
  const value = first(item, name)?.body.trim() ?? ''
  return plainText(/^<!\[CDATA\[([\s\S]*)\]\]>$/.exec(value)?.[1] ?? value)
}

export function parseRss(source: string, xml: string): Post[] {
  return [...elements(xml, 'item')].flatMap(({ body }) => {
    // The description holds markup of its own, which must not be read as the item's fields.
    const description = first(body, 'description')
    const item = description ? body.slice(0, description.start) + body.slice(description.end) : body
    const url = field(item, 'link')
    const at = Date.parse(field(item, 'pubDate'))
    const text = field(item, 'title').replace(/ - Reuters$/, '')
    if (!text || Number.isNaN(at) || !/^https:\/\/\S+$/.test(url)) return []
    return [{ source, id: field(item, 'guid') || url, at, text, url }]
  })
}
