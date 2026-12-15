import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'

const clientPath = new URL('../src/client.js', import.meta.url)
const sessionsPath = new URL('../src/ssh-sessions.js', import.meta.url)
const client = await readFile(clientPath, 'utf8')
const sessions = await readFile(sessionsPath, 'utf8')
const lines = client.split(/\r?\n/u)

function dictRange(name) {
  const start = lines.findIndex((line) => line === `      ${name}: {`)
  assert.ok(start >= 0, `dictionary ${name} not found`)
  const end = lines.findIndex((line, index) => index > start && line === '      },')
  assert.ok(end > start, `dictionary ${name} has no closing brace`)
  return { start, end }
}

function readDict(name) {
  const { start, end } = dictRange(name)
  const entries = new Map()
  for (let index = start + 1; index < end; index += 1) {
    const match = /^        ([A-Za-z0-9_]+):\s+(.+)$/u.exec(lines[index])
    if (match === null) continue
    assert.equal(entries.has(match[1]), false, `${name}: duplicate key ${match[1]}`)
    entries.set(match[1], match[2])
  }
  return { entries, start, end }
}

const en = readDict('en')
const ru = readDict('ru')
assert.deepEqual([...en.entries.keys()].sort(), [...ru.entries.keys()].sort(), 'en and ru dictionaries must have the same keys')

// English must never contain Russian text (the old failure mode: a missing en
// string fell back to Russian).
for (let index = en.start + 1; index < en.end; index += 1) {
  assert.equal(/[А-Яа-яЁё]/u.test(lines[index]), false, `Russian text inside the English dictionary at line ${index + 1}: ${lines[index].trim()}`)
}

// Every literal key passed to t() must exist in both dictionaries.
const used = new Map()
for (const [file, source] of [['src/client.js', client], ['src/ssh-sessions.js', sessions]]) {
  for (const match of source.matchAll(/\bt\(\s*(['"])([A-Za-z0-9_]+)\1\s*\)/gu)) {
    if (!used.has(match[2])) used.set(match[2], file)
  }
}
for (const [key, file] of used) {
  assert.equal(en.entries.has(key), true, `${file}: t('${key}') is missing in en`)
  assert.equal(ru.entries.has(key), true, `${file}: t('${key}') is missing in ru`)
}

// The SSH block builds its shadow DOM once, so it must listen for language
// changes and rebuild; otherwise static labels stay in the old language.
assert.equal(/locale\.subscribe|locale\/change/u.test(sessions), true, 'SSH block must react to language changes')
assert.equal(/rebuildForLocale/u.test(sessions), true, 'SSH block must rebuild its localized DOM on language change')
assert.equal(/[А-Яа-яЁё]/u.test(sessions), false, 'SSH UI module must not hardcode Russian strings')

// No Russian text outside the dictionaries, including code after them.
const outside = lines
  .filter((_, index) => !(index >= en.start && index <= en.end) && !(index >= ru.start && index <= ru.end))
  .join('\n')
assert.equal(/[А-Яа-яЁё]/u.test(outside), false, 'client code outside dictionaries must not hardcode Russian strings')

// No literal title/placeholder/aria-label strings outside the dictionaries
// (100% is a numeric zoom label, not language text).
for (const match of outside.matchAll(/\b(?:title|placeholder|'aria-label'|"aria-label")\s*:\s*'([^']*)'/gu)) {
  assert.equal(match[1], '100%', `hardcoded UI literal ${JSON.stringify(match[0])} outside dictionaries`)
}

// No literal visible children in React elements. "SSH" is the protocol badge.
for (const match of outside.matchAll(/h\('[a-z]+', \{[^}]*\}, '([A-Za-z][^']{2,})'\)/gu)) {
  assert.equal(match[1], 'SSH', `hardcoded UI text ${JSON.stringify(match[1])} outside dictionaries`)
}

// SSH markup: every placeholder and title is computed through t(), and file
// pickers are custom controls (the native input is hidden so its browser
// language text is never shown).
for (const match of sessions.matchAll(/placeholder="([^"]*)"/gu)) {
  assert.equal(match[1].startsWith("' +"), true, `literal placeholder in SSH markup: ${match[0]}`)
}
for (const match of sessions.matchAll(/<input[^>]*type="file"[^>]*>/gu)) {
  assert.equal(/\bhidden\b/u.test(match[0]), true, `visible native file input: ${match[0]}`)
}

console.log('ok   i18n: en/ru keys match, all t() keys exist, no Russian leaks, locale switch handled')
