/**
 * Probe test for the pure attached-folder helpers (M9, R1).
 * Run with the bundled Node: `node .probe/test-roots.mjs`.
 */
import assert from 'node:assert/strict'
import {
  aliasFromName,
  findRoot,
  insidePath,
  MAX_ROOTS,
  parseRoots,
  parseRootsStore,
  rootsPrompt,
  serializeRoots,
  samePath,
  uniqueAlias,
} from '../src/roots.js'

let checks = 0
const check = (label, fn) => {
  fn()
  checks += 1
  console.log('ok', label)
}

check('alias from a Latin folder name', () => {
  assert.equal(aliasFromName('Game Files'), 'game-files')
  assert.equal(aliasFromName('A_b-2'), 'a_b-2')
  assert.equal(aliasFromName('  spaces  '), 'spaces')
})

check('alias falls back to root for non-Latin and empty names', () => {
  assert.equal(aliasFromName('профили'), 'root')
  assert.equal(aliasFromName(''), 'root')
  assert.equal(aliasFromName('---'), 'root')
})

check('alias is capped at 32 characters', () => {
  const alias = aliasFromName('a'.repeat(60))
  assert.equal(alias.length, 32)
  assert.match(alias, /^[a-z0-9][a-z0-9_-]{0,31}$/u)
})

check('unique alias appends a counter', () => {
  const used = new Set(['game'])
  assert.equal(uniqueAlias('game', used), 'game-2')
  used.add('game-2')
  assert.equal(uniqueAlias('game', used), 'game-3')
})

check('insidePath honours the platform case rules', () => {
  const base = process.platform === 'win32' ? 'C:\\Work' : '/work'
  const child = process.platform === 'win32' ? 'C:\\Work\\Sub' : '/work/Sub'
  const other = process.platform === 'win32' ? 'C:\\Workshop' : '/workshop'
  assert.equal(insidePath(child, base), true)
  assert.equal(insidePath(base, base), true)
  assert.equal(insidePath(other, base), false)
  if (process.platform === 'win32') {
    assert.equal(insidePath('c:\\work\\Sub', base), true)
    assert.equal(samePath('C:\\Work', 'c:\\work'), true)
  }
})

check('insidePath does not treat a sibling prefix as a child', () => {
  const base = process.platform === 'win32' ? 'C:\\Work' : '/work'
  const sibling = process.platform === 'win32' ? 'C:\\Work-2' : '/work-2'
  assert.equal(insidePath(sibling, base), false)
})

check('parseRoots accepts the persisted shape', () => {
  const path = process.platform === 'win32' ? 'D:\\projects\\game' : '/projects/game'
  const text = JSON.stringify([{ id: 'r1', alias: 'game', path, writable: true }])
  assert.deepEqual(parseRoots(text), [{ id: 'r1', alias: 'game', path, writable: true }])
})

check('parseRoots drops invalid, relative and duplicate entries', () => {
  const path = process.platform === 'win32' ? 'D:\\projects\\game' : '/projects/game'
  const text = JSON.stringify([
    { id: 'r1', alias: 'game', path, writable: false },
    { id: 'r1', alias: 'other', path, writable: true },
    { id: 'r2', alias: 'game', path, writable: true },
    { id: 'r3', alias: 'rel', path: 'relative/path', writable: true },
    { id: 'bad id', alias: 'x', path, writable: true },
    null,
  ])
  assert.deepEqual(parseRoots(text), [{ id: 'r1', alias: 'game', path, writable: false }])
})

check('parseRoots tolerates broken and empty input', () => {
  assert.deepEqual(parseRoots('not json'), [])
  assert.deepEqual(parseRoots(''), [])
  assert.deepEqual(parseRoots('   '), [])
  assert.deepEqual(parseRoots('{}'), [])
})

check('parseRootsStore recognizes the legacy profile-wide list', () => {
  const path = process.platform === 'win32' ? 'D:\\projects\\game' : '/projects/game'
  const text = JSON.stringify([{ id: 'r1', alias: 'game', path, writable: false }])
  assert.deepEqual(parseRootsStore(text), {
    projects: {},
    legacy: [{ id: 'r1', alias: 'game', path, writable: false }],
  })
})

check('parseRootsStore keeps every project list separate', () => {
  const path = process.platform === 'win32' ? 'D:\\projects\\game' : '/projects/game'
  const text = JSON.stringify({
    version: 2,
    projects: {
      'c:/work/a': [{ id: 'r1', alias: 'game', path, writable: true }],
      'c:/work/b': [],
      'c:/work/bad': [{ id: 'bad id', alias: 'x', path }],
    },
  })
  assert.deepEqual(parseRootsStore(text), {
    projects: { 'c:/work/a': [{ id: 'r1', alias: 'game', path, writable: true }] },
    legacy: [],
  })
})

check('parseRootsStore tolerates broken or unknown documents', () => {
  assert.deepEqual(parseRootsStore('not json'), { projects: {}, legacy: [] })
  assert.deepEqual(parseRootsStore('{"version":1,"roots":[]}'), { projects: {}, legacy: [] })
})

check('parseRoots caps the list', () => {
  const entries = Array.from({ length: MAX_ROOTS + 5 }, (_, index) => ({
    id: `r${index}`,
    alias: `root-${index}`,
    path: process.platform === 'win32' ? `D:\\r${index}` : `/r${index}`,
    writable: false,
  }))
  assert.equal(parseRoots(JSON.stringify(entries)).length, MAX_ROOTS)
})

check('serializeRoots keeps only the public fields', () => {
  const path = process.platform === 'win32' ? 'D:\\game' : '/game'
  const text = serializeRoots([{ id: 'r1', alias: 'game', path, writable: true, available: true }])
  assert.deepEqual(JSON.parse(text), [{ id: 'r1', alias: 'game', path, writable: true }])
})

check('findRoot returns the longest matching root', () => {
  const base = process.platform === 'win32' ? 'D:\\projects' : '/projects'
  const nested = process.platform === 'win32' ? 'D:\\projects\\game' : '/projects/game'
  const file = process.platform === 'win32' ? 'D:\\projects\\game\\src\\a.cpp' : '/projects/game/src/a.cpp'
  const roots = [
    { id: 'r1', alias: 'projects', path: base },
    { id: 'r2', alias: 'game', path: nested },
  ]
  assert.equal(findRoot(roots, file).alias, 'game')
  assert.equal(findRoot(roots, base).alias, 'projects')
  assert.equal(findRoot(roots, process.platform === 'win32' ? 'E:\\elsewhere' : '/elsewhere'), undefined)
})

check('rootsPrompt lists aliases, paths and access', () => {
  const path = process.platform === 'win32' ? 'D:\\projects\\game' : '/projects/game'
  const text = rootsPrompt([{ id: 'r1', alias: 'game', path, writable: true, available: true }])
  assert.match(text, /`game`/u)
  assert.match(text, /read-write/u)
  assert.match(text, /@ext\/<alias>/u)
    assert.ok(text.includes(path))
})

check('rootsPrompt marks unavailable folders and explains the empty case', () => {
  const path = process.platform === 'win32' ? 'D:\\game' : '/game'
  const text = rootsPrompt([{ id: 'r1', alias: 'game', path, writable: false, available: false }])
  assert.match(text, /read-only, currently unavailable/u)
  assert.match(rootsPrompt([]), /No external folders/u)
})

console.log(`\nall checks passed (${checks})`)
