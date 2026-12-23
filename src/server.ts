// The web server: a few routes. A request's body is read only by a route that wants one.
import http, { type IncomingMessage, type ServerResponse } from 'node:http'

export interface Route { method: 'GET' | 'POST'; path: string; handle(req: IncomingMessage, res: ServerResponse): Promise<void> }

const REQUEST_LIMIT_MS = 10_000

// `first` sees every request, and returns true if it has answered.
export function makeServer(routes: Route[], first?: (req: IncomingMessage, res: ServerResponse) => boolean): http.Server {
  const options = {
    requestTimeout: REQUEST_LIMIT_MS, headersTimeout: REQUEST_LIMIT_MS, connectionsCheckingInterval: 1000,
  }
  return http.createServer(options, (req, res) => {
    // Node's limits end once a request has arrived; this one covers the answer too.
    const tooLong = setTimeout(() => res.destroy(), REQUEST_LIMIT_MS)
    res.on('close', () => clearTimeout(tooLong))
    // A body may be left unread, so the connection that carries one isn't used again.
    if (req.headers['content-length'] || req.headers['transfer-encoding']) res.shouldKeepAlive = false
    if (!first?.(req, res)) void answer(routes, req, res)
  })
}

async function answer(routes: Route[], req: IncomingMessage, res: ServerResponse): Promise<void> {
  const path = req.url!.split('?')[0]
  const method = req.method === 'HEAD' ? 'GET' : req.method
  const here = routes.filter(route => route.path === path)
  const route = here.find(route => route.method === method)
  if (!route) {
    if (!here.length) return refuse(res, 404)
    res.setHeader('allow', here.flatMap(({ method }) => method === 'GET' ? ['GET', 'HEAD'] : [method]).join(', '))
    return refuse(res, 405)
  }
  try {
    await route.handle(req, res)
  } catch {
    // What went wrong is nobody's business outside.
    if (res.headersSent) res.destroy()
    else refuse(res, 500)
  }
}

function refuse(res: ServerResponse, status: number): void {
  res.writeHead(status, { 'content-type': 'text/plain' }).end(`${http.STATUS_CODES[status]}\n`)
}
