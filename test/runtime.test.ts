import { DatabaseSync } from 'node:sqlite'
import { expect, test } from 'vitest'

test('node:sqlite works without a flag', () => {
  expect(new DatabaseSync(':memory:').prepare('select 1 as n').get()).toEqual({ n: 1 })
})
