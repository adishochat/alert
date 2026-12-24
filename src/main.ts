// Connects the parts into one program, and runs it.
import { chmodSync, mkdirSync, readFileSync } from 'node:fs'
import type { Server, ServerResponse } from 'node:http'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { makeClaude } from './claude.ts'
import { HOUR, MINUTE, systemClock, type Clock } from './clock.ts'
import { makeQueueEmail } from './email.ts'
import { makeGemini } from './gemini.ts'
import { Health } from './health.ts'
import { readJudgeConfig, type Engine, type JudgeConfig } from './judge.ts'
import { makeLog } from './log.ts'
import { Mailer } from './mailer.ts'
import { fetchText, Reader, type FetchText } from './reader.ts'
import { makeResend, type ContactList, type Resend } from './resend.ts'
import { makeServer } from './server.ts'
import { readSettings, secretsOf, type Settings } from './settings.ts'
import { Signup } from './signup.ts'
import { nameOf, readSources, type Source } from './sources.ts'
import { Store, type EngineName } from './store.ts'
import { Subscribers } from './subscribers.ts'
import { makeRedirect, webRoutes } from './web/routes.ts'
import { makeTurnstile, type CheckPerson } from './web/turnstile.ts'
import { Workers } from './workers.ts'

const DAY = 24 * HOUR
// A stop must end within 5 seconds: what hasn't ended by then is left behind.
const STOP_WITHIN_MS = 4000
const OPEN_REQUESTS_MS = 500
const PING_LIMIT_MS = 10_000
const SURPRISE_AGAIN_MS = 10 * MINUTE
const NAMES = { claude: 'Claude', gemini: 'Gemini' }

type Log = (event: string, fields?: Record<string, unknown>) => void

interface Parts {
  settings: Settings; judge: JudgeConfig; sources: Source[]; clock: Clock; fetchText: FetchText
  engines: Engine[]; resend: Resend | null
  list?: ContactList | null                                // null or left out: joining is only acted out
  checkPerson?: CheckPerson
  log?: Log
  ping?: (url: string) => Promise<void>
}

export function buildService(parts: Parts): { start(): Promise<void>; stop(): Promise<void>; server: Server; store: Store } {
  const { settings, judge, sources, clock, engines, resend } = parts
  const log = parts.log ?? makeLog(secretsOf(settings), clock)
  const store = new Store(settings.dbPath)
  const stopping = new AbortController()
  let closed = false
  const timers: NodeJS.Timeout[] = []

  // The same surprise is logged at most every 10 minutes.
  const toldAt = new Map<string, number>()
  const surprise = (event: string, error: unknown) => {
    const kind = `${event} ${error instanceof Error ? error.message : ''}`
    const now = clock.now(), last = toldAt.get(kind)
    if (last !== undefined && Math.abs(now - last) < SURPRISE_AGAIN_MS) return
    toldAt.set(kind, now)
    log(event, { error })
  }
  // For callbacks: nothing they do may reach the part that calls them.
  const guarded = (event: string, run: () => unknown) => {
    try {
      const result = run()
      if (result instanceof Promise) result.catch(error => surprise(event, error))
    } catch (error) {
      surprise(event, error)
    }
  }

  const queue = makeQueueEmail(store, sources, clock)
  const workers = new Workers({
    store, clock, config: judge, engines, log,
    memory: {
      store, now: () => clock.now(), channelOf: id => nameOf(sources, id),
      queueEmail: request => {
        queue(request)
        // Runs once the event memory's transaction, which is all one piece of work, has been saved.
        queueMicrotask(() => guarded('mailer failing', () => mailer.flush()))
      },
      onCap: () => guarded('notices failing', () => health.notice('email-cap',
        'The cap of 5 alert emails an hour and 10 a day was reached, so an alert email was held back. '
        + 'Run `npm run report` to see what happened.')),
    },
    onCapReached: (engine: EngineName) => guarded('notices failing', () => health.notice(`${engine}-cap`,
      `${NAMES[engine]} reached its daily cap of ${judge[engine].dailyCalls} calls, and stops until midnight in Israel.`)),
  })
  const reader = new Reader({ store, sources, clock, fetchText: parts.fetchText, log, onNew: () => workers.kick() })
  const mailer = new Mailer({
    store, clock, resend, settings, log,
    onRefused: (email, answer) => guarded('notices failing', () => health.alertRefused(email, answer)),
    onFailed: (email, answer) => guarded('notices failing', () => health.alertFailed(email, answer)),
    onSent: email => guarded('notices failing', () => health.alertSent(email)),
  })
  const health = new Health({
    reader, workers, store, settings, clock,
    resend: resend && whileRunning(resend, stopping.signal),
    ping: url => endedByStop((parts.ping ?? ping)(url), stopping.signal),
    log: (event, fields) => { if (!closed) log(event, fields) },
  })

  const running = resend && whileRunning(resend, stopping.signal)
  const subscribers = running && parts.list ? new Subscribers({
    resend: { ...parts.list, contact: running.contact }, segmentId: settings.publicSegmentId, ownerEmail: settings.ownerEmail, clock,
  }) : { isFull: async () => false, has: async () => false, add: async () => {}, tidy: async () => 0 }
  const signup = new Signup({
    store, clock, settings, subscribers,
    // Without Resend the link goes to the log, to try the page on one's own computer.
    resend: running ?? { sendEmail: async ({ subject, text }) => log('confirmation', { subject, text }) },
    notifyOwner: key => guarded('notices failing', () => health.notice(key, key === 'list-full'
      ? 'The Resend account has almost 1,000 contacts, the most its free plan allows, so nobody new can sign up. Those who '
        + 'are on the list go on getting alerts.'
      : 'Today 80 people were sent a link to confirm their address, the most in one day, so sign-up is closed until midnight UTC.')),
    log: (event, fields) => { if (!closed) log(event, fields) },
  })
  const page = settings.publicUrl ? webRoutes({
    settings, signup, isFull: () => subscribers.isFull(), health: () => health.answer(),
    checkPerson: parts.checkPerson ?? makeTurnstile(settings.turnstileSecret), clock, sources, store,
  }) : []
  const tidy = () => guarded('tidying the list failing', () => settings.signupOpen ? subscribers.tidy() : undefined)
  const cleanUp = () => guarded('cleaning up sign-ups failing', () => signup.cleanUp())

  const server = makeServer([
    ...page,
    { method: 'GET', path: '/ready', handle: async (_req, res) => json(res, 200, { ready: true }) },
    {
      method: 'GET', path: '/health',
      async handle(_req, res) {
        const answer = health.answer()
        json(res, answer.healthy ? 200 : 503, answer)
      },
    },
  ], makeRedirect(settings))

  const prune = () => guarded('pruning failing', () => store.prune(clock.now()))
  const everyMinute = () => {
    // In case a call to it was lost.
    guarded('mailer failing', () => mailer.flush())
    guarded('health failing', () => health.minute())
  }

  // Nothing is sent, read or asked until the port is ours: a second copy must end before it does anything.
  async function start(): Promise<void> {
    try {
      await new Promise<void>((resolve, reject) => {
        server.once('error', reject)
        server.listen(settings.port, settings.host, () => {
          server.off('error', reject)
          server.on('error', error => surprise('server failing', error))
          resolve()
        })
      })
    } catch (error) {
      await stop()
      throw error
    }
    if (stopping.signal.aborted) return void server.close()
    if (settings.signupHeld) log('sign-up stays closed', { reason: 'alerts go to another list than the one people join' })
    prune()
    cleanUp()
    tidy()
    guarded('mailer failing', () => mailer.flush())
    reader.start()
    workers.start()
    timers.push(setInterval(everyMinute, MINUTE), setInterval(prune, DAY), setInterval(cleanUp, HOUR), setInterval(tidy, DAY))
    guarded('health failing', () => health.minute())
  }

  async function halt(): Promise<void> {
    stopping.abort()
    timers.forEach(clearInterval)
    reader.stop()
    // Both stop taking on new work at once; then what is under way is waited for.
    const ending = [mailer.stop(), workers.stop(), close(server)]
    let limit: NodeJS.Timeout | undefined
    await Promise.race([
      Promise.allSettled(ending),
      new Promise(resolve => { limit = setTimeout(resolve, STOP_WITHIN_MS) }),
    ])
    clearTimeout(limit)
    server.closeAllConnections()
    closed = true
    store.close()
  }

  let halted: Promise<void> | undefined
  const stop = () => halted ??= halt()
  return { start, stop, server, store }
}

// Resolves once no connection is left. Requests still open after a moment are cut off.
function close(server: Server): Promise<void> {
  if (!server.listening) return Promise.resolve()
  return new Promise(resolve => {
    const cut = setTimeout(() => server.closeAllConnections(), OPEN_REQUESTS_MS)
    server.close(() => {
      clearTimeout(cut)
      resolve()
    })
    server.closeIdleConnections()
  })
}

// Health has no stop of its own, so after one, what it asks of Resend goes nowhere and never ends.
function whileRunning(resend: Resend, stopped: AbortSignal): Resend {
  const gate = <A extends unknown[], R>(call: (...args: A) => Promise<R>) =>
    (...args: A): Promise<R> => stopped.aborted ? new Promise<R>(() => {}) : call(...args)
  return {
    createBroadcast: gate(resend.createBroadcast), sendBroadcast: gate(resend.sendBroadcast),
    broadcastStatus: gate(resend.broadcastStatus), sendEmail: gate(resend.sendEmail),
    domainStatus: gate(resend.domainStatus), contact: gate(resend.contact), segmentSize: gate(resend.segmentSize),
  }
}

// So that a ping under way, and the time limit on it, don't outlive a stop.
function endedByStop(work: Promise<void>, stopped: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const end = () => reject(new Error('stopped'))
    stopped.addEventListener('abort', end)
    work.then(resolve, reject).finally(() => stopped.removeEventListener('abort', end))
  })
}

async function ping(url: string): Promise<void> {
  const response = await fetch(url, { signal: AbortSignal.timeout(PING_LIMIT_MS) })
  await response.body?.cancel()
  if (!response.ok) throw new Error(`HTTP ${response.status}`)
}

function json(res: ServerResponse, status: number, body: object): void {
  res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' }).end(JSON.stringify(body))
}

const inRepository = (path: string) => fileURLToPath(new URL(`../${path}`, import.meta.url))

// What each engine is told. The replay keeps its saved answers under it.
export function readInstructions(): Record<EngineName, string> {
  const prompt = (name: string) => readFileSync(inRepository(`prompts/${name}`), 'utf8').trim()
  return { claude: prompt('judge.txt'), gemini: `${prompt('judge.txt')}\n\n${prompt('json-only.txt')}` }
}

// The engines that have what they need: an empty setting turns one off. Also makes the folders.
export function makeEngines(settings: Settings, judge: JudgeConfig, { repeatBusy = true } = {}): Engine[] {
  const data = dirname(settings.dbPath)
  mkdirSync(data, { recursive: true, mode: 0o700 })
  const engines: Engine[] = []
  const instructions = readInstructions()
  if (settings.claudeBin) {
    const workDir = join(data, 'empty')
    mkdirSync(workDir, { recursive: true, mode: 0o700 })
    chmodSync(workDir, 0o700)
    engines.push(makeClaude({ bin: settings.claudeBin, config: judge.claude, prompt: instructions.claude, workDir }))
  }
  if (settings.geminiMcpUrl) {
    engines.push(makeGemini({ url: settings.geminiMcpUrl, config: judge.gemini, prompt: instructions.gemini, repeatBusy }))
  }
  return engines
}

async function main(): Promise<void> {
  let log: Log = makeLog([], systemClock)
  let service: ReturnType<typeof buildService> | undefined
  let ending = false

  // The process ends by itself once nothing is left; if something is, it is ended.
  const exit = (code: number) => {
    process.exitCode = code
    setTimeout(() => process.exit(), 200).unref()
  }
  const notStarted = (error: unknown) => {
    log('not started', { reason: error instanceof Error ? error.message : String(error) })
    exit(1)
  }

  try {
    const settings = readSettings(process.env)
    log = makeLog(secretsOf(settings), systemClock)
    const judge = readJudgeConfig(inRepository('config/judge.json'))
    const sources = readSources(inRepository('config/sources.json'))
    const engines = makeEngines(settings, judge)
    const resend = settings.mailMode === 'resend' ? makeResend(settings.resendApiKey) : null
    const built = service = buildService({
      settings, judge, sources, clock: systemClock, fetchText, engines, resend, list: resend, log,
    })

    const stop = () => {
      if (ending) return
      ending = true
      log('stopping')
      built.stop().then(
        () => { log('stopped'); exit(0) },
        error => { log('stop failed', { error }); exit(1) })
    }
    // A restart loses nothing, so it is better than going on half broken.
    let crashed = false
    const crash = (error: unknown) => {
      log('crashed', { error })
      if (crashed) return
      crashed = ending = true
      // Stopping first ends the engines' programs, which would otherwise be left running.
      built.stop().catch(() => {}).finally(() => process.exit(1))
    }
    process.on('SIGTERM', stop)
    process.on('SIGINT', stop)
    process.on('uncaughtException', crash)
    process.on('unhandledRejection', crash)

    await built.start()
    if (!ending) log('started', {
      host: settings.host, port: settings.port, mailMode: settings.mailMode, engines: engines.map(engine => engine.name),
    })
  } catch (error) {
    ending = true
    await service?.stop().catch(() => {})
    notStarted(error)
  }
}

if (import.meta.main) await main()
