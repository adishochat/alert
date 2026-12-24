// The page's addresses, and the headers that keep it safe.
import { randomBytes } from 'node:crypto'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { isIP } from 'node:net'
import type { Clock } from '../clock.ts'
import type { HealthAnswer } from '../health.ts'
import type { Route } from '../server.ts'
import type { Settings } from '../settings.ts'
import { cleanEmail, type Signup } from '../signup.ts'
import { nameOf, type Source } from '../sources.ts'
import type { Alert, Store } from '../store.ts'
import { ALERTS_SHOWN, lastAlerts, renderPage, type PageState, type Version } from './page.ts'
import type { CheckPerson } from './turnstile.ts'

const BODY_LIMIT = 4096
const ALREADY = '/already-subscribed'
const STATUS: Record<Version, number> = { form: 200, sent: 200, already: 200, confirm: 200, ok: 200, full: 200, busy: 200, badLink: 404, tryAgain: 503, accessibility: 200 }

interface Deps {
  settings: Settings; signup: Pick<Signup, 'request' | 'linkIsGood' | 'confirm'>; isFull: () => Promise<boolean>
  health: () => HealthAnswer; checkPerson: CheckPerson; clock: Clock; sources: Source[]; store: Pick<Store, 'lastAlerts'>
}

export function webRoutes({ settings, signup, isFull, health, checkPerson, clock, sources, store }: Deps): Route[] {
  function alerts(): Alert[] {
    let sent: Alert[] = []
    try {
      sent = store.lastAlerts(ALERTS_SHOWN).map(alert => ({ ...alert, source: nameOf(sources, alert.source) }))
    } catch {
      // The page is worth more than its list.
    }
    return lastAlerts(sent)
  }

  function show(res: ServerResponse, version: Version, more: Pick<PageState, 'error' | 'email' | 'token'> = {}, status = STATUS[version]): void {
    const nonce = randomBytes(16).toString('base64')
    const { healthy, lastReadAt } = health()
    const html = renderPage({ version, healthy, lastReadAt, siteKey: settings.turnstileSiteKey, contact: settings.accessibilityEmail, nonce, alerts: version === 'form' ? alerts() : [], ...more })
    const cloudflare = version === 'form' ? ' https://challenges.cloudflare.com' : ''
    res.writeHead(status, {
      'content-type': 'text/html; charset=utf-8',
      // Without no-transform, Cloudflare's proxy hides the email address on the page behind a script that the policy blocks.
      'cache-control': 'no-store, no-transform',
      'content-security-policy': [
        "default-src 'none'", `script-src 'nonce-${nonce}'${cloudflare}`, `style-src 'nonce-${nonce}'`, "connect-src 'self'", 'img-src data:',
        `frame-src${cloudflare || " 'none'"}`, "form-action 'self'", "base-uri 'none'", "frame-ancestors 'none'",
      ].join('; '),
      // The address of a confirmation holds its token. Cloudflare's check may want to know which site it's on.
      'referrer-policy': version === 'form' ? 'strict-origin' : 'no-referrer',
      'x-content-type-options': 'nosniff',
    }).end(html)
  }

  return [
    {
      method: 'GET', path: '/',
      async handle(_req, res) {
        if (!settings.signupOpen) return show(res, 'busy')
        show(res, await isFull() ? 'full' : 'form')
      },
    },
    {
      method: 'POST', path: '/subscribe',
      async handle(req, res) {
        const body = await readForm(req, res)
        if (!body) return
        if (!settings.signupOpen) return show(res, 'busy')
        const typed = body.get('email') ?? ''
        const email = cleanEmail(typed)
        if (!email) return show(res, 'form', { error: 'address', email: typed }, 400)
        if (!await checkPerson(body.get('cf-turnstile-response') ?? '', ipOf(req, settings.clientIpHeader)))
          return show(res, 'form', { error: 'person', email: typed }, 403)
        const answer = await signup.request(email)
        if (answer === 'already') return void res.writeHead(303, { location: ALREADY, 'cache-control': 'no-store' }).end()
        show(res, answer)
      },
    },
    // Holds no address, so whoever opens it by itself learns nothing.
    { method: 'GET', path: ALREADY, handle: async (_req, res) => show(res, 'already') },
    {
      method: 'GET', path: '/confirm',
      async handle(req, res) {
        const token = new URLSearchParams(req.url!.split('?')[1] ?? '').get('t') ?? ''
        if (signup.linkIsGood(token)) show(res, 'confirm', { token })
        else show(res, 'badLink')
      },
    },
    {
      method: 'POST', path: '/confirm',
      async handle(req, res) {
        const body = await readForm(req, res)
        if (body) show(res, await signup.confirm(body.get('t') ?? ''))
      },
    },
    { method: 'GET', path: '/accessibility', handle: async (_req, res) => show(res, 'accessibility') },
    {
      method: 'GET', path: '/status.json',
      async handle(_req, res) {
        const { healthy, lastReadAt } = health()
        const lastReadSecondsAgo = lastReadAt === null ? null : Math.max(0, Math.round((clock.now() - lastReadAt) / 1000))
        res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' })
          .end(JSON.stringify({ healthy, lastReadSecondsAgo }))
      },
    },
  ]
}

// Answers every request to a host that only forwards. False if this one isn't.
export function makeRedirect({ redirectHosts, publicUrl }: Pick<Settings, 'redirectHosts' | 'publicUrl'>) {
  return (req: IncomingMessage, res: ServerResponse): boolean => {
    const host = (req.headers.host ?? '').toLowerCase().replace(/:\d+$/, '')
    if (!publicUrl || !redirectHosts.includes(host)) return false
    res.writeHead(301, { location: publicUrl + (req.url!.startsWith('/') ? req.url : '/') }).end()
    return true
  }
}

// The fields of a form, or undefined once a refusal has been sent.
async function readForm(req: IncomingMessage, res: ServerResponse): Promise<URLSearchParams | undefined> {
  const pieces: Buffer[] = []
  let length = 0
  for await (const piece of req.iterator({ destroyOnReturn: false }) as AsyncIterable<Buffer>) {
    length += piece.length
    if (length > BODY_LIMIT) {
      res.writeHead(413, { 'content-type': 'text/plain', connection: 'close' }).end('Content Too Large\n')
      return undefined
    }
    pieces.push(piece)
  }
  return new URLSearchParams(Buffer.concat(pieces).toString('utf8'))
}

// The visitor's address. A header is believed only if the settings name it, as anyone can send one.
function ipOf(req: IncomingMessage, header: string): string {
  const named = header ? req.headers[header] : undefined
  const value = typeof named === 'string' ? named.trim() : ''
  return isIP(value) ? value : req.socket.remoteAddress ?? ''
}
