import { expect, test } from 'vitest'
import { HOUR, israelDay } from '../src/clock.ts'

const utc = (text: string) => Date.parse(`${text}Z`)

test.each([
  ['winter', '2026-12-22T12:00', '2026-12-21T22:00', '2026-12-22T22:00'],
  ['summer', '2026-07-01T12:00', '2026-06-30T21:00', '2026-07-01T21:00'],
  ['midnight belongs to the new day', '2026-12-21T22:00', '2026-12-21T22:00', '2026-12-22T22:00'],
  ['the last moment', '2026-12-22T21:59:59.999', '2026-12-21T22:00', '2026-12-22T22:00'],
])('a day in Israel: %s', (_, at, start, end) => {
  expect(israelDay(utc(at))).toEqual({ start: utc(start), end: utc(end) })
})

test.each([
  ['spring, 23 hours', '2026-03-26T22:00', '2026-03-27T21:00'],
  ['autumn, 25 hours', '2026-10-24T21:00', '2026-10-25T22:00'],
])('the day the clock changes: %s', (_, start, end) => {
  for (let at = utc(start); at < utc(end); at += HOUR / 4) expect(israelDay(at)).toEqual({ start: utc(start), end: utc(end) })
  expect(israelDay(utc(start) - 1).end).toBe(utc(start))
  expect(israelDay(utc(end)).start).toBe(utc(end))
})
