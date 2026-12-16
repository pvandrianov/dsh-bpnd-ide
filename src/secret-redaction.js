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

const SECRET_WORDS = /(?:password|passwd|passphrase|secret|token|api[_-]?key|apikey|access[_-]?key|secret[_-]?key|private[_-]?key|client[_-]?secret|credential|credentials|authorization|auth|mysql[_-]?pwd|service[_-]?role[_-]?key|master[_-]?key|signing[_-]?key|encryption[_-]?key|connection[_-]?string|conn[_-]?str|dsn|database[_-]?url|db[_-]?url|mongo(?:db)?[_-]?(?:uri|url)|postgres(?:ql)?[_-]?(?:url|uri)|redis[_-]?url|jdbc[_-]?url|webhook[_-]?secret|(?:^|[_-])pat(?:$|[_-]))/i

const SECRET_FLAG = '(?:password|passwd|pass|passphrase|secret|token|api[-_]?key|apikey|access[-_]?key|secret[-_]?key|private[-_]?key|client[-_]?secret|credential|credentials|authorization|auth|service[-_]?role[-_]?key|master[-_]?key|signing[-_]?key|encryption[-_]?key|connection[-_]?string|conn[-_]?str|database[-_]?url|db[-_]?url|mongo(?:db)?[-_]?(?:uri|url)|postgres(?:ql)?[-_]?(?:uri|url)|redis[-_]?url|jdbc[-_]?url|dsn|api[-_]?token|access[-_]?token|auth[-_]?token|refresh[-_]?token|personal[-_]?access[-_]?token|bearer[-_]?token|session[-_]?token|id[-_]?token|bot[-_]?token|service[-_]?token)'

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
  const text = String(token)
  const first = text[0]
  const last = text[text.length - 1]
  const prefix = first === '"' || first === "'" ? first : ''
  const suffix = last === '"' || last === "'" ? last : ''
  return `${prefix}${REDACTED}${suffix}`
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
    /(["'])([A-Za-z0-9_.-]+)\1(\s*:\s*)(?:"([^"]*)"|'([^']*)'|([^\s,;{}"'\[\]]+))/g,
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
    /(^|[^A-Za-z0-9_$\r\n])([A-Za-z_][A-Za-z0-9_.-]*)(\s*[:=]\s*)(?:"([^"]*)"|'([^']*)'|([^\s,;{}"'\[\]]+))/gm,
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
    .replace(/\bhf_[A-Za-z0-9]{20,}\b/g, REDACTED)
    .replace(/\bgsk_[A-Za-z0-9]{20,}\b/g, REDACTED)
    .replace(/\bxai-[A-Za-z0-9]{20,}\b/g, REDACTED)
    .replace(/\bpplx-[A-Za-z0-9]{20,}\b/g, REDACTED)
    .replace(/\br8_[A-Za-z0-9]{20,}\b/g, REDACTED)
    .replace(/\bfw_[A-Za-z0-9]{20,}\b/g, REDACTED)
    .replace(/\bsbp_[A-Za-z0-9]{20,}\b/g, REDACTED)
    .replace(/\bnpm_[A-Za-z0-9]{20,}\b/g, REDACTED)
    .replace(/\bdckr_pat_[A-Za-z0-9_-]{20,}\b/g, REDACTED)
    .replace(/\bya29\.[A-Za-z0-9_-]{20,}\b/g, REDACTED)
    .replace(/\bpypi-[A-Za-z0-9_-]{20,}\b/g, REDACTED)
    .replace(/\b(?:sk|rk)_(?:live|test)_[A-Za-z0-9]{10,}\b/g, REDACTED)
    .replace(/\bsk-[A-Za-z0-9_-]{10,}\b/g, REDACTED)
    .replace(/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g, REDACTED)
}

function redactLongFlags(text) {
  return text.replace(
    new RegExp(`(^|\\s)(--?${SECRET_FLAG}(?:=|\\s+))("[^"]*"|'[^']*'|[^\\s;&|]+)`, 'gi'),
    (match, lead, prefix, value) => `${lead}${prefix}${maskToken(value)}`,
  )
}

/** Flags stored as separate JSON-array strings, e.g. ["--token", "secret"]. */
function redactQuotedFlags(text) {
  let result = text.replace(
    new RegExp(`(["'])(--?${SECRET_FLAG})\\1(\\s*,\\s*)(["'])([^"']*)\\4`, 'gi'),
    (match, quote, flag, separator, valueQuote) => `${quote}${flag}${quote}${separator}${valueQuote}${REDACTED}${valueQuote}`,
  )
  result = result.replace(
    new RegExp(`(["'])(--?${SECRET_FLAG})=([^"']*)\\1`, 'gi'),
    (match, quote, flag) => `${quote}${flag}=${REDACTED}${quote}`,
  )
  return result
}

/** Windows `setx KEY value` stores a secret-like environment variable. */
function redactSetx(text) {
  return text.replace(
    /\b(setx)\s+([A-Za-z_][A-Za-z0-9_]*)\s+("[^"]*"|'[^']*'|[^\s&|]+)/gi,
    (match, command, name, value) => {
      if (!secretKey(name)) return match
      return `${command} ${name} ${maskToken(value)}`
    },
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
  text = redactQuotedFlags(text)
  text = redactSetx(text)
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
  text = redactQuotedFlags(text)
  text = redactSetx(text)
  text = redactLongFlags(text)
  text = redactShortFlags(text)
  text = redactKnownTokens(text)
  return text
}
