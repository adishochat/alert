// Sends one made-up alert to the owner's own list, to see that mail arrives and how fast: `npm run test-alert`.
// It goes out through the mailer like any alert, from a database in memory.
import { MINUTE, systemClock, type Clock } from './clock.ts'
import { renderAlert } from './email.ts'
import { makeLog } from './log.ts'
import { Mailer } from './mailer.ts'
import { makeResend, ResendError, type Resend } from './resend.ts'
import { readSettings, secretsOf, type Settings } from './settings.ts'
import { Store } from './store.ts'

const MOST_CONTACTS = 2                                    // a longer list may hold strangers
const GIVE_UP_AFTER_MS = 2 * MINUTE                        // nobody waits longer at a terminal

interface Deps {
  settings: Settings; resend: Resend | null; clock: Clock
  log: (event: string, fields?: Record<string, unknown>) => void
  sleep?: (ms: number, signal: AbortSignal) => Promise<void>
  elapsed?: () => number
}

// True once the email is sent.
export async function sendTestAlert({ settings, resend, clock, log, sleep, elapsed }: Deps): Promise<boolean> {
  const notSent = (reason: string) => {
    log('test alert not sent', { reason })
    return false
  }
  if (!resend || settings.mailMode !== 'resend') return notSent('MAIL_MODE is log, so nothing is sent; set it to resend')

  let contacts = 0
  const lookAtList = async () => {
    contacts = await resend.segmentSize(settings.resendSegmentId)
    if (!contacts) return 'the segment has no contacts'
    if (contacts > MOST_CONTACTS) return `the segment has more than ${MOST_CONTACTS} contacts, so it may not be your own`
  }
  // Also before the draft, so that none is left addressed to a list that was refused.
  const wrongList = await lookAtList()
  if (wrongList) return notSent(wrongList)

  let reason = 'it took too long'
  let unsure = false                                       // a send may have been carried out without saying so
  // Keeps what went wrong. After a clear refusal there is no point in another try.
  const noting = async <T>(call: () => Promise<T>): Promise<T> => {
    try {
      return await call()
    } catch (error) {
      reason = error instanceof Error ? error.message : String(error)
      if (isRefusal(error)) void mailer.stop()
      throw error
    }
  }
  const checked: Resend = {
    ...resend,
    // Not the name of the service's first real alert, which the mailer would give it.
    createBroadcast: draft => noting(() => resend.createBroadcast({ ...draft, name: 'test alert' })),
    broadcastStatus: id => noting(() => resend.broadcastStatus(id)),
    async sendBroadcast(id) {
      // Right before every send.
      const wrong = await noting(lookAtList)
      if (wrong) {
        reason = wrong
        void mailer.stop()
        throw new Error(wrong)
      }
      try {
        await noting(() => resend.sendBroadcast(id))
      } catch (error) {
        unsure ||= !isRefusal(error)
        throw error
      }
    },
  }

  const store = new Store(':memory:')
  const mailer = new Mailer({ store, clock, resend: checked, settings, sleep, elapsed, onFailed: () => {} })
  const { subject, html, text } = renderAlert({
    eventId: 1, kind: 'first', title: '4 חמושים ליד גבול סוריה, כוחות הוקפצו', firstEmailAt: null, by: ['claude'],
    post: { source: 'moriahdoron', id: '1', at: clock.now(), url: 'https://t.me/moriahdoron/1', text: 'בדיקת מערכת' },
  }, 'קבינט מדיני ביטחוני')
  store.insertEmail({ eventId: 1, kind: 'first', subject, html, text, createdAt: clock.now() })

  const limit = setTimeout(() => void mailer.stop(), GIVE_UP_AFTER_MS)
  await mailer.flush()
  clearTimeout(limit)
  const { state } = store.emailsSince(0)[0]!
  store.close()

  if (state === 'sent') {
    log('test alert sent', { subject, contacts })
    return true
  }
  if (state === 'failed') reason = 'the broadcast was canceled'
  return notSent(unsure ? `${reason}; it may have been sent, so look at the broadcasts in Resend` : reason)
}

const isRefusal = (error: unknown) => error instanceof ResendError && error.refused

async function main(): Promise<void> {
  let log = makeLog([], systemClock)
  try {
    const settings = readSettings(process.env)
    log = makeLog(secretsOf(settings), systemClock)
    const resend = settings.mailMode === 'resend' ? makeResend(settings.resendApiKey) : null
    if (!await sendTestAlert({ settings, resend, clock: systemClock, log })) process.exitCode = 1
  } catch (error) {
    log('test alert not sent', { reason: error instanceof Error ? error.message : String(error) })
    process.exitCode = 1
  }
}

if (import.meta.main) await main()
