import { isAbsolute } from 'node:path'
import { cleanEmail } from './signup.ts'

export interface Settings {
  dbPath: string; host: string; port: number; mailMode: 'log' | 'resend'; mailFrom: string; ownerEmail: string
  resendApiKey: string; resendDomainId: string; resendSegmentId: string; monitorUrl: string
  claudeBin: string; geminiMcpUrl: string // an empty one turns that engine off
  publicUrl: string                       // without a slash at its end; empty = no page
  redirectHosts: string[]; clientIpHeader: string; publicSegmentId: string; turnstileSiteKey: string; turnstileSecret: string
  signupOpen: boolean
  signupHeld: boolean                     // asked to be open, but alerts go to another list than the one people join
  accessibilityEmail: string              // shown to everyone in the statement about accessibility; empty = not shown
}

const NEEDED_TO_SEND = ['MAIL_FROM', 'OWNER_EMAIL', 'RESEND_API_KEY', 'RESEND_DOMAIN_ID', 'RESEND_SEGMENT_ID']

const NEEDED_TO_SIGN_UP = ['PUBLIC_URL', 'TURNSTILE_SITE_KEY', 'TURNSTILE_SECRET']

// Errors name settings and never their values: a value may be a secret.
export function readSettings(env: Record<string, string | undefined>): Settings {
  const mailMode = env.MAIL_MODE || 'log'
  if (mailMode !== 'log' && mailMode !== 'resend') throw new Error('MAIL_MODE must be log or resend')

  const portText = env.PORT || '4400'
  const port = Number(portText)
  if (!/^\d+$/.test(portText) || port < 1 || port > 65535) throw new Error('PORT must be a whole number from 1 to 65535')

  // A relative path would be looked up in Claude's empty working folder.
  const claudeBin = env.CLAUDE_BIN ?? 'claude'
  if (claudeBin.includes('/') && !isAbsolute(claudeBin)) throw new Error('CLAUDE_BIN must be a command name or an absolute path')

  const signup = env.SIGNUP_OPEN || '0'
  if (signup !== '0' && signup !== '1') throw new Error('SIGNUP_OPEN must be 0 or 1')
  const wantsSignup = signup === '1'
  const needed = [
    ...(mailMode === 'resend' ? NEEDED_TO_SEND : []), ...(wantsSignup ? NEEDED_TO_SIGN_UP : []),
    ...(wantsSignup && mailMode === 'resend' ? ['RESEND_PUBLIC_SEGMENT_ID'] : []),
  ]
  const missing = needed.filter(name => !env[name])
  if (missing.length) throw new Error(`Missing settings: ${missing.join(', ')}`)

  const publicUrl = (env.PUBLIC_URL || '').replace(/\/$/, '')
  if (publicUrl && !isOrigin(publicUrl)) throw new Error('PUBLIC_URL must be an address like https://alert.example.com, without a path')
  const clientIpHeader = (env.CLIENT_IP_HEADER || '').toLowerCase()
  if (!/^[a-z0-9-]*$/.test(clientIpHeader)) throw new Error('CLIENT_IP_HEADER must be the name of a header')
  const accessibilityEmail = env.ACCESSIBILITY_EMAIL || ''
  if (accessibilityEmail && !cleanEmail(accessibilityEmail)) throw new Error('ACCESSIBILITY_EMAIL must be an email address')
  const signupHeld = wantsSignup && (env.RESEND_SEGMENT_ID || '') !== (env.RESEND_PUBLIC_SEGMENT_ID || '')

  return {
    dbPath: env.ALERT_DB || 'data/alert.db',
    host: env.HOST || '127.0.0.1',
    port,
    mailMode,
    mailFrom: env.MAIL_FROM || '',
    ownerEmail: env.OWNER_EMAIL || '',
    resendApiKey: env.RESEND_API_KEY || '',
    resendDomainId: env.RESEND_DOMAIN_ID || '',
    resendSegmentId: env.RESEND_SEGMENT_ID || '',
    monitorUrl: env.MONITOR_URL || '',
    claudeBin,
    geminiMcpUrl: env.GEMINI_MCP_URL || '',
    publicUrl,
    redirectHosts: (env.REDIRECT_HOSTS || '').split(',').map(host => host.trim().toLowerCase()).filter(Boolean),
    clientIpHeader,
    publicSegmentId: env.RESEND_PUBLIC_SEGMENT_ID || '',
    turnstileSiteKey: env.TURNSTILE_SITE_KEY || '',
    turnstileSecret: env.TURNSTILE_SECRET || '',
    signupOpen: wantsSignup && !signupHeld,
    signupHeld,
    accessibilityEmail,
  }
}

function isOrigin(text: string): boolean {
  if (!URL.canParse(text)) return false
  const { protocol, origin } = new URL(text)
  return (protocol === 'https:' || protocol === 'http:') && origin === text
}

// What the log must never show. The sender isn't here: every subscriber sees it.
export function secretsOf(settings: Settings): string[] {
  const { resendApiKey, geminiMcpUrl, monitorUrl, ownerEmail, resendSegmentId, resendDomainId, publicSegmentId, turnstileSecret } = settings
  return [resendApiKey, geminiMcpUrl, monitorUrl, ownerEmail, resendSegmentId, resendDomainId, publicSegmentId, turnstileSecret].filter(Boolean)
}
