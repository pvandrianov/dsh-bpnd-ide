import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { copyItem, createLocalProvider, scanCopy } from '../src/copy.js'

const base = await mkdtemp(join(tmpdir(), 'bpnd-copy-'))
const source = join(base, 'src')
const target = join(base, 'dest')

try {
  await mkdir(join(source, 'sub'), { recursive: true })
  await writeFile(join(source, 'a.txt'), 'a', 'utf8')
  await writeFile(join(source, 'sub', 'b.txt'), 'b', 'utf8')
  await writeFile(join(source, 'sub', 'same.txt'), 'new', 'utf8')

  await mkdir(join(target, 'src', 'sub'), { recursive: true })
  await writeFile(join(target, 'src', 'sub', 'same.txt'), 'old', 'utf8')
  await writeFile(join(target, 'src', 'sub', 'keep.txt'), 'keep', 'utf8')

  const local = createLocalProvider()
  const scan = await scanCopy(local, source, local, target)
  assert.equal(scan.name, 'src')
  assert.equal(scan.files, 3)
  assert.equal(scan.dirs, 2)
  assert.equal(scan.conflicts.length, 1)
  assert.equal(scan.conflicts[0].rel, 'sub/same.txt')
  assert.equal(scan.conflicts[0].kind, 'file')

  for (const item of scan.items) {
    await copyItem(local, local, source, target, item.rel, item.kind, false)
  }
  assert.equal(await readFile(join(target, 'src', 'a.txt'), 'utf8'), 'a')
  assert.equal(await readFile(join(target, 'src', 'sub', 'b.txt'), 'utf8'), 'b')
  assert.equal(await readFile(join(target, 'src', 'sub', 'same.txt'), 'utf8'), 'old')
  assert.equal(await readFile(join(target, 'src', 'sub', 'keep.txt'), 'utf8'), 'keep')

  const again = await scanCopy(local, source, local, target)
  assert.equal(again.conflicts.length, 3)
  for (const item of again.items) {
    await copyItem(local, local, source, target, item.rel, item.kind, true)
  }
  assert.equal(await readFile(join(target, 'src', 'sub', 'same.txt'), 'utf8'), 'new')
  assert.equal(await readFile(join(target, 'src', 'sub', 'keep.txt'), 'utf8'), 'keep')

  console.log('ok   copy scan, merge, conflict and replace-all')
} finally {
  await rm(base, { recursive: true, force: true })
}
