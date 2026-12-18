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
import { LRLanguage } from '@codemirror/language'
import { json as jsonLanguage } from '@codemirror/lang-json'
import { css as cssLanguage } from '@codemirror/lang-css'
import { xml as xmlLanguage } from '@codemirror/lang-xml'
import { yaml as yamlLanguage } from '@codemirror/lang-yaml'
import { python } from '@codemirror/lang-python'
import { rust } from '@codemirror/lang-rust'
import { go } from '@codemirror/lang-go'
import { java } from '@codemirror/lang-java'
import { sass } from '@codemirror/lang-sass'
import { powershell } from '@exercism/codemirror-lang-powershell'
import { batch } from '@exercism/codemirror-lang-batch'
import { csharp } from '@exercism/codemirror-lang-csharp'
import { kotlin } from '@codincod/codemirror-lang-kotlin'
import { swift } from '@codincod/codemirror-lang-swift'
import { scala } from '@codincod/codemirror-lang-scala'
import { dart } from '@codincod/codemirror-lang-dart'
import { groovy } from 'codemirror-lang-groovy'
import { sql } from '@codemirror/lang-sql'
import { parser as tomlParser } from 'lezer-toml'

import { lintEnabledFor, syntaxDiagnostics } from '../src/syntax-diagnostics.js'

const t = (key) => key
const tomlLanguage = LRLanguage.define({ parser: tomlParser })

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
  { name: 'Kotlin', file: 'app.kt', extensions: ['kt', 'kts'], language: kotlin() },
  { name: 'Swift', file: 'app.swift', extensions: ['swift'], language: swift() },
  { name: 'Scala', file: 'app.scala', extensions: ['scala'], language: scala() },
  { name: 'Dart', file: 'app.dart', extensions: ['dart'], language: dart() },
  { name: 'Groovy', file: 'app.groovy', extensions: ['groovy', 'gradle'], language: groovy() },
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

const diagnoseWith = (language, text, file) => syntaxDiagnostics(
  EditorState.create({ doc: text, extensions: [language] }),
  t,
  file,
)

for (const [name, file, language, extensions] of [
  ['PowerShell', 'script.ps1', powershell(), ['ps1', 'psm1', 'psd1']],
  ['C#', 'Program.cs', csharp(), ['cs']],
  ['SQL', 'query.sql', sql(), ['sql']],
  ['TOML', 'config.toml', tomlLanguage, ['toml']],
  ['SCSS', 'styles.scss', sass(), ['scss']],
  ['Sass', 'styles.sass', sass({ indented: true }), ['sass']],
]) {
  for (const extension of extensions) {
    check(`${name}: .${extension} is lint-enabled`, () => {
      assert.equal(lintEnabledFor(`sample.${extension}`), true)
    })
  }
  const text = await readFile(new URL(`../../tmp/code_examples/${file}`, import.meta.url), 'utf8')
  check(`${name}: valid sample has no diagnostics`, () => {
    assert.deepEqual(diagnoseWith(language, text, file), [])
  })
}

check('PowerShell: a missing closing brace is reported', () => {
  const text = 'function Test {\n    Write-Host "ok"\n}\n'
  const broken = text.replace(/\}\n$/u, '\n')
  assert.ok(diagnoseWith(powershell(), broken, 'sample.ps1').length > 0)
})

check('SCSS: a missing closing brace is reported', () => {
  const text = '.card {\n  color: red;\n}\n'
  const broken = text.replace(/\}\n$/u, '\n')
  assert.ok(diagnoseWith(sass(), broken, 'sample.scss').length > 0)
})

check('C#: a missing closing brace is reported', () => {
  const text = 'using System;\nclass Program {\n    static void Main() { }\n}\n'
  const broken = text.replace(/\}\n$/u, '\n')
  assert.ok(diagnoseWith(csharp(), broken, 'sample.cs').length > 0)
})

check('SQL: a missing closing parenthesis is reported', () => {
  const text = 'select (1 + 2\n'
  assert.ok(diagnoseWith(sql(), text, 'sample.sql').length > 0)
})

check('TOML: a missing equals sign is reported', () => {
  assert.ok(diagnoseWith(tomlLanguage, 'name "demo"\n', 'sample.toml').length > 0)
})

check('Sass: a missing closing parenthesis is reported', () => {
  const text = '@media (max-width: 600px)\n  .card\n    color: red\n'
  const broken = text.replace(')', '')
  assert.ok(diagnoseWith(sass({ indented: true }), broken, 'sample.sass').length > 0)
})

check('Batch: a missing closing parenthesis is reported', () => {
  const text = '@echo off\nif exist "C:\\temp" (\n  echo yes\n)\n'
  const broken = text.replace(/\n\)\n$/u, '\n')
  assert.ok(diagnoseWith(batch(), broken, 'sample.cmd').length > 0)
})

for (const extension of ['bat', 'cmd']) {
  check(`Batch: .${extension} is lint-enabled`, () => {
    assert.equal(lintEnabledFor(`sample.${extension}`), true)
  })
}

check('Batch: valid sample has no diagnostics', () => {
  assert.deepEqual(diagnoseWith(batch(), '@echo off\nset NAME=world\necho Hello %NAME%\n', 'sample.cmd'), [])
})

const diagnoseLess = (text) => syntaxDiagnostics(
  EditorState.create({ doc: text, extensions: [cssLanguage()] }),
  t,
  'sample.less',
)

const lessSample = await readFile(new URL('../../tmp/code_examples/styles.less', import.meta.url), 'utf8')
check('Less: valid sample with a parent-selector suffix has no diagnostics', () => {
  assert.equal(lintEnabledFor('styles.less'), true)
  assert.deepEqual(diagnoseLess(lessSample), [])
})

check('Less: an invalid declaration is reported', () => {
  assert.ok(diagnoseLess('.card {\n  color red;\n}\n').length > 0)
})

const diagnoseXml = (text) => syntaxDiagnostics(
  EditorState.create({ doc: text, extensions: [xmlLanguage()] }),
  t,
  'sample.xml',
)

const xmlFeed = await readFile(new URL('../../tmp/code_examples/feed.xml', import.meta.url), 'utf8')
check('XML: the feed sample is valid, including the allowed > in text', () => {
  assert.deepEqual(diagnoseXml(xmlFeed), [])
})

check('XML: valid prolog, CDATA and comment are accepted', () => {
  const text = '<?xml version="1.0"?>\n<root x="1"><a>ok</a><![CDATA[ <raw> ]]><!-- c --></root>'
  assert.deepEqual(diagnoseXml(text), [])
})

for (const [name, text] of [
  ['mismatched tags', '<root><a></root></a>'],
  ['unclosed root', '<root><a></root>'],
  ['multiple roots', '<a></a><b></b>'],
  ['duplicate attribute', '<root x="1" x="2"></root>'],
  ['undefined entity', '<root>&nope;</root>'],
  ['malformed comment', '<root><!-- a -- b --></root>'],
]) {
  check(`XML: ${name} is reported`, () => {
    assert.ok(diagnoseXml(text).length > 0)
  })
}

const diagnoseYaml = (text) => syntaxDiagnostics(
  EditorState.create({ doc: text, extensions: [yamlLanguage()] }),
  t,
  'sample.yaml',
)

const yamlConfig = await readFile(new URL('../../tmp/code_examples/config.yaml', import.meta.url), 'utf8')
check('YAML: the config sample is valid', () => {
  assert.deepEqual(diagnoseYaml(yamlConfig), [])
})

for (const [name, text] of [
  ['bad indentation', 'a:\n  b: 1\n c: 2\n'],
  ['tab indentation', 'a:\n\tb: 1\n'],
  ['unclosed flow sequence', 'a: [1, 2\n'],
  ['duplicate key', 'a: 1\na: 2\n'],
  ['unclosed quote', 'a: "x\n'],
]) {
  check(`YAML: ${name} is reported`, () => {
    assert.ok(diagnoseYaml(text).length > 0)
  })
}

console.log(`syntax diagnostics: ${checks} checks passed`)
