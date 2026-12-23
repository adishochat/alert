import { readFileSync } from 'node:fs'

export interface Source { id: string; name: string; kind: 'telegram' | 'rss'; url: string; intervalSeconds: number; cut?: string[] }

// Two sources with one name are one channel, such as its Telegram and its site.
export const nameOf = (sources: Source[], id: string) => sources.find(source => source.id === id)?.name ?? id

const isText = (value: unknown) => typeof value === 'string' && value !== ''
const isHttps = (value: unknown) => typeof value === 'string' && value.startsWith('https://') && URL.canParse(value)

export function readSources(path: string): Source[] {
  const list: unknown = JSON.parse(readFileSync(path, 'utf8'))
  if (!Array.isArray(list)) throw new Error('The sources file must hold a list')
  const seen = new Set<string>()
  return list.map((entry, index) => {
    const source = (entry ?? {}) as Source
    const fail = (problem: string): never => {
      throw new Error(`Source ${isText(source.id) ? source.id : `#${index + 1}`}: ${problem}`)
    }
    if (!isText(source.id)) fail('id is missing or empty')
    if (seen.has(source.id)) fail('id is used twice')
    seen.add(source.id)
    if (!isText(source.name)) fail('name is missing or empty')
    if (source.kind !== 'telegram' && source.kind !== 'rss') fail('kind must be telegram or rss')
    if (!isHttps(source.url)) fail('url must be an https address')
    if (!(Number.isFinite(source.intervalSeconds) && source.intervalSeconds > 0)) fail('intervalSeconds must be a number above 0')
    if (source.cut !== undefined && !(Array.isArray(source.cut) && source.cut.every(isText))) fail('cut must be a list of non-empty strings')
    return source
  })
}
