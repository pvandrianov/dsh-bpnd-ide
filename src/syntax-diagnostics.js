/**
 * Syntax diagnostics for the Lezer-backed languages. They read the parser
 * tree, widen missing-token and unclosed-construct ranges and add the CSS
 * balance check used for the documents that have style blocks. Kept free of
 * DOM and React dependencies so the same code can run in Node tests.
 */

import { ensureSyntaxTree, syntaxTree } from '@codemirror/language'
import { parse as parseJsonc } from 'jsonc-parser'
import { SaxesParser } from 'saxes'
import { parseDocument as parseYaml } from 'yaml'
import less from 'less'

/** Extension of a name, lowercase, without dots. */
function extensionOf(name) {
  const index = name.lastIndexOf('.')
  return index <= 0 ? '' : name.slice(index + 1).toLowerCase()
}

/**
 * Extensions whose CodeMirror language is a real Lezer parser. Legacy stream
 * modes only highlight: they build no syntax tree, so there is nothing to
 * report. SCSS/Less share the CSS parser and would be flagged on nesting and
 * variables; Markdown is permissive.
 */
export const LINT_EXTENSIONS = new Set([
  'c', 'h', 'cc', 'cpp', 'cxx', 'hpp', 'hh', 'hxx',
  'js', 'mjs', 'cjs', 'jsx', 'ts', 'tsx',
  'json', 'jsonc',
  'xml', 'svg', 'csproj', 'xaml', 'props', 'targets', 'ps1xml', 'xsd',
  'html', 'htm',
  'css', 'less',
  'scss', 'sass',
  'yaml', 'yml',
  'php', 'phtml',
  'py', 'pyw', 'pyi',
  'rs', 'go', 'java',
  'cs', 'kt', 'kts', 'swift', 'scala', 'dart', 'groovy', 'gradle',
  'sql', 'toml',
  'ps1', 'psm1', 'psd1', 'bat', 'cmd',
])

/** Extensions shared by C/C++ and Enforce Script, where the C++ grammar lies. */
export const C_FAMILY_EXTENSIONS = new Set(['c', 'h', 'cc', 'cpp', 'cxx', 'hpp', 'hh', 'hxx'])

/** Strong Enforce Script markers; ordinary C++ never uses them. */
export const ENFORCE_MARKER = /\b(?:modded\s+class|proto\s+native|autoptr\s+[A-Za-z_]|class\s+[A-Za-z_]\w*\s+extends\b|override\s+(?:void|bool|int|float|string|vector|array)\b)/

export const LINT_MAX_CHARS = 400000
export const LINT_MAX_DIAGNOSTICS = 200
export const LINT_PARSE_BUDGET_MS = 400
export const LINT_DELAY_MS = 500

/** Extensions whose whole document is XML. */
const XML_EXTENSIONS = new Set(['xml', 'svg', 'csproj', 'xaml', 'props', 'targets', 'ps1xml', 'xsd'])

/** Opening characters of constructs whose unclosed form confuses a parser. */
const OPENING_CHARS = new Set(['{', '(', '[', '"', "'", '`', '<'])

/**
 * Lezer's C++ grammar has no list-initialization after a declarator: it reads
 * `std::vector<int> numbers{5, 3, 8, 1};` as a function definition whose body
 * is the braced list, and then reports a missing token right before `}`.
 * That recovery point is a grammar artefact, not a syntax error, so it is
 * dropped. A real function body is never mistaken for it: a real body holds
 * statements (`;`, nested blocks), while this mis-parse holds a bare comma
 * list with no statement terminator.
 */
function braceInitArtefact(state, node, path) {
  if (!C_FAMILY_EXTENSIONS.has(extensionOf(path))) return false
  if (node.to > node.from) return false
  const expression = node.node.parent
  if (expression === null || expression.name !== 'ExpressionStatement') return false
  const body = expression.parent
  if (body === null || body.name !== 'CompoundStatement') return false
  if (state.doc.sliceString(body.from, body.from + 1) !== '{') return false
  const declaration = body.parent
  if (declaration === null || declaration.name !== 'FunctionDefinition') return false
  // The recovery point sits on the closing brace of the braced list.
  if (node.from !== body.to - 1) return false
  return !state.doc.sliceString(body.from + 1, body.to - 1).includes(';')
}

/**
 * A missing closing token is often reported at the end of the enclosing
 * construct (when the parser gives up), not where the opening token is.
 * Find the innermost construct that ends exactly at the error position and
 * starts with an opening bracket or quote; that is the likely culprit.
 */
function unclosedConstruct(state, tree, pos) {
  let node = tree.resolveInner(pos, -1)
  for (let depth = 0; node !== null && depth < 20; depth += 1) {
    if (node.from < pos && node.to === pos && node.to - node.from > 1) {
      // The whole document starts with `<` or `{` too; never blame it.
      if (node.name !== 'Document' && node.name !== 'Program') {
        const first = state.doc.sliceString(node.from, node.from + 1)
        if (OPENING_CHARS.has(first)) return { from: node.from, to: node.from + 1 }
      }
    }
    node = node.parent
  }
  return null
}

/**
 * A parser reports a missing token where it noticed the absence — usually
 * the start of the next token — while the typo sits after the previous
 * token. Point the underline at that previous token: the marker then stays
 * on the line that needs the fix, and the tooltip says what happened.
 */
function missingTokenRange(state, from) {
  const doc = state.doc
  let point = from
  while (point > 0 && /\s/u.test(doc.sliceString(point - 1, point))) point -= 1
  if (point === 0) return doc.length === 0 ? null : { from: 0, to: Math.min(1, doc.length) }
  let start = point
  while (start > 0 && !/\s/u.test(doc.sliceString(start - 1, start))) start -= 1
  // A minified or very long token is not worth underlining whole.
  if (point - start > 60) return { from: point - 1, to: point }
  return { from: start, to: point }
}

/**
 * JSON parsers often flag the value after a missing comma instead of the
 * comma itself. When the error starts a new line and the previous line ends
 * with a value (not `,`, `[`, `{` or `:`), the intended fix is at the end of
 * the previous line.
 */
function jsonMissingCommaRange(state, from) {
  const doc = state.doc
  const line = doc.lineAt(from)
  if (line.number <= 1) return null
  // Only when the error token is the first thing on its line.
  if (doc.sliceString(line.from, from).trim() !== '') return null
  const previous = doc.line(line.number - 1)
  let end = previous.to
  while (end > previous.from && /\s/u.test(doc.sliceString(end - 1, end))) end -= 1
  if (end === previous.from) return null
  const last = doc.sliceString(end - 1, end)
  if (last === ',' || last === '[' || last === '{' || last === ':') return null
  let start = end
  while (start > previous.from && !/\s/u.test(doc.sliceString(start - 1, start))) start -= 1
  if (end - start > 60) return { from: end - 1, to: end }
  return { from: start, to: end }
}

/** Extensions whose CSS braces are checked separately from the parser. */
const CSS_EXTENSIONS = new Set(['css'])
const STYLE_BLOCK_EXTENSIONS = new Set(['html', 'htm', 'svg', 'php', 'phtml'])

/** The whole `.css` document, or every `<style>` body of an HTML-like one. */
function cssRegionsOf(doc, extension) {
  if (!CSS_EXTENSIONS.has(extension) && !STYLE_BLOCK_EXTENSIONS.has(extension)) return []
  const text = doc.toString()
  if (CSS_EXTENSIONS.has(extension)) return [{ from: 0, to: text.length }]
  const lower = text.toLowerCase()
  const regions = []
  let index = 0
  for (;;) {
    const open = lower.indexOf('<style', index)
    if (open < 0) break
    const after = lower[open + 6]
    if (after !== '>' && after !== ' ' && after !== '\n' && after !== '\r' && after !== '\t') {
      index = open + 6
      continue
    }
    const openEnd = lower.indexOf('>', open)
    if (openEnd < 0) break
    const start = openEnd + 1
    const close = lower.indexOf('</style>', start)
    const end = close < 0 ? text.length : close
    regions.push({ from: start, to: end })
    if (close < 0) break
    index = close + 8
  }
  return regions
}

/**
 * The parser reports one recovery point for several missing closing braces
 * and may skip the outer ones. A plain balance scan over the CSS region
 * finds every unclosed `{`, while comments and strings are skipped.
 */
function unclosedCssBraces(doc, extension) {
  const positions = []
  for (const region of cssRegionsOf(doc, extension)) {
    const text = doc.sliceString(region.from, region.to)
    const stack = []
    let index = 0
    while (index < text.length) {
      const char = text[index]
      if (char === '/' && text[index + 1] === '*') {
        const end = text.indexOf('*/', index + 2)
        if (end < 0) break
        index = end + 2
        continue
      }
      if (char === '"' || char === "'") {
        const quote = char
        index += 1
        while (index < text.length) {
          if (text[index] === '\\') { index += 2; continue }
          if (text[index] === quote) { index += 1; break }
          index += 1
        }
        continue
      }
      if (char === '{') stack.push(region.from + index)
      else if (char === '}' && stack.length > 0) stack.pop()
      index += 1
    }
    positions.push(...stack)
  }
  return positions
}

/** Extensions handled by the Python indentation pass. */
const PYTHON_EXTENSIONS = new Set(['py', 'pyw', 'pyi'])

/** Visual width of a line's leading whitespace, using Python's tab stops. */
function indentationColumns(text) {
  let columns = 0
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index]
    if (char === ' ') columns += 1
    else if (char === '\t') columns = (Math.floor(columns / 8) + 1) * 8
    else break
  }
  return columns
}

/**
 * Lezer's Python grammar accepts a one-line suite followed by an indented
 * line: `class Store:f` is a class with the inline statement `f`, and the
 * indented `def` below it becomes a top-level function. CPython rejects
 * that with an IndentationError. A Body node tells us where the colon is;
 * if code follows on the same physical line, the suite is inline and the
 * next non-blank, non-comment line cannot be more indented than its header.
 * The inline suite is what closed the block, so point at it rather than only
 * at the indentation of the following line.
 */
function pythonInlineSuiteIndents(state, tree) {
  const doc = state.doc
  const found = []
  tree.iterate({
    enter(node) {
      if (node.name !== 'Body') return
      if (doc.sliceString(node.from, node.from + 1) !== ':') return
      const header = doc.lineAt(node.from)
      const rest = doc.sliceString(node.from + 1, header.to)
      const stripped = rest.trimStart()
      // No code before the newline: this is a normal indented block.
      if (stripped === '' || stripped.startsWith('#')) return
      const lastLine = node.to > node.from ? doc.lineAt(node.to - 1) : header
      let lineNumber = lastLine.number + 1
      while (lineNumber <= doc.lines) {
        const line = doc.line(lineNumber)
        const candidate = line.text.trimStart()
        if (candidate === '' || candidate.startsWith('#')) {
          lineNumber += 1
          continue
        }
        if (indentationColumns(line.text) > indentationColumns(header.text)) {
          let from = node.from + 1
          while (from < node.to && /[ \t]/u.test(doc.sliceString(from, from + 1))) from += 1
          let to = node.to
          while (to > from && /\s/u.test(doc.sliceString(to - 1, to))) to -= 1
          if (to > from) found.push({ from, to, headerLine: header.number })
        }
        break
      }
    },
  })
  return found
}

/**
 * CPython's indentation rules that the Lezer grammar used for highlighting
 * does not enforce: the first statement must start at column zero, an
 * increase is allowed only after a suite header, and a dedent must return
 * to an existing indentation level. Lines inside brackets, strings, or
 * backslash continuations are not new logical lines. Blank and comment-only
 * lines do not affect indentation.
 *
 * `inlineHeaders` names the headers already reported by the more specific
 * inline-suite rule, so that one mistake gets one diagnostic.
 */
export function pythonIndentationErrors(state, inlineHeaders) {
  const doc = state.doc
  const found = []
  const indents = [0]
  let expectIndent = false
  let bracketDepth = 0
  let tripleQuote = ''
  let backslashContinues = false
  let lastCodeChar = ''
  let logicalStartLine = 0
  let previousLogicalStartLine = 0

  const report = (line, message) => {
    const text = line.text
    let width = 0
    while (width < text.length && (text[width] === ' ' || text[width] === '\t')) width += 1
    found.push({ from: line.from, to: line.from + Math.max(1, width), message })
  }

  for (let lineNumber = 1; lineNumber <= doc.lines; lineNumber += 1) {
    const line = doc.line(lineNumber)
    const text = line.text
    const logicalStart = bracketDepth === 0 && tripleQuote === '' && !backslashContinues
    let index = 0

    if (logicalStart) {
      const leading = /^[ \t]*/u.exec(text)?.[0] ?? ''
      index = leading.length
      const first = text[index]
      if (first === undefined || first === '#') continue

      const columns = indentationColumns(text)
      const top = indents[indents.length - 1]
      let message = ''
      if (columns > top) {
        if (!expectIndent && !inlineHeaders.has(previousLogicalStartLine)) {
          message = 'syntaxErrorUnexpectedIndent'
        }
        // Keep the encountered level even when it was invalid, so the rest
        // of the file does not produce a cascade of dedent errors.
        indents.push(columns)
      } else if (columns < top) {
        while (indents.length > 1 && indents[indents.length - 1] > columns) indents.pop()
        if (indents[indents.length - 1] !== columns) {
          message = 'syntaxErrorUnindent'
          // Adopt the unmatched level so later valid methods of the same
          // scope do not repeat the same dedent diagnostic.
          indents.push(columns)
        } else if (expectIndent) {
          message = 'syntaxErrorExpectedBlock'
        }
      } else if (expectIndent) {
        message = 'syntaxErrorExpectedBlock'
      }
      if (message !== '') report(line, message)

      expectIndent = false
      logicalStartLine = lineNumber
      lastCodeChar = ''
    }

    while (index < text.length) {
      if (tripleQuote !== '') {
        let cursor = index
        let close = -1
        while (cursor < text.length) {
          if (text[cursor] === '\\') {
            cursor += 2
            continue
          }
          if (text.startsWith(tripleQuote, cursor)) {
            close = cursor
            break
          }
          cursor += 1
        }
        if (close < 0) {
          lastCodeChar = tripleQuote[0]
          index = text.length
          break
        }
        index = close + 3
        lastCodeChar = text[close]
        tripleQuote = ''
        continue
      }

      const char = text[index]
      if (char === '#') break
      if (char === '"' || char === "'") {
        if (text.startsWith(char.repeat(3), index)) {
          const delimiter = char.repeat(3)
          let cursor = index + 3
          let close = -1
          while (cursor < text.length) {
            if (text[cursor] === '\\') {
              cursor += 2
              continue
            }
            if (text.startsWith(delimiter, cursor)) {
              close = cursor
              break
            }
            cursor += 1
          }
          lastCodeChar = char
          if (close < 0) {
            tripleQuote = delimiter
            index = text.length
            break
          }
          index = close + 3
          continue
        }
        let cursor = index + 1
        let closed = false
        while (cursor < text.length) {
          if (text[cursor] === '\\') {
            cursor += 2
            continue
          }
          if (text[cursor] === char) {
            cursor += 1
            closed = true
            break
          }
          cursor += 1
        }
        lastCodeChar = char
        index = closed ? cursor : text.length
        continue
      }

      if (char === '(' || char === '[' || char === '{') bracketDepth += 1
      else if ((char === ')' || char === ']' || char === '}') && bracketDepth > 0) bracketDepth -= 1
      if (!/\s/u.test(char)) lastCodeChar = char
      index += 1
    }

    backslashContinues = tripleQuote === '' && lastCodeChar === '\\'
    if (tripleQuote === '' && bracketDepth === 0 && !backslashContinues) {
      expectIndent = lastCodeChar === ':'
      previousLogicalStartLine = logicalStartLine
    }
  }

  return found
}

/**
 * Strict JSON diagnostics from the parser that understands comments and
 * trailing commas. `JSON.parse` remains the validity authority for `.json`;
 * jsonc-parser supplies the offsets and the offending ranges. JSONC permits
 * comments and trailing commas like the files VS Code calls JSON with
 * comments, while `.json` stays strict.
 */
function jsonDiagnostics(state, tree, t, extension) {
  const doc = state.doc
  const text = doc.toString()
  if (text.trim() === '') return []
  const jsonc = extension === 'jsonc'

  let invalidJson = false
  if (!jsonc) {
    try {
      JSON.parse(text)
    } catch {
      invalidJson = true
    }
    // The platform parser is the last word for strict JSON.
    if (!invalidJson) return []
  }

  const errors = []
  try {
    parseJsonc(text, errors, {
      allowTrailingComma: jsonc,
      disallowComments: !jsonc,
      allowEmptyContent: true,
    })
  } catch {
    // Fall through to the validity fallback below.
  }

  if (errors.length === 0) {
    if (jsonc || !invalidJson) return []
    // JSON.parse rejected the text but the locator found nothing (a parser
    // difference or a future V8 diagnostic). Still report an error.
    const first = text.search(/\S/u)
    const from = first < 0 ? 0 : first
    return [{ from, to: Math.min(doc.length, from + 1), severity: 'error', message: t('syntaxError') }]
  }

  const found = []
  const seen = new Set()
  for (const error of errors) {
    if (found.length >= LINT_MAX_DIAGNOSTICS) break
    let from = Math.max(0, Math.min(error.offset, doc.length))
    let to = Math.max(from, Math.min(error.offset + error.length, doc.length))
    let message = 'syntaxError'
    const blank = to <= from || /^\s*$/u.test(doc.sliceString(from, to))
    if (!blank) {
      const range = jsonMissingCommaRange(state, from)
      if (range !== null) {
        from = range.from
        to = range.to
        message = 'syntaxErrorMissing'
      }
    } else {
      const opening = unclosedConstruct(state, tree, from)
      if (opening !== null) {
        from = opening.from
        to = opening.to
        message = 'syntaxErrorUnclosed'
      } else {
        const range = missingTokenRange(state, from)
        if (range === null) continue
        from = range.from
        to = range.to
        message = 'syntaxErrorMissing'
      }
    }
    if (to <= from) continue
    const key = `${from}:${to}`
    if (seen.has(key)) continue
    seen.add(key)
    found.push({ from, to, severity: 'error', message: t(message) })
  }
  found.sort((left, right) => left.from - right.from || left.to - right.to)
  return found
}

/**
 * XML well-formedness via saxes. The Lezer grammar used for highlighting is
 * deliberately forgiving and accepts mismatched tags, unused roots and
 * duplicate attributes; the SAX parser reports those as errors with a
 * line:column prefix. The user-facing wording stays generic and localized.
 */
function xmlDiagnostics(state, t) {
  const doc = state.doc
  const text = doc.toString()
  if (text.trim() === '') return []
  const parser = new SaxesParser({ xmlns: false })
  const errors = []
  parser.on('error', (error) => {
    errors.push(error)
    try {
      parser.resume()
    } catch {
      // A resume may still fail for some fatal parser states; the collected
      // error is enough.
    }
  })
  try {
    parser.write(text)
    parser.close()
  } catch (error) {
    if (errors.length === 0) errors.push(error)
  }

  const found = []
  const seen = new Set()
  for (const error of errors) {
    if (found.length >= LINT_MAX_DIAGNOSTICS) break
    const match = /^(\d+):(\d+):/u.exec(String(error?.message ?? ''))
    let from = 0
    if (match !== null) {
      const lineNumber = Number(match[1])
      if (lineNumber >= 1 && lineNumber <= doc.lines) {
        const line = doc.line(lineNumber)
        const column = Math.max(1, Number(match[2]))
        from = Math.min(line.to, line.from + column - 1)
      }
    }
    if (from >= doc.length) from = Math.max(0, doc.length - 1)
    const to = Math.min(doc.length, from + 1)
    if (to <= from) continue
    const key = `${from}:${to}`
    if (seen.has(key)) continue
    seen.add(key)
    found.push({ from, to, severity: 'error', message: t('syntaxError') })
  }
  found.sort((left, right) => left.from - right.from || left.to - right.to)
  return found
}

/**
 * YAML structure errors from the yaml package: bad indentation, tabs used
 * for indentation, duplicate keys, unterminated flow collections and quotes.
 */
function yamlDiagnostics(state, t) {
  const doc = state.doc
  const text = doc.toString()
  if (text.trim() === '') return []
  let parsed
  try {
    parsed = parseYaml(text, { prettyErrors: false, uniqueKeys: true, strict: true })
  } catch (error) {
    return [{ from: 0, to: Math.min(1, doc.length), severity: 'error', message: t('syntaxError') }]
  }
  const errors = Array.isArray(parsed?.errors) ? parsed.errors : []
  const found = []
  const seen = new Set()
  for (const error of errors) {
    if (found.length >= LINT_MAX_DIAGNOSTICS) break
    const pos = Array.isArray(error?.pos) ? error.pos : null
    let from = pos ? Math.max(0, Math.min(Number(pos[0]), doc.length)) : 0
    let to = pos ? Math.max(0, Math.min(Number(pos[1]), doc.length)) : Math.min(1, doc.length)
    if (!Number.isFinite(from)) from = 0
    if (!Number.isFinite(to) || to <= from) to = Math.min(doc.length, from + 1)
    if (from >= doc.length) {
      from = Math.max(0, doc.length - 1)
      to = doc.length
    }
    if (to <= from) continue
    const key = `${from}:${to}`
    if (seen.has(key)) continue
    seen.add(key)
    found.push({ from, to, severity: 'error', message: t('syntaxError') })
  }
  found.sort((left, right) => left.from - right.from || left.to - right.to)
  return found
}

/**
 * Less is validated with the actual Less parser because the Lezer grammar
 * rejects valid parent-selector suffixes such as `&__title`. The parser's
 * callback API runs synchronously; it reports the first error with a
 * zero-based index in the source.
 */
function lessDiagnostics(state, t) {
  const doc = state.doc
  const text = doc.toString()
  if (text.trim() === '') return []
  let failure
  try {
    less.parse(text, {}, (error) => {
      if (error) failure = error
    })
  } catch (error) {
    failure = error
  }
  if (!failure) return []
  let from = Number.isFinite(failure.index) ? failure.index : 0
  from = Math.max(0, Math.min(from, doc.length))
  if (from >= doc.length) from = Math.max(0, doc.length - 1)
  const to = Math.min(doc.length, from + 1)
  return [{ from, to, severity: 'error', message: t('syntaxError') }]
}

/**
 * Syntax diagnostics of the active document, read from the Lezer tree that
 * already backs highlighting. A zero-length or whitespace-only error node is
 * a missing token; it is shown at the end of the preceding token.
 */
export function syntaxDiagnostics(state, t, path) {
  const length = state.doc.length
  if (length === 0 || length > LINT_MAX_CHARS) return []
  const extension = extensionOf(path)
  let tree
  try {
    tree = ensureSyntaxTree(state, length, LINT_PARSE_BUDGET_MS) ?? syntaxTree(state)
  } catch {
    return []
  }
  if (tree === null || tree === undefined) return []
  if (extension === 'json' || extension === 'jsonc') {
    return jsonDiagnostics(state, tree, t, extension)
  }
  if (XML_EXTENSIONS.has(extension)) {
    const found = xmlDiagnostics(state, t)
    // SVG may carry a stylesheet; keep the CSS balance check for it.
    if (extension === 'svg') {
      for (const from of unclosedCssBraces(state.doc, extension)) {
        if (found.length >= LINT_MAX_DIAGNOSTICS) break
        const key = `${from}:${from + 1}`
        if (found.some((item) => item.from === from && item.to === from + 1)) continue
        found.push({ from, to: from + 1, severity: 'error', message: t('syntaxErrorUnclosed') })
      }
    }
    found.sort((left, right) => left.from - right.from || left.to - right.to)
    return found
  }
  if (extension === 'yaml' || extension === 'yml') {
    return yamlDiagnostics(state, t)
  }
  if (extension === 'less') {
    return lessDiagnostics(state, t)
  }
  const found = []
  const seen = new Set()
  tree.iterate({
    enter(node) {
      if (!node.type.isError || found.length >= LINT_MAX_DIAGNOSTICS) return
      let from = node.from
      let to = node.to
      const blank = to <= from || /^\s*$/u.test(state.doc.sliceString(from, to))
      // `Type name{a, b}` parses as a function definition in Lezer's C++
      // grammar and leaves a phantom missing token before `}`.
      if (blank && braceInitArtefact(state, node, path)) return
      let missing = false
      let unclosed = false
      if (blank) {
        const opening = unclosedConstruct(state, tree, from)
        if (opening !== null) {
          from = opening.from
          to = opening.to
          unclosed = true
        } else {
          const range = missingTokenRange(state, from)
          if (range === null) return
          from = range.from
          to = range.to
          missing = true
        }
      }
      const key = `${from}:${to}`
      if (seen.has(key)) return
      seen.add(key)
      found.push({
        from,
        to,
        severity: 'error',
        message: t(unclosed ? 'syntaxErrorUnclosed' : missing ? 'syntaxErrorMissing' : 'syntaxError'),
      })
    },
  })
  if (PYTHON_EXTENSIONS.has(extension)) {
    const inlineRanges = pythonInlineSuiteIndents(state, tree)
    for (const range of inlineRanges) {
      if (found.length >= LINT_MAX_DIAGNOSTICS) break
      const key = `${range.from}:${range.to}`
      const existing = found.find((item) => item.from === range.from && item.to === range.to)
      if (existing !== undefined) {
        // Lezer may already flag the inline suite as a missing token. The
        // contextual explanation is more useful than the generic message.
        existing.message = t('syntaxErrorInlineSuite')
        continue
      }
      if (seen.has(key)) continue
      // The grammar can report a recovery node on the same offending line;
      // one diagnostic for the indentation is enough.
      if (found.some((item) => item.from <= range.to && range.from <= item.to)) continue
      seen.add(key)
      found.push({
        from: range.from,
        to: range.to,
        severity: 'error',
        message: t('syntaxErrorInlineSuite'),
      })
    }
    for (const issue of pythonIndentationErrors(state, new Set(inlineRanges.map((range) => range.headerLine)))) {
      if (found.length >= LINT_MAX_DIAGNOSTICS) break
      const key = `${issue.from}:${issue.to}`
      if (seen.has(key)) continue
      if (found.some((item) => item.from <= issue.to && issue.from <= item.to)) continue
      seen.add(key)
      found.push({
        from: issue.from,
        to: issue.to,
        severity: 'error',
        message: t(issue.message),
      })
    }
  }
  // The tree reports one recovery point even when two blocks lost their
  // closing brace; the CSS balance scan recovers the outer one as well.
  for (const from of unclosedCssBraces(state.doc, extension)) {
    if (found.length >= LINT_MAX_DIAGNOSTICS) break
    const key = `${from}:${from + 1}`
    if (seen.has(key)) continue
    seen.add(key)
    found.push({
      from,
      to: from + 1,
      severity: 'error',
      message: t('syntaxErrorUnclosed'),
    })
  }
  found.sort((left, right) => left.from - right.from || left.to - right.to)
  return found
}

/** Whether this path gets syntax diagnostics at all. */
export function lintEnabledFor(path) {
  return LINT_EXTENSIONS.has(extensionOf(path))
}
