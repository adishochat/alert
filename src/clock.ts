// Every "now" in the program comes from a Clock, so tests and the replay can set it.
export interface Clock { now(): number } // epoch milliseconds

export const systemClock: Clock = { now: () => Date.now() }

export const MINUTE = 60_000, HOUR = 3_600_000

const israel = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Jerusalem', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })

export function hhmm(at: number): string {
  return israel.format(at)
}
