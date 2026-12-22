// The only way the program prints: one JSON line per event, with the secrets taken out.
export function makeLog(secrets: string[], write: (line: string) => void = console.log) {
  // Also as JSON writes them. Longest first, so a secret inside another leaves nothing of it behind.
  const hidden = secrets.filter(Boolean)
    .flatMap(secret => [secret, JSON.stringify(secret).slice(1, -1)])
    .sort((a, b) => b.length - a.length)

  return (event: string, fields?: Record<string, unknown>): void => {
    let line = JSON.stringify({ event, ...fields }, plainErrors)
    for (const secret of hidden) line = line.replaceAll(secret, '[hidden]')
    write(line)
  }
}

// JSON.stringify skips an Error's name, message, stack and cause.
function plainErrors(_key: string, value: unknown): unknown {
  if (!(value instanceof Error)) return value
  const { name, message, stack, cause } = value
  return { ...value, name, message, stack, cause }
}
