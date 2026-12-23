// Every "now" in the program comes from a Clock, so tests and the replay can set it.
export interface Clock { now(): number } // epoch milliseconds

export const systemClock: Clock = { now: () => Date.now() }

export const MINUTE = 60_000, HOUR = 3_600_000

// What `work` gives, or `otherwise` if that takes longer. The work itself goes on.
export async function within<T>(ms: number, work: Promise<T>, otherwise: T): Promise<T> {
  let timer: NodeJS.Timeout | undefined
  const late = new Promise<T>(resolve => { timer = setTimeout(resolve, ms, otherwise) })
  try {
    return await Promise.race([work, late])
  } finally {
    clearTimeout(timer)
  }
}

const israel = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Jerusalem', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })

export function hhmm(at: number): string {
  return israel.format(at)
}

const israelNow = new Intl.DateTimeFormat('en-US', {
  timeZone: 'Asia/Jerusalem', hourCycle: 'h23',
  year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric',
})

// Israel's date and time at this moment, as if they were UTC.
function asUtc(at: number): number {
  const part = Object.fromEntries(israelNow.formatToParts(at).map(({ type, value }) => [type, Number(value)]))
  return Date.UTC(part.year!, part.month! - 1, part.day, part.hour, part.minute, part.second)
}

// '2026-12-23T14:05:09+02:00' in Israel.
export function timestamp(at: number): string {
  const there = asUtc(at), hoursAhead = (there - Math.floor(at / 1000) * 1000) / HOUR
  return `${new Date(there).toISOString().slice(0, 19)}+0${hoursAhead}:00`
}

function midnight(at: number): number {
  const ahead = (moment: number) => asUtc(moment) - Math.floor(moment / 1000) * 1000
  const start = asUtc(at) - asUtc(at) % (24 * HOUR)
  // Asked again at the start of the day, because the clock may have changed since.
  return start - ahead(start - ahead(at))
}

// The day in Israel that holds this moment. It lasts 23 or 25 hours when the clock changes.
export function israelDay(at: number): { start: number; end: number } {
  const start = midnight(at)
  return { start, end: midnight(start + 26 * HOUR) }
}
