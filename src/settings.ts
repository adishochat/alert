import { isAbsolute } from 'node:path'

export interface Settings {
  dbPath: string; host: string; port: number; mailMode: 'log' | 'resend'; mailFrom: string; ownerEmail: string
  resendApiKey: string; resendDomainId: string; resendSegmentId: string; monitorUrl: string
  claudeBin: string; geminiMcpUrl: string // an empty one turns that engine off
}

const NEEDED_TO_SEND = ['MAIL_FROM', 'OWNER_EMAIL', 'RESEND_API_KEY', 'RESEND_DOMAIN_ID', 'RESEND_SEGMENT_ID']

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

  const missing = mailMode === 'resend' ? NEEDED_TO_SEND.filter(name => !env[name]) : []
  if (missing.length) throw new Error(`Missing settings: ${missing.join(', ')}`)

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
  }
}

// What the log must never show. The sender isn't here: every subscriber sees it.
export function secretsOf(settings: Settings): string[] {
  const { resendApiKey, geminiMcpUrl, monitorUrl, ownerEmail, resendSegmentId, resendDomainId } = settings
  return [resendApiKey, geminiMcpUrl, monitorUrl, ownerEmail, resendSegmentId, resendDomainId].filter(Boolean)
}
