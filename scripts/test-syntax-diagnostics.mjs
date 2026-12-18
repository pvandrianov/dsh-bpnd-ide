/**
 * Regression tests for the Lezer-backed syntax diagnostics.
 *
 * Valid sample files must stay clean; removing or doubling a closing bracket
 * must produce a diagnostic. These are the first automated checks for the
 * diagnostics engine, so they exercise the same exported function the editor
 * calls instead of a separate parser walk.
 */
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'

import { EditorState } from '@codemirror/state'
import { json as jsonLanguage } from '@codemirror/lang-json'
import { python } from '@codemirror/lang-python'
import { rust } from '@codemirror/lang-rust'
import { go } from '@codemirror/lang-go'
import { java } from '@codemirror/lang-java'

import { lintEnabledFor, syntaxDiagnostics } from '../src/syntax-diagnostics.js'

const t = (key) => key

// The Python sample in tmp/code_examples is intentionally edited by hand
// during manual testing (e.g. to try an indentation error), so keep the
// diagnostic fixture here instead of depending on that mutable file.
const PYTHON_SAMPLE = [
  'class Store:',
  '    def __init__(self, name):',
  '        self.name = name',
  '        self.items = []',
  '',
  '    def add(self, sku, qty=1):',
  '        record = {"sku": sku, "qty": qty}',
  '        print(record)',
  '        return record',
  '',
  'store = Store("demo")',
  'print(store.add("A-1", 2))',
  '',
].join('\n')

const languages = [
  { name: 'Python', file: 'sample.py', source: PYTHON_SAMPLE, extensions: ['py', 'pyw', 'pyi'], language: python() },
  { name: 'Rust', file: 'lib.rs', extensions: ['rs'], language: rust() },
  { name: 'Go', file: 'main.go', extensions: ['go'], language: go() },
  { name: 'Java', file: 'Main.java', extensions: ['java'], language: java() },
]

const mutations = [
  {
    name: 'missing final closing brace',
    mutate(text) {
      const index = text.lastIndexOf('}')
      return index < 0 ? null : `${text.slice(0, index)}${text.slice(index + 1)}`
    },
  },
  {
    name: 'extra closing brace at the end',
    mutate: (text) => `${text}\n}\n`,
  },
  {
    name: 'missing final closing parenthesis',
    mutate(text) {
      const index = text.lastIndexOf(')')
      return index < 0 ? null : `${text.slice(0, index)}${text.slice(index + 1)}`
    },
  },
  {
    name: 'extra closing parenthesis at the end',
    mutate: (text) => `${text}\n)\n`,
  },
]

let checks = 0
const check = (label, fn) => {
  fn()
  checks += 1
  console.log('ok', label)
}

for (const caseInfo of languages) {
  for (const extension of caseInfo.extensions) {
    check(`${caseInfo.name}: .${extension} is lint-enabled`, () => {
      assert.equal(lintEnabledFor(`sample.${extension}`), true)
    })
  }

  const source = caseInfo.source
    ?? await readFile(new URL(`../../tmp/code_examples/${caseInfo.file}`, import.meta.url), 'utf8')
  const diagnose = (text) => syntaxDiagnostics(
    EditorState.create({ doc: text, extensions: [caseInfo.language] }),
    t,
    caseInfo.file,
  )

  check(`${caseInfo.name}: valid sample has no diagnostics`, () => {
    assert.deepEqual(diagnose(source), [])
  })

  for (const mutation of mutations) {
    const text = mutation.mutate(source)
    check(`${caseInfo.name}: ${mutation.name} is reported`, () => {
      assert.ok(text !== null, 'mutation is not applicable to this sample')
      const diagnostics = diagnose(text)
      assert.ok(diagnostics.length > 0, 'expected at least one diagnostic')
      assert.ok(diagnostics.every((item) => item.severity === 'error'))
    })
  }
}

const diagnosePython = (text) => syntaxDiagnostics(
  EditorState.create({ doc: text, extensions: [python()] }),
  t,
  'sample.py',
)

for (const [name, text] of [
  ['one-line suite followed by a top-level statement', 'if True: pass\nprint(1)\n'],
  ['one-line suite followed by else', 'if True: pass\nelse: pass\n'],
  ['comment line between a suite and the next statement', 'if True: pass\n    # comment\nprint(1)\n'],
  ['normal indented block', 'def f():\n    if True:\n        x = 1\n    y = 2\n'],
  ['one-line suite with a parenthesized continuation', 'if True: x = (\n    1 +\n    2\n)\n'],
]) {
  check(`Python: ${name} is valid`, () => {
    assert.deepEqual(diagnosePython(text), [])
  })
}

for (const [name, text] of [
  ['inline suite followed by an indented class member', 'class Store:f\n    def __init__(self, name):\n        self.name = name\n'],
  ['inline suite followed by an indented statement', 'if True: pass\n    x = 1\n'],
  ['nested inline suite followed by an extra indent', 'def f():\n    if True: pass\n        x = 1\n'],
]) {
  check(`Python: ${name} is reported`, () => {
    const diagnostics = diagnosePython(text)
    assert.ok(diagnostics.some((item) => item.message === 'syntaxErrorInlineSuite'))
  })
}

check('Python: inline suite error points at the inline statement', () => {
  const text = 'class Store:f\n    def __init__(self, name):\n        pass\n'
  const diagnostics = diagnosePython(text)
  assert.equal(diagnostics.length, 1)
  assert.equal(diagnostics[0].message, 'syntaxErrorInlineSuite')
  const state = EditorState.create({ doc: text })
  const line = state.doc.lineAt(diagnostics[0].from)
  assert.equal(line.number, 1)
  assert.equal(text.slice(diagnostics[0].from, diagnostics[0].to), 'f')
})

for (const [name, text] of [
  ['nested block and dedent', 'def f():\n    if True:\n        x = 1\n    return x\n'],
  ['blank line and comment inside a block', 'if True:\n    # comment\n\n    x = 1\n'],
  ['bracketed continuation across lines', 'if (\n    True\n):\n    x = 1\n'],
  ['multiline string with indented content', 'x = """a\n    b\n"""\ny = 1\n'],
  ['backslash continuation', 'x = 1 + \\\n    2\n'],
  ['else after a block', 'if True:\n    x = 1\nelse:\n    y = 2\n'],
]) {
  check(`Python indentation: ${name} is valid`, () => {
    assert.deepEqual(diagnosePython(text), [])
  })
}

check('Python indentation: extra indent at top level is reported', () => {
  const diagnostics = diagnosePython('  x = 1\n')
  assert.equal(diagnostics.length, 1)
  assert.equal(diagnostics[0].message, 'syntaxErrorUnexpectedIndent')
})

check('Python indentation: dedent to a non-matching level is reported', () => {
  const text = 'class Store:\n     def __init___(self, name):\n        self.name = name\n        self.items = []\n\n    def add(self, sku, qty=1):\n        if qty <= 0:\n            raise ValueError("bad")\n'
  const diagnostics = diagnosePython(text)
  assert.equal(diagnostics.length, 1)
  assert.equal(diagnostics[0].message, 'syntaxErrorUnindent')
  const state = EditorState.create({ doc: text })
  assert.equal(state.doc.lineAt(diagnostics[0].from).number, 6)
})

check('Python indentation: missing block after a colon is reported', () => {
  const diagnostics = diagnosePython('if True:\nx = 1\n')
  assert.ok(diagnostics.some((item) => item.message === 'syntaxErrorExpectedBlock'))
})

const diagnoseJson = (text, extension = 'json') => syntaxDiagnostics(
  EditorState.create({ doc: text, extensions: [jsonLanguage()] }),
  t,
  `sample.${extension}`,
)

check('JSON: .jsonc is lint-enabled', () => {
  assert.equal(lintEnabledFor('settings.jsonc'), true)
})

check('JSON and JSONC: valid documents have no diagnostics', () => {
  assert.deepEqual(diagnoseJson('{"a": [1, 2]}\n'), [])
  assert.deepEqual(diagnoseJson('{\n  // comment\n  "a": 1,\n}\n', 'jsonc'), [])
})

check('JSON: a missing comma is moved to the end of the previous value', () => {
  const text = '{\n  "a": 1\n  "b": 2\n}\n'
  const diagnostics = diagnoseJson(text)
  assert.equal(diagnostics.length, 1)
  assert.equal(diagnostics[0].message, 'syntaxErrorMissing')
  const state = EditorState.create({ doc: text })
  assert.equal(state.doc.lineAt(diagnostics[0].from).number, 2)
  assert.equal(text.slice(diagnostics[0].from, diagnostics[0].to), '1')
})

check('JSON: a missing closing brace is reported', () => {
  const diagnostics = diagnoseJson('{\n  "a": 1\n')
  assert.equal(diagnostics.length, 1)
  assert.equal(diagnostics[0].message, 'syntaxErrorUnclosed')
})

check('JSON: comments and a trailing comma are errors in .json', () => {
  assert.ok(diagnoseJson('{\n  // comment\n  "a": 1\n}\n').some((item) => item.message === 'syntaxError'))
  assert.ok(diagnoseJson('{\n  "a": 1,\n}\n').some((item) => item.message === 'syntaxError'))
})

check('JSONC: an invalid value is reported', () => {
  const diagnostics = diagnoseJson('{"a": true x}\n', 'jsonc')
  assert.equal(diagnostics.length, 1)
  assert.equal(diagnostics[0].message, 'syntaxError')
})

console.log(`syntax diagnostics: ${checks} checks passed`)
