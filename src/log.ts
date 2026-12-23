import { timestamp, type Clock } from './clock.ts'

// The only way the program prints: one JSON line per event, with the time in Israel first and the secrets taken out.
export function makeLog(secrets: string[], clock: Clock, write: (line: string) => void = console.log) {
  // Also as JSON writes them. Longest first, so a secret inside another leaves nothing of it behind.
  const hidden = secrets.filter(Boolean)
    .flatMap(secret => [secret, JSON.stringify(secret).slice(1, -1)])
    .sort((a, b) => b.length - a.length)

  return (event: string, fields?: Record<string, unknown>): void => {
    const time = timestamp(clock.now())
    let line: string
    try {
      line = JSON.stringify({ time, event, ...fields }, printable())
    } catch {
      // Logging must never stop the program, so a line with a cycle or a throwing getter loses its fields.
      line = JSON.stringify({ time, event, unprintable: true })
    }
    for (const secret of hidden) line = line.replaceAll(secret, '[hidden]')
    write(line)
  }
}

// A replacer for one line.
function printable() {
  const errors = new Set<Error>()
  return (_key: string, value: unknown): unknown => {
    if (typeof value === 'bigint') return String(value)
    if (!(value instanceof Error)) return value
    // An error can be its own cause, so each is written out only once.
    if (errors.has(value)) return String(value)
    errors.add(value)
    // JSON.stringify skips these.
    const { name, message, stack, cause } = value
    const inside = value instanceof AggregateError ? { errors: value.errors } : {}
    return { ...value, name, message, stack, cause, ...inside }
  }
}
