import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, expect, test } from 'vitest'
import { readSources } from '../src/sources.ts'

const dir = mkdtempSync(join(tmpdir(), 'alert-sources-'))
afterAll(() => rmSync(dir, { recursive: true, force: true }))

const good = { id: 'a', name: 'A', kind: 'rss', url: 'https://a.example/feed', intervalSeconds: 30 }
function read(content: unknown) {
  const path = join(dir, 'sources.json')
  writeFileSync(path, JSON.stringify(content))
  return readSources(path)
}

test('the ten real sources load, and a repeated id is refused', () => {
  const sources = readSources('config/sources.json')
  expect(sources.map(s => s.id)).toEqual(['lelotsenzura', 'hallelbittonrosen', 'moriahdoron', 'israel1', 'newsil', 'N12chat',
    'ynetalerts', 'abualiexpress', 'ynet-site', 'reuters'])
  expect(() => read([...sources, sources[0]])).toThrow('Source lelotsenzura: id is used twice')
})

test('a source with every field right loads', () => {
  expect(read([{ ...good, cut: ['x'] }])).toEqual([{ ...good, cut: ['x'] }])
})

test.each([
  ['id', ''], ['id', undefined], ['name', ''], ['name', undefined], ['kind', 'atom'], ['url', 'http://a.example/'], ['url', 'https://'],
  ['url', undefined], ['intervalSeconds', 0], ['intervalSeconds', -5], ['intervalSeconds', '15'], ['cut', 'x'], ['cut', ['']], ['cut', [3]],
])('refuses %s = %j and names the source and the field', (field, value) => {
  const name = field === 'id' ? '#1' : 'a'
  expect(() => read([{ ...good, [field]: value }])).toThrow(`Source ${name}: ${field} `)
})

test('refuses a file that is not a list of sources', () => {
  expect(() => read({})).toThrow('list')
  expect(() => read([null])).toThrow('Source #1: ')
})
