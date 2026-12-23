// Asks Cloudflare whether a person filled in the form.
const VERIFY = 'https://challenges.cloudflare.com/turnstile/v0/siteverify'
const TIMEOUT_MS = 5000

// False when it says no, and also when it can't be asked: otherwise breaking it would let everyone in.
export type CheckPerson = (token: string, ip: string) => Promise<boolean>

export function makeTurnstile(secret: string, fetchImpl: typeof fetch = fetch): CheckPerson {
  return async (token, ip) => {
    if (!token) return false
    const ask = async (signal: AbortSignal) => {
      const response = await fetchImpl(VERIFY, {
        method: 'POST', body: new URLSearchParams({ secret, response: token, remoteip: ip }), redirect: 'error', signal,
      })
      const answer = await response.json() as { success?: unknown } | null
      return response.ok && answer?.success === true
    }
    const ending = new AbortController()
    let timer: NodeJS.Timeout | undefined
    const late = new Promise<false>(resolve => {
      timer = setTimeout(() => {
        resolve(false)
        ending.abort()
      }, TIMEOUT_MS)
    })
    try {
      return await Promise.race([ask(ending.signal), late])
    } catch {
      return false
    } finally {
      clearTimeout(timer)
    }
  }
}
