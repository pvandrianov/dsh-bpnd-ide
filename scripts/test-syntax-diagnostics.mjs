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
import { python } from '@codemirror/lang-python'
import { rust } from '@codemirror/lang-rust'
import { go } from '@codemirror/lang-go'
import { java } from '@codemirror/lang-java'

import { lintEnabledFor, syntaxDiagnostics } from '../src/syntax-diagnostics.js'

const t = (key) => key

const languages = [
  { name: 'Python', file: 'script.py', extensions: ['py', 'pyw', 'pyi'], language: python() },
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

  const source = await readFile(new URL(`../../tmp/code_examples/${caseInfo.file}`, import.meta.url), 'utf8')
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

console.log(`syntax diagnostics: ${checks} checks passed`)
