// One call to Claude, through Claude Code on the signed-in plan.
import { spawn, type ChildProcess } from 'node:child_process'
import { mkdirSync } from 'node:fs'
import { answerSchema, EngineError, type CallResult, type Engine, type JudgeConfig } from './judge.ts'
import type { EngineErrorReason } from './store.ts'

const OUTPUT_LIMIT = 1024 * 1024
const ERROR_TEXT_KEPT = 64 * 1024
const KILL_AFTER_MS = 1000

export function makeClaude(o: { bin: string; config: JudgeConfig['claude']; prompt: string; workDir: string }): Engine {
  mkdirSync(o.workDir, { recursive: true })
  const args = [
    '-p', '--model', o.config.model, '--effort', o.config.effort, '--max-budget-usd', String(o.config.maxBudgetUsd),
    '--system-prompt', o.prompt, '--tools', '', '--strict-mcp-config', '--setting-sources', '',
    '--no-session-persistence', '--json-schema', JSON.stringify(answerSchema), '--output-format', 'json',
  ]
  return {
    name: 'claude',
    ask: (input, signal) => run(o.bin, args, o.workDir, input, o.config.timeoutSeconds * 1000, signal),
  }
}

// Nothing else from the service: not its secrets, and no API key that would be billed instead of the plan.
function environment(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { DISABLE_AUTOUPDATER: '1' }
  for (const name of ['PATH', 'HOME', 'LANG', 'CLAUDE_CONFIG_DIR', 'CLAUDE_CODE_OAUTH_TOKEN'])
    if (process.env[name]) env[name] = process.env[name]
  return env
}

function run(
  bin: string, args: string[], cwd: string, input: string, timeoutMs: number, signal: AbortSignal,
): Promise<CallResult> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) return reject(new EngineError('other', 'the call was aborted'))
    const notStarted = () => new EngineError('other', 'the program could not be started')
    let child: ChildProcess
    try {
      // A process group of its own, so that everything it starts can be ended with it.
      child = spawn(bin, args, { cwd, env: environment(), detached: true })
    } catch {
      return reject(notStarted())
    }

    const output: Buffer[] = []
    let outputLength = 0, errorText = ''
    let stopped: EngineError | undefined
    let kill: NodeJS.Timeout | undefined
    let done = false

    // False when there is nothing left to signal.
    const signalGroup = (name: NodeJS.Signals | 0) => {
      if (child.pid === undefined) return false
      try {
        return process.kill(-child.pid, name)
      } catch {
        return false
      }
    }

    const finish = () => {
      if (done) return
      done = true
      clearTimeout(timeout)
      clearTimeout(kill)
      signal.removeEventListener('abort', abort)
      try {
        if (stopped) throw stopped
        resolve(readAnswer(Buffer.concat(output).toString(), errorText))
      } catch (error) {
        reject(error)
      }
    }

    const end = () => {
      kill ??= setTimeout(() => {
        signalGroup('SIGKILL')
        // A process that left the group can still hold these open.
        child.stdin?.destroy()
        child.stdout?.destroy()
        child.stderr?.destroy()
        finish()
      }, KILL_AFTER_MS)
      signalGroup('SIGTERM')
    }

    const stop = (error: EngineError) => {
      // Once it is ending, the reason is settled.
      if (kill) return
      stopped = error
      end()
    }
    const abort = () => stop(new EngineError('other', 'the call was aborted'))
    const timeout = setTimeout(() => stop(new EngineError('timeout')), timeoutMs)
    signal.addEventListener('abort', abort)

    child.stdout?.on('data', (chunk: Buffer) => {
      outputLength += chunk.length
      if (outputLength <= OUTPUT_LIMIT) return void output.push(chunk)
      stopped ??= new EngineError('bad_answer', 'the program printed too much')
      end()
    })
    child.stderr?.setEncoding('utf8').on('data', (text: string) => {
      errorText = (errorText + text).slice(-ERROR_TEXT_KEPT)
    })
    // It may end without reading all of its input, and an error nobody listens for would end the service.
    for (const stream of [child.stdin, child.stdout, child.stderr]) stream?.on('error', () => {})
    child.stdin?.end(input)

    child.on('error', () => {
      stopped ??= notStarted()
      finish()
    })
    child.on('exit', end)
    // If something it started is still running, the kill timer finishes.
    child.on('close', () => { if (!signalGroup(0)) finish() })
  })
}

function readAnswer(output: string, errorText: string): CallResult {
  let printed: any, isJson = true
  try {
    printed = JSON.parse(output)
  } catch {
    isJson = false
  }
  const saidSuccess = printed?.is_error === false && printed.subtype === 'success'
  if (saidSuccess && printed.structured_output != null) {
    const usage = printed.usage ?? {}
    const count = (value: unknown) => typeof value === 'number' ? value : 0
    return {
      raw: printed.structured_output,
      tokensIn: count(usage.input_tokens) + count(usage.cache_creation_input_tokens) + count(usage.cache_read_input_tokens),
      tokensOut: count(usage.output_tokens),
    }
  }
  // After a success, the printed text is the model's own, which can repeat the news.
  const reason = reasonIn(saidSuccess ? errorText : `${output}\n${errorText}`)
    ?? (saidSuccess || (!isJson && output.trim()) ? 'bad_answer' : 'other')
  throw new EngineError(reason)
}

function reasonIn(text: string): EngineErrorReason | undefined {
  if (/not logged in|\/login|invalid api key|authentication_error|oauth token|"api_error_status":\s*401\b/i.test(text)) return 'login'
  if (/usage limit|hit your [\w -]*limit|limit reached|rate limit|rate_limit_error|"api_error_status":\s*429\b/i.test(text)) return 'limit'
  if (/overloaded|"api_error_status":\s*(529|503)\b|api error: (529|503)\b/i.test(text)) return 'busy'
}
