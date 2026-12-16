/**
 * Heuristic masking of credentials in agent commands and their output.
 *
 * Safe logging is deliberately pattern-based: it recognizes common flag names,
 * secret-like keys, authentication schemes, connection URLs and a few token
 * shapes. A value with no recognizable context cannot be classified as a
 * secret, so this module reduces accidental persistence without promising that
 * every possible secret is removed.
 */

export const REDACTED = '[REDACTED]'

const SECRET_WORDS = /(?:password|passwd|passphrase|secret|token|api[_-]?key|apikey|access[_-]?key|secret[_-]?key|private[_-]?key|client[_-]?secret|credential|credentials|authorization|auth|mysql[_-]?pwd)/i

function secretKey(key) {
  return SECRET_WORDS.test(key)
}

function quotedParts(token) {
  const text = String(token)
  if (text.length >= 2 && (text[0] === '"' || text[0] === "'") && text[text.length - 1] === text[0]) {
    return { quote: text[0], value: text.slice(1, -1) }
  }
  return { quote: '', value: text }
}

function maskToken(token) {
  const parts = quotedParts(token)
  return `${parts.quote}${REDACTED}${parts.quote}`
}

function redactPem(text) {
  return text.replace(
    /-----BEGIN ([A-Z0-9 ]*PRIVATE KEY)-----[\s\S]*?-----END \1-----/g,
    `${REDACTED} PRIVATE KEY`,
  )
}

function redactUrls(text) {
  return text
    .replace(/([a-z][a-z0-9+.-]*:\/\/)([^/\s:@]+):([^/\s@]+)@/gi,
      (match, scheme, user) => `${scheme}${user}:${REDACTED}@`)
    .replace(/(\/\/)([^/\s:@]+):([^/\s@]+)@/g,
      (match, slashes, user) => `${slashes}${user}:${REDACTED}@`)
}

function redactAuthSchemes(text) {
  return text.replace(
    /\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{6,}/gi,
    (match, scheme) => `${scheme} ${REDACTED}`,
  )
}

function redactAuthorizationLines(text) {
  return text.replace(
    /(\b(?:proxy-)?authorization\s*[:=]\s*)[^\r\n]+/gi,
    (match, prefix) => `${prefix}${REDACTED}`,
  )
}

function redactKeyValues(text) {
  let result = text.replace(
    /(["'])([A-Za-z0-9_.-]+)\1(\s*:\s*)(?:"([^"]*)"|'([^']*)'|([^\s,;}]+))/g,
    (match, keyQuote, key, separator, doubleQuoted, singleQuoted) => {
      if (!secretKey(key)) return match
      if (doubleQuoted !== undefined) {
        return `${keyQuote}${key}${keyQuote}${separator}"${REDACTED}"`
      }
      if (singleQuoted !== undefined) {
        return `${keyQuote}${key}${keyQuote}${separator}'${REDACTED}'`
      }
      return `${keyQuote}${key}${keyQuote}${separator}${REDACTED}`
    },
  )
  result = result.replace(
    /(^|[\s,;{[(])([A-Za-z_][A-Za-z0-9_.-]*)(\s*[:=]\s*)(?:"([^"]*)"|'([^']*)'|([^\s,;]+))/gm,
    (match, lead, key, separator, doubleQuoted, singleQuoted) => {
      if (!secretKey(key)) return match
      if (doubleQuoted !== undefined) return `${lead}${key}${separator}"${REDACTED}"`
      if (singleQuoted !== undefined) return `${lead}${key}${separator}'${REDACTED}'`
      return `${lead}${key}${separator}${REDACTED}`
    },
  )
  return result
}

function redactKnownTokens(text) {
  return text
    .replace(/\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/g, REDACTED)
    .replace(/\bgh[pousr]_[A-Za-z0-9]{20,}\b/g, REDACTED)
    .replace(/\bgithub_pat_[A-Za-z0-9_]{20,}\b/g, REDACTED)
    .replace(/\bglpat-[A-Za-z0-9_-]{10,}\b/g, REDACTED)
    .replace(/\bxox[baprs]-[A-Za-z0-9-]{10,}\b/g, REDACTED)
    .replace(/\bAIza[0-9A-Za-z_-]{30,}\b/g, REDACTED)
    .replace(/\b(?:sk|rk)_(?:live|test)_[A-Za-z0-9]{10,}\b/g, REDACTED)
    .replace(/\bsk-[A-Za-z0-9_-]{10,}\b/g, REDACTED)
    .replace(/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g, REDACTED)
}

function redactLongFlags(text) {
  return text.replace(
    /(^|\s)(--?(?:password|passwd|pass|passphrase|secret|token|api[-_]?key|apikey|access[-_]?key|secret[-_]?key|private[-_]?key|client[-_]?secret|credential|credentials|authorization|auth)(?:=|\s+))("[^"]*"|'[^']*'|[^\s;&|]+)/gi,
    (match, lead, prefix, value) => `${lead}${prefix}${maskToken(value)}`,
  )
}

function redactContextFlag(text, program, flag) {
  if (!program.test(text)) return text
  const escaped = flag.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  let result = text.replace(
    new RegExp(`(^|\\s)(${escaped})([^\\s;&|]+)`, 'g'),
    (match, lead, name, value) => {
      if (value.startsWith('=')) return `${lead}${name}=${REDACTED}`
      return `${lead}${name}${maskToken(value)}`
    },
  )
  result = result.replace(
    new RegExp(`(^|\\s)(${escaped})\\s+("[^"]*"|'[^']*'|[^\\s;&|]+)`, 'g'),
    (match, lead, name, value) => `${lead}${name} ${maskToken(value)}`,
  )
  return result
}

function redactShortFlags(text) {
  let result = text
  result = redactContextFlag(result, /\b(?:mysql|mariadb|mysqldump|mariadb-dump)\b/i, '-p')
  result = redactContextFlag(result, /\bsshpass\b/i, '-p')
  result = redactContextFlag(result, /\bredis-cli\b/i, '-a')
  result = redactContextFlag(result, /\bdocker\s+login\b/i, '-p')
  if (/\bcurl\b/i.test(result)) {
    result = result.replace(
      /((?:^|\s)(?:-u|--user|--proxy-user)(?:=|\s+))("[^"]*"|'[^']*'|[^\s;&|]+)/gi,
      (match, prefix, token) => {
        const parts = quotedParts(token)
        const colon = parts.value.indexOf(':')
        if (colon < 0) return match
        const user = parts.value.slice(0, colon)
        const password = parts.value.slice(colon + 1)
        if (password === '') return match
        return `${prefix}${parts.quote}${user}:${REDACTED}${parts.quote}`
      },
    )
  }
  return result
}

/** Mask secrets in a command line before it is written to a log file. */
export function redactCommandText(value) {
  let text = String(value ?? '')
  text = redactPem(text)
  text = redactUrls(text)
  text = redactAuthSchemes(text)
  text = redactLongFlags(text)
  text = redactShortFlags(text)
  text = redactKeyValues(text)
  text = redactKnownTokens(text)
  return text
}

/** Mask secrets in stdout, stderr or an error message before writing it to a log file. */
export function redactOutputText(value) {
  let text = String(value ?? '')
  text = redactPem(text)
  text = redactAuthorizationLines(text)
  text = redactAuthSchemes(text)
  text = redactUrls(text)
  text = redactKeyValues(text)
  text = redactLongFlags(text)
  text = redactShortFlags(text)
  text = redactKnownTokens(text)
  return text
}
