import { once } from 'node:events'
import { request, type Server } from 'node:http'
import { connect, type AddressInfo } from 'node:net'
import { afterEach, expect, test, vi } from 'vitest'
import { makeServer, type Route } from '../src/server.ts'

const hung: Route = { method: 'GET', path: '/hang', handle: () => new Promise(() => {}) }
const ok: Route = {
  method: 'GET', path: '/ok',
  handle: async (_req, res) => { res.end('yes') },
}
const breaks: Route = {
  method: 'GET', path: '/breaks',
  handle: async () => { throw new Error('secret detail in /srv/somewhere') },
}

let server: Server
afterEach(() => {
  vi.useRealTimers()
  server.closeAllConnections()
  server.close()
})

async function start(): Promise<number> {
  server = makeServer([ok, breaks, hung])
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  return (server.address() as AddressInfo).port
}

function ask(port: number, path: string, method = 'GET', body?: string) {
  return new Promise<{ status: number; headers: Record<string, unknown>; body: string }>((resolve, reject) => {
    const sent = request({ host: '127.0.0.1', port, path, method, agent: false }, res => {
      let text = ''
      res.setEncoding('utf8').on('data', chunk => { text += chunk })
      res.on('end', () => resolve({ status: res.statusCode!, headers: res.headers, body: text }))
    })
    sent.on('error', reject)
    sent.end(body)
  })
}

test('a route answers, also with a query and to HEAD', async () => {
  const port = await start()
  expect(await ask(port, '/ok?x=1')).toMatchObject({ status: 200, body: 'yes' })
  expect(await ask(port, '/ok', 'HEAD')).toMatchObject({ status: 200, body: '' })
})

test('an unknown path is 404 and a wrong method 405', async () => {
  const port = await start()
  expect((await ask(port, '/nothing')).status).toBe(404)
  expect((await ask(port, '//ok')).status).toBe(404)
  const wrong = await ask(port, '/ok', 'POST', 'a body')
  expect(wrong.status).toBe(405)
  expect(wrong.headers.allow).toBe('GET, HEAD')
})

test('a handler that throws gives 500 without details', async () => {
  const port = await start()
  const answer = await ask(port, '/breaks')
  expect(answer.status).toBe(500)
  expect(answer.body).not.toMatch(/secret|detail|srv|at /)
})

test('no header says what the program is built with', async () => {
  const port = await start()
  const { headers } = await ask(port, '/ok')
  expect(Object.keys(headers).filter(name => /server|powered/i.test(name))).toEqual([])
})

test('a request that takes longer than 10 seconds is dropped', async () => {
  vi.useFakeTimers()
  const port = await start()
  const socket = connect(port, '127.0.0.1')
  await once(socket, 'connect')
  const arrived = once(server, 'request')
  socket.write('GET /hang HTTP/1.1\r\nHost: x\r\n\r\n')
  await arrived
  const closed = once(socket, 'close')
  socket.resume()
  await vi.advanceTimersByTimeAsync(10_000)
  await closed
  expect(server.requestTimeout).toBe(10_000)
  expect(server.headersTimeout).toBe(10_000)
})
