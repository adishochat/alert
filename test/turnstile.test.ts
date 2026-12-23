import { afterEach, expect, test, vi } from 'vitest'
import { makeTurnstile } from '../src/web/turnstile.ts'

afterEach(() => { vi.useRealTimers() })
const answering = (body: unknown, status = 200) => (async () => new Response(JSON.stringify(body), { status })) as typeof fetch

test('asks Cloudflare with the secret, the token and the IP', async () => {
  const calls: [string, RequestInit][] = []
  const check = makeTurnstile('secret', (async (url: string, init: RequestInit) => {
    calls.push([url, init])
    return new Response('{"success":true}')
  }) as typeof fetch)
  expect(await check('token', '192.0.2.1')).toBe(true)
  expect(calls[0]![0]).toBe('https://challenges.cloudflare.com/turnstile/v0/siteverify')
  expect(String(calls[0]![1].body)).toBe('secret=secret&response=token&remoteip=192.0.2.1')
})

test.each([
  ['a refusal', answering({ success: false })], ['a strange answer', answering({ success: 'true' })], ['null', answering(null)],
  ['HTTP 500', answering({ success: true }, 500)], ['no JSON', (async () => new Response('<html>')) as typeof fetch],
  ['no connection', (async () => { throw new Error('x') }) as typeof fetch],
])('%s → false', async (_name, reply) => {
  expect(await makeTurnstile('secret', reply)('token', '')).toBe(false)
})

test('no token → false, without a call', async () => {
  const reply = vi.fn(answering({ success: true }))
  expect(await makeTurnstile('secret', reply)('', '')).toBe(false)
  expect(reply).not.toHaveBeenCalled()
})

test('no answer within 5 s → false', async () => {
  vi.useFakeTimers()
  const answer = makeTurnstile('secret', () => new Promise(() => {}))('token', '')
  await vi.advanceTimersByTimeAsync(5000)
  expect(await answer).toBe(false)
})
