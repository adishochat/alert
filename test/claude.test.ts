import { getEventListeners } from 'node:events'
import { existsSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterAll, afterEach, describe, expect, test, vi } from 'vitest'
import { makeClaude } from '../src/claude.ts'
import { answerSchema, EngineError } from '../src/judge.ts'

const fake = fileURLToPath(new URL('fake-claude.mjs', import.meta.url))
const root = realpathSync(mkdtempSync(join(tmpdir(), 'claude-test-')))
const workDir = join(root, 'data', 'empty')
const config = {
  dial: 50, middle: 45, model: 'some-model', effort: 'high', dailyCalls: 400, slowAfterCalls: 250,
  timeoutSeconds: 10, maxBudgetUsd: 0.5,
}

function claude(o: { bin?: string; timeoutSeconds?: number } = {}) {
  const { bin = fake, timeoutSeconds = config.timeoutSeconds } = o
  return makeClaude({ bin, config: { ...config, timeoutSeconds }, prompt: 'the instructions', workDir })
}

function ask(order: object, o: { timeoutSeconds?: number; signal?: AbortSignal } = {}) {
  return claude(o).ask(JSON.stringify(order), o.signal ?? new AbortController().signal)
}

async function failure(call: Promise<unknown>): Promise<EngineError> {
  const error = await call.then(() => { throw new Error('the call did not fail') }, (error: unknown) => error)
  expect(error).toBeInstanceOf(EngineError)
  return error as EngineError
}

// A killed process stays listed until it is reaped, as a zombie.
function running(pid: number): boolean {
  try {
    process.kill(pid, 0)
  } catch {
    return false
  }
  try {
    return !/\) Z /.test(readFileSync(`/proc/${pid}/stat`, 'utf8'))
  } catch {
    return !existsSync('/proc')
  }
}

const pidIn = (file: string) => Number(readFileSync(file, 'utf8'))
const gone = (pid: number) => vi.waitFor(() => expect(running(pid)).toBe(false), { timeout: 500, interval: 10 })

afterEach(() => { vi.unstubAllEnvs() })
afterAll(() => { rmSync(root, { recursive: true, force: true }) })

test('returns structured_output and the tokens', async () => {
  expect(await ask({})).toEqual({ raw: { hits: [] }, tokensIn: 975, tokensOut: 40 })
})

test('passes exactly these arguments, and the posts only on stdin', async () => {
  const order = { echo: true, post: 'יריות, "quoted" $(text) --bare' }
  const { raw } = await ask(order)
  const seen = raw as { args: string[]; cwd: string; stdin: string }
  expect(seen.args).toEqual([
    '-p', '--model', 'some-model', '--effort', 'high', '--max-budget-usd', '0.5',
    '--system-prompt', 'the instructions', '--tools', '', '--strict-mcp-config', '--setting-sources', '',
    '--no-session-persistence', '--json-schema', JSON.stringify(answerSchema), '--output-format', 'json',
  ])
  expect(seen.stdin).toBe(JSON.stringify(order))
  expect(seen.cwd).toBe(workDir)
  expect(readdirSync(workDir)).toEqual([])
})

test('the environment has no other settings', async () => {
  for (const name of ['GEMINI_MCP_URL', 'RESEND_API_KEY', 'ANTHROPIC_API_KEY', 'HTTPS_PROXY']) vi.stubEnv(name, 'made-up')
  vi.stubEnv('LANG', 'C.UTF-8')
  vi.stubEnv('CLAUDE_CONFIG_DIR', undefined)
  vi.stubEnv('CLAUDE_CODE_OAUTH_TOKEN', undefined)
  const env = async () => ((await ask({ echo: true })).raw as { env: object }).env
  const usual = { PATH: process.env.PATH, HOME: process.env.HOME, LANG: 'C.UTF-8', DISABLE_AUTOUPDATER: '1' }
  expect(await env()).toEqual(usual)

  vi.stubEnv('CLAUDE_CONFIG_DIR', 'some-folder')
  vi.stubEnv('CLAUDE_CODE_OAUTH_TOKEN', 'made-up-token')
  expect(await env()).toEqual({ ...usual, CLAUDE_CONFIG_DIR: 'some-folder', CLAUDE_CODE_OAUTH_TOKEN: 'made-up-token' })
})

test('a slow answer is stopped, with everything it started', async () => {
  const file = join(root, 'slow.pid')
  const error = await failure(ask({ hang: true, child: { file } }, { timeoutSeconds: 2 }))
  expect(error.reason).toBe('timeout')
  await gone(pidIn(file))
})

test('a program that ignores SIGTERM is gone within a second and a half after its limit', async () => {
  const file = join(root, 'deaf.pid')
  const started = performance.now()
  const error = await failure(ask({ hang: true, stubborn: true, mark: file }, { timeoutSeconds: 2 }))
  expect(error.reason).toBe('timeout')
  await gone(pidIn(file))
  const after = performance.now() - started - 2000
  expect(after).toBeGreaterThan(900)             // it did ignore SIGTERM
  expect(after).toBeLessThan(1500)
})

test('an abort ends the call, and what ignores SIGTERM is killed', async () => {
  const file = join(root, 'stubborn.pid')
  const controller = new AbortController()
  const call = failure(ask({ hang: true, child: { file, stubborn: true } }, { signal: controller.signal }))
  await vi.waitFor(() => expect(pidIn(file)).toBeGreaterThan(0), { timeout: 2000, interval: 10 })
  controller.abort()
  expect((await call).reason).toBe('other')
  await gone(pidIn(file))
  expect(getEventListeners(controller.signal, 'abort')).toEqual([])
})

test('a signal that is already aborted starts nothing', async () => {
  const mark = join(root, 'mark')
  expect((await failure(ask({ mark }, { signal: AbortSignal.abort() }))).reason).toBe('other')
  await new Promise(done => setTimeout(done, 200))
  expect(existsSync(mark)).toBe(false)
})

test('what a finished program leaves running is ended', async () => {
  const file = join(root, 'left.pid')
  const controller = new AbortController()
  expect(await ask({ child: { file } }, { signal: controller.signal })).toMatchObject({ tokensOut: 40 })
  await gone(pidIn(file))
  expect(getEventListeners(controller.signal, 'abort')).toEqual([])
})

test('a process that left the group and holds the output open does not hang the call', async () => {
  const file = join(root, 'escaped.pid')
  try {
    expect(await ask({ child: { file, escapes: true } })).toMatchObject({ tokensOut: 40 })
  } finally {
    if (existsSync(file)) process.kill(pidIn(file), 'SIGKILL')
  }
})

const failed = (result: string, more: object = {}) => ({ exit: 1, answer: { is_error: true, result, structured_output: null, ...more } })

describe('failures', () => {
  test.each([
    ['is_error with a login message', 'login', failed('Not logged in · Please run /login')],
    ['status 401', 'login', failed('API Error', { api_error_status: 401 })],
    ['a bad key on the error output', 'login', { exit: 1, stdout: '', stderr: 'Invalid API key' }],
    ['is_error with a usage limit', 'limit', failed('Claude AI usage limit reached')],
    ['a session limit', 'limit', failed("You've hit your session limit · resets 3pm")],
    ['status 429', 'limit', failed('API Error', { api_error_status: 429 })],
    ['an overloaded server', 'busy', failed('API Error: Overloaded')],
    ['status 529', 'busy', failed('API Error', { api_error_status: 529 })],
    ['status 503', 'busy', failed('API Error', { api_error_status: 503 })],
    ['text that is not JSON', 'bad_answer', { stdout: 'here are the hits' }],
    ['success without structured_output', 'bad_answer', { answer: { structured_output: null } }],
    ['news words in such an answer', 'bad_answer', { answer: { structured_output: null, result: 'rate limit, /login, overloaded' } }],
    ['more than 1 MB of output', 'bad_answer', { bytes: 1_100_000 }],
    ['another error', 'other', failed('something broke', { subtype: 'error_during_execution' })],
    ['exit code 1 and no output', 'other', { exit: 1, stdout: '' }],
  ])('%s → %s', async (_, reason, order) => {
    expect((await failure(ask(order))).reason).toBe(reason)
  })
})

test('words in a good answer are not a failure', async () => {
  const structured_output = { hits: [{ title: 'usage limit reached, not logged in' }] }
  expect((await ask({ answer: { structured_output }, stderr: 'rate limit' })).raw).toEqual(structured_output)
})

test('the error text never reaches the message', async () => {
  const error = await failure(ask({ exit: 1, stdout: '', stderr: 'failed at /some/private/path' }))
  expect(error.message).not.toContain('private')
})

test('a program that ends without reading a long input is not a crash', async () => {
  const call = claude({ bin: 'true' }).ask('x'.repeat(5_000_000), new AbortController().signal)
  expect((await failure(call)).reason).toBe('other')
})

test('a missing program is an error, not a crash', async () => {
  const call = claude({ bin: join(root, 'no-such-program') }).ask('{}', new AbortController().signal)
  const error = await failure(call)
  expect(error.reason).toBe('other')
  expect(error.message).not.toContain(root)
})
