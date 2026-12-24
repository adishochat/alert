// The replay's commands: the service's own judging, run over past posts. No command can send mail, and only `cases` and
// `full` can ask an engine, never more often than --max-calls allows.
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { HOUR, hhmm, systemClock, type Clock } from '../src/clock.ts'
import { oneLine, readJudgeConfig, type Engine, type JudgeConfig } from '../src/judge.ts'
import { makeEngines, readInstructions } from '../src/main.ts'
import { fetchText, type FetchText } from '../src/reader.ts'
import { readSettings, type Settings } from '../src/settings.ts'
import { readSources, type Source } from '../src/sources.ts'
import type { EngineName, Post } from '../src/store.ts'
import { worthJudging } from '../src/words.ts'
import { Archive, download, type Span } from './fetch.ts'
import { moment, readCases, scoreText, SETS, where, type Case, type Cases, type Result, type Runs } from './score.ts'
import { Answers, onlyEngine, simulate, unpaced, type Ask, type Run } from './simulate.ts'

const USAGE = `Use one of:
  npm run replay -- fetch                              download the past posts, or go on with it
  npm run replay -- cases [name...] --max-calls <n>    run the cases, with at most n new calls for each engine
  npm run replay -- full --max-calls <n>               run the whole span; run it again to go on
  npm run replay -- score                              print the results, without any call
  npm run replay -- find "<text>"                      search the downloaded posts
Without --max-calls, cases and full use the saved answers only. With --ask-again too, they first run to the end, and then ask
once more the questions whose answer is doubtful: it couldn't be read, had entries dropped, or needed more tries than the
service makes. What failed on the first answers stays a fail.`

const GROUP_MINUTES = 10
// What a call takes, for counting how many a run needs.
const USUAL_MS = { claude: 4_000, gemini: 15_000 }
const SHOWN = 160

interface Window { name: string; span: Span; added?: Post[] | undefined }
const toWindow = ({ name, window, added }: Case): Window => ({ name, span: window, added })
const hasReplaced = ({ replaced }: Run) => replaced.claude.size + replaced.gemini.size > 0

interface Deps {
  dir: string; sources: Source[]; config: JudgeConfig; cases: Cases; instructions: Record<EngineName, string>
  makeEngines: () => Engine[]
  onInterrupt: (run: () => void) => void
  fetchText: FetchText; clock: Clock; elapsed: () => number; sleep: (ms: number) => Promise<unknown>; print: (line: string) => void
}

// Returns false when something is left to do. Throws when a command can't be understood or the download stops.
export async function replay(args: string[], deps: Deps): Promise<boolean> {
  const { dir, sources, config, cases: { full, cases, toPrint }, print } = deps
  const { command, names, maxCalls, askAgain } = readArgs(args)
  const archive = new Archive(dir, sources)

  // Each window three times, each time with a memory of its own. And once more with `askFirst` where answers were replaced.
  async function runSets({ span, added = [] }: Omit<Window, 'name'>, isFull: boolean, ask: Ask, askFirst?: Ask): Promise<Result> {
    const withBackground = { from: span.from - HOUR, to: span.to }
    const missing = archive.missing(withBackground)
    const posts = [...archive.posts(withBackground), ...added].sort((a, b) => a.at - b.at)
    if (missing.length || !posts.some(post => post.at >= span.from)) return missing
    const base = isFull ? unpaced(config) : config
    const run = async (config: JudgeConfig): Promise<Run> => {
      const runWith = (ask: Ask) => simulate({ posts, span, sources, config, ask, ...(isFull ? { groupMinutes: GROUP_MINUTES } : {}) })
      const last = await runWith(ask)
      return askFirst && hasReplaced(last) ? { ...last, first: await runWith(askFirst) } : last
    }
    return { both: await run(base), claude: await run(onlyEngine('claude', base)), gemini: await run(onlyEngine('gemini', base)) }
  }

  // Runs these windows, and prints how far each one got.
  async function runEach(windows: Window[], isFull: boolean, ask: Ask, note = '') {
    const ran: { window: Window; runs: Runs }[] = [], why = new Set<string>()
    for (const window of windows) {
      const { name } = window, result = await runSets(window, isFull, ask)
      if (Array.isArray(result)) {
        print(`${name}: MISSING, ${result.length ? `not downloaded: ${result.join(', ')}` : 'no posts in this window'}`)
        continue
      }
      const stops = SETS.flatMap(set => result[set].stopped ? [{ set, ...result[set].stopped }] : [])
      print(`${name}${note}: ${stops.length ? stops.map(({ set, at }) => `${set} stopped at ${moment(at)}`).join(', ') : 'finished'}`)
      for (const stop of stops) why.add(stop.why)
      ran.push({ window, runs: result })
    }
    return { ran, why: [...why] }
  }

  async function runAnd(windows: Window[], isFull: boolean): Promise<boolean> {
    const answers = answersWith(maxCalls, askAgain ? [command, ...names].join(' ') : undefined)
    // To the end with the first answers, before any is replaced. What fails on them can't be known otherwise.
    const { ran, why } = await runEach(windows, isFull, answers.askFirst)
    if (!why.length) {
      const again = ran.filter(({ runs }) => SETS.some(set => hasReplaced(runs[set]) || (askAgain && runs[set].doubtful.size)))
      why.push(...(await runEach(again.map(({ window }) => window), isFull, answers.ask, ', with new answers')).why)
    } else if (askAgain) why.push('No question was asked again: that comes once the run on the first answers has reached its end.')
    if (ran.length < windows.length) why.push('Some posts are missing. Get them with: npm run replay -- fetch')
    print(`New calls: claude ${answers.made.claude}, gemini ${answers.made.gemini}. See the results with: npm run replay -- score`)
    if (why.length) print(`Not finished. ${why.join('\n')}`)
    else answers.finished()
    return !why.length
  }

  function answersWith(maxCalls: number, askAgain?: string): Answers {
    const stopping = new AbortController()
    // A call that was cut off would have to be made again.
    if (maxCalls) deps.onInterrupt(() => {
      print('Stopping after the calls under way. Press Ctrl-C again to end at once.')
      stopping.abort()
    })
    return new Answers({
      stopping: stopping.signal,
      path: join(dir, 'answers.jsonl'), config, instructions: deps.instructions, maxCalls, askAgain, elapsed: deps.elapsed,
      sleep: deps.sleep, print,
      engines: maxCalls ? deps.makeEngines() : [],
    })
  }

  async function fetchAll(): Promise<void> {
    // The newest first: its pages narrow the search for the older ones.
    const spans = [full, ...cases.map(one => one.window)].map(({ from, to }) => ({ from: from - HOUR, to }))
      .sort((a, b) => b.to - a.to || a.from - b.from)
    await download({ archive, sources, spans, fetchText: deps.fetchText, clock: deps.clock, sleep: deps.sleep, print })

    const posts = archive.posts()
    const counts = sources.map(source => `${source.id} ${posts.filter(post => post.source === source.id).length}`)
    print(`${posts.length} posts, ${posts.filter(post => worthJudging(post.text)).length} of them worth judging (${counts.join(', ')})`)
    for (const { name, first } of cases) {
      if (!first) continue
      const there = archive.posts(first).filter(post => first.posts.includes(where(post)))
      print(`${name}: ${there.length} of its ${first.posts.length} posts are there${
        there.length ? `: ${there.map(post => `${hhmm(post.at)} ${where(post)}`).join(', ')}` : ', so this case can only fail'}`)
    }

    const count = async (windows: Omit<Window, 'name'>[], isFull: boolean) => {
      const quiet: Ask = async name => ({ raw: { hits: [] }, ms: USUAL_MS[name], tokensIn: 0, tokensOut: 0, failed: [] })
      const results = []
      for (const window of windows) results.push(await runSets(window, isFull, quiet))
      const runs = results.filter((result): result is Runs => !Array.isArray(result))
      const sum = (name: EngineName) => runs.reduce((total, { both }) => total + both.asked[name], 0)
      return `claude ${sum('claude')}, gemini ${sum('gemini')}`
    }
    print(`Calls for the cases: ${await count(cases.map(toWindow), false)}`)
    print(`Calls for the full run: ${await count([{ span: full }], true)}`)
    print('That is without any event. While one is open, the runs of one engine alone ask questions of their own: at most as many again.')
  }

  async function score(): Promise<void> {
    const { ask, askFirst } = answersWith(0)
    const results = []
    for (const of of cases) results.push({ of, result: await runSets(toWindow(of), false, ask, askFirst) })
    print(scoreText({ cases: results, full: await runSets({ span: full }, true, ask, askFirst), toPrint, config }).trimEnd())
  }

  function find(text: string): void {
    const found = archive.posts().filter(post => post.text.includes(text))
    for (const post of found)
      print(`${moment(post.at)}  ${post.url}  ${worthJudging(post.text) ? '' : '(not judged) '}${oneLine(post.text, SHOWN)}`)
    print(`${found.length} posts`)
  }

  switch (command) {
    case 'fetch':
      await fetchAll()
      return true
    case 'cases': {
      const unknown = names.filter(name => !cases.some(one => one.name === name))
      if (unknown.length) throw new Error(`No such case: ${unknown.join(', ')}. The cases are: ${cases.map(one => one.name).join(', ')}`)
      const chosen = cases.filter(one => !names.length || names.includes(one.name))
      return runAnd(chosen.map(toWindow), false)
    }
    case 'full':
      return runAnd([{ name: 'full', span: full }], true)
    case 'score':
      await score()
      return true
    case 'find':
      find(names.join(' '))
      return true
  }
}

type Command = 'fetch' | 'cases' | 'full' | 'score' | 'find'

function readArgs(args: string[]): { command: Command; names: string[]; maxCalls: number; askAgain: boolean } {
  const usage = (problem: string) => new Error(`${problem}\n${USAGE}`)
  let parsed
  try {
    parsed = parseArgs({ args, allowPositionals: true, options: { 'max-calls': { type: 'string' }, 'ask-again': { type: 'boolean' } } })
  } catch (error) {
    throw usage(error instanceof Error ? error.message : 'Unknown option')
  }
  const { positionals: [command, ...names], values: { 'max-calls': limit, 'ask-again': askAgain = false } } = parsed
  if (command !== 'fetch' && command !== 'cases' && command !== 'full' && command !== 'score' && command !== 'find')
    throw usage(command ? `Unknown command: ${command}` : 'No command')
  if (limit !== undefined && !(/^\d+$/.test(limit) && Number(limit) > 0)) throw usage('--max-calls must be a whole number above 0')
  if (limit !== undefined && command !== 'cases' && command !== 'full') throw usage(`${command} makes no calls`)
  if (askAgain && limit === undefined) throw usage('--ask-again needs --max-calls')
  if (command === 'find' ? !names.join(' ').trim() : command !== 'cases' && names.length) throw usage(`What to ${command}?`)
  return { command, names, maxCalls: Number(limit ?? 0), askAgain }
}

// The replay makes and counts its own tries, so here one call is one request.
export const replayEngines = (settings: Settings, config: JudgeConfig): Engine[] =>
  makeEngines(settings, config, { repeatBusy: false })

// npm's shell can pass one Ctrl-C on twice, so a second one counts only after a second. Then it ends the program.
export function onInterrupt(run: () => void, elapsed = () => performance.now()): void {
  let first: number | undefined
  process.on('SIGINT', () => {
    if (first === undefined) {
      first = elapsed()
      run()
    } else if (elapsed() - first >= 1000) process.exit(130)
  })
}

async function main(): Promise<void> {
  const inRepository = (path: string) => fileURLToPath(new URL(`../${path}`, import.meta.url))
  try {
    const config = readJudgeConfig(inRepository('config/judge.json'))
    const isDone = await replay(process.argv.slice(2), {
      dir: inRepository('replay/data'), config, cases: readCases(inRepository('replay/cases.json')),
      // The others keep no history.
      sources: readSources(inRepository('config/sources.json')).filter(source => source.kind === 'telegram'),
      instructions: readInstructions(), makeEngines: () => replayEngines(readSettings(process.env), config),
      onInterrupt: run => onInterrupt(run), fetchText, clock: systemClock, elapsed: () => performance.now(),
      sleep: ms => sleep(ms), print: line => console.log(line),
    })
    if (!isDone) process.exitCode = 1
  } catch (error) {
    console.error(error instanceof Error ? error.message : 'The replay failed.')
    process.exitCode = 1
  }
}

if (import.meta.main) await main()
