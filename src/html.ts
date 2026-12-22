// The direction marks are what Telegram pages write around mixed Hebrew and English.
const NAMED: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', lrm: '\u200e', rlm: '\u200f' }

function decode(entity: string, name: string): string {
  if (name[0] !== '#') return Object.hasOwn(NAMED, name) ? NAMED[name]! : entity
  const code = name[1] === 'x' || name[1] === 'X' ? parseInt(name.slice(2), 16) : Number(name.slice(1))
  const surrogate = code >= 0xd800 && code <= 0xdfff
  return code > 0 && code <= 0x10ffff && !surrogate ? String.fromCodePoint(code) : entity
}

// Pages are untrusted and large: no tag pattern may run past the next <, or bad markup takes quadratic time.
export function plainText(html: string): string {
  return html
    .replace(/<br\b[^<>]*>|<\/p\s*>/gi, '\n')
    .replace(/<\/?[a-z!][^<>]*>/gi, '')
    .replace(/&(#\d+|#[xX][\da-fA-F]+|[a-zA-Z]+);/g, decode)
    .replace(/\r\n?/g, '\n')
    .replace(/[^\S\n]+/g, ' ')
    .replace(/ ?\n ?/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

const ESCAPES: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }

export function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, char => ESCAPES[char]!)
}

export function cutText(text: string, cut: string[] = []): string {
  const starts = cut.map(phrase => text.indexOf(phrase)).filter(start => start >= 0)
  return text.slice(0, Math.min(text.length, ...starts)).trim()
}
