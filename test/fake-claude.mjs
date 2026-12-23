#!/usr/bin/env node
// Stands in for Claude Code in the tests: it does what its stdin says.
import { spawn } from 'node:child_process'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'

const stdin = readFileSync(0, 'utf8')
const order = JSON.parse(stdin)

const answer = {
  type: 'result', subtype: 'success', is_error: false, structured_output: { hits: [] },
  usage: { input_tokens: 5, cache_creation_input_tokens: 70, cache_read_input_tokens: 900, output_tokens: 40 },
}

if (order.stubborn) process.on('SIGTERM', () => {})
if (order.mark) writeFileSync(order.mark, String(process.pid))

// A child of its own, which leaves its number in the file once it is ready.
if (order.child) {
  const { file, stubborn, escapes } = order.child
  const child = spawn('sh', ['-c', `${stubborn ? 'trap "" TERM; ' : ''}echo $$ > "$0"; exec sleep 30`, file], {
    detached: escapes === true,
    stdio: ['ignore', escapes ? 'inherit' : 'ignore', 'ignore'],
  })
  child.unref()
  while (!existsSync(file) || !readFileSync(file, 'utf8').endsWith('\n')) await new Promise(done => setTimeout(done, 5))
}

if (order.hang) setInterval(() => {}, 1000)
else {
  if (order.echo) answer.structured_output = { args: process.argv.slice(2), env: process.env, cwd: process.cwd(), stdin }
  if (order.stderr) process.stderr.write(order.stderr)
  if (order.bytes) process.stdout.write('x'.repeat(order.bytes))
  else if (order.stdout !== undefined) process.stdout.write(order.stdout)
  else process.stdout.write(JSON.stringify({ ...answer, ...order.answer }))
  process.exitCode = order.exit ?? 0
}
