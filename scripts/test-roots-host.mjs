/**
 * Probe test for the host-side attached-folder commands (M9, R1).
 * Run with the bundled Node from the project root:
 *   node .probe/test-roots-host.mjs
 *
 * The handlers read the Session through `ctx.sessions.get`, so the fake context
 * returns one Session whose cwd is a temporary workspace.
 */
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, realpath, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { __internals } from '../index.js'

const { attachRoot, handleCommand, listDirectory, rootsInfo, syncRoots } = __internals

// The handlers canonicalize host paths, so expectations are canonical too:
// `tmpdir()` may come back as an 8.3 short name on Windows (C:\Users\MSK_55~1\…),
// and comparing it with `resolve` made the test fail outside the author's machine.
const canonical = (value) => realpath(value)

// Keep the test away from the real profile: the roots file is overridden.
const rootsFile = join(tmpdir(), `bpnd-roots-${process.pid}.json`)
process.env.BPND_IDE_ROOTS_FILE = rootsFile

let checks = 0
const check = async (label, fn) => {
  await fn()
  checks += 1
  console.log('ok', label)
}

const workspace = await mkdtemp(join(tmpdir(), 'bpnd-ws-'))
const root = await mkdtemp(join(tmpdir(), 'bpnd-root-'))
await mkdir(join(root, 'sub'))
await writeFile(join(root, 'file.txt'), 'hello')
await writeFile(join(workspace, 'inside.txt'), 'x')
// Commands receive paths the client got from the Host, i.e. canonical ones.
const rootPath = await canonical(root)
const filePath = join(rootPath, 'file.txt')

const ctx = {
  sessions: {
    get: () => ({ header: { cwd: workspace } }),
  },
}
const invocation = { agent: { id: 'agent-1' } }
const parse = (result) => JSON.parse(result.text)

try {
  await check('attach validates and canonicalizes a folder', async () => {
    const result = await attachRoot(ctx, invocation, { path: root })
    assert.equal(result.kind, 'success')
    const { root: entry } = parse(result)
    assert.equal(await canonical(entry.path), await canonical(root))
    assert.match(entry.alias, /^[a-z0-9][a-z0-9_-]{0,31}$/u)
    assert.equal(entry.writable, false)
    assert.equal(entry.available, true)
  })

  await check('attach rejects a relative path', async () => {
    const result = await attachRoot(ctx, invocation, { path: 'relative/folder' })
    assert.deepEqual([result.kind, result.text], ['error', 'invalid-path'])
  })

  await check('attach rejects a file', async () => {
    const result = await attachRoot(ctx, invocation, { path: join(workspace, 'inside.txt') })
    assert.deepEqual([result.kind, result.text], ['error', 'not-directory'])
  })

  await check('attach rejects the workspace itself', async () => {
    const result = await attachRoot(ctx, invocation, { path: workspace })
    assert.deepEqual([result.kind, result.text], ['error', 'nested'])
  })

  await check('sync stores a reachable folder', async () => {
    const result = await syncRoots(ctx, invocation, {
      roots: [{ id: 'r1', alias: 'game', path: root, writable: false }],
    })
    assert.equal(result.kind, 'success')
    const data = parse(result)
    assert.equal(data.errors.length, 0)
    assert.equal(data.roots.length, 1)
    assert.equal(data.roots[0].available, true)
    assert.equal(await canonical(data.workspace), await canonical(workspace))
  })

  await check('attach then rejects a duplicate of a synced folder', async () => {
    const result = await attachRoot(ctx, invocation, { path: root })
    assert.deepEqual([result.kind, result.text], ['error', 'duplicate'])
  })

  await check('sync reports an alias clash', async () => {
    const result = await syncRoots(ctx, invocation, {
      roots: [
        { id: 'r1', alias: 'game', path: root, writable: false },
        { id: 'r2', alias: 'game', path: join(root, 'sub'), writable: false },
      ],
    })
    assert.deepEqual(parse(result).errors, ['invalid-entry'])
  })

  await check('sync keeps a missing folder as unavailable', async () => {
    const missing = join(tmpdir(), `bpnd-missing-${Date.now()}`)
    const result = await syncRoots(ctx, invocation, {
      roots: [
        { id: 'r1', alias: 'game', path: root, writable: false },
        { id: 'r2', alias: 'gone', path: missing, writable: true },
      ],
    })
    const data = parse(result)
    assert.equal(data.roots.length, 2)
    const gone = data.roots.find((entry) => entry.alias === 'gone')
    assert.equal(gone.available, false)
    assert.equal(gone.path, missing)
  })

  await check('sync rejects a root nested inside the workspace', async () => {
    const result = await syncRoots(ctx, invocation, {
      roots: [{ id: 'r1', alias: 'ws', path: workspace, writable: false }],
    })
    assert.deepEqual(parse(result).errors, ['nested'])
    assert.equal(parse(result).roots.length, 0)
  })

  await check('list returns folder first, then files', async () => {
    await syncRoots(ctx, invocation, {
      roots: [{ id: 'r1', alias: 'game', path: root, writable: false }],
    })
    const result = await listDirectory(ctx, invocation, { path: root })
    assert.equal(result.kind, 'success')
    const data = parse(result)
    assert.deepEqual(data.entries.map((entry) => entry.name), ['sub', 'file.txt'])
    assert.equal(data.entries[0].kind, 'folder')
    assert.equal(data.entries[1].kind, 'file')
  })

  await check('list honours the workspace root too', async () => {
    const result = await listDirectory(ctx, invocation, { path: workspace })
    assert.equal(result.kind, 'success')
    assert.deepEqual(parse(result).entries.map((entry) => entry.name), ['inside.txt'])
  })

  await check('list refuses a path outside every root', async () => {
    const result = await listDirectory(ctx, invocation, { path: tmpdir() })
    assert.deepEqual([result.kind, result.text], ['error', 'invalid-path'])
  })

  await check('list refuses a relative path and a missing folder', async () => {
    const relative = await listDirectory(ctx, invocation, { path: 'sub' })
    assert.deepEqual([relative.kind, relative.text], ['error', 'invalid-path'])
    const missing = await listDirectory(ctx, invocation, { path: join(root, 'nope') })
    assert.deepEqual([missing.kind, missing.text], ['error', 'not-found'])
  })

  await check('list refuses a file', async () => {
    const result = await listDirectory(ctx, invocation, { path: filePath })
    assert.deepEqual([result.kind, result.text], ['error', 'not-directory'])
  })

  await check('roots info returns the workspace and the current roots', async () => {
    const result = await rootsInfo(ctx, invocation)
    assert.equal(result.kind, 'success')
    const data = parse(result)
    assert.equal(await canonical(data.workspace), await canonical(workspace))
    assert.equal(data.roots.length, 1)
    assert.equal(data.roots[0].alias, 'game')
  })

  const command = (payload) => handleCommand(ctx, {
    agent: { id: 'agent-1' },
    rawInput: JSON.stringify(payload),
  })
  const fileExists = async (path) => {
    try {
      await stat(path)
      return true
    } catch {
      return false
    }
  }

  await check('writable attached folder accepts create, write, rename and delete', async () => {
    await syncRoots(ctx, invocation, {
      roots: [{ id: 'r1', alias: 'game', path: root, writable: true }],
    })
    const created = await command({ action: 'create', kind: 'file', dir: rootPath, name: 'made.txt' })
    assert.deepEqual([created.kind, created.text], ['success', 'created'])
    assert.equal(await fileExists(join(rootPath, 'made.txt')), true)
    const written = await command({ action: 'write', path: join(rootPath, 'made.txt'), content: 'hello', force: true })
    assert.equal(written.kind, 'success')
    const renamed = await command({ action: 'rename', path: join(rootPath, 'made.txt'), name: 'renamed.txt' })
    assert.equal(renamed.kind, 'success')
    assert.equal(await fileExists(join(rootPath, 'renamed.txt')), true)
    const deleted = await command({ action: 'delete', path: join(rootPath, 'renamed.txt') })
    assert.deepEqual([deleted.kind, deleted.text], ['success', 'deleted'])
    assert.equal(await fileExists(join(rootPath, 'renamed.txt')), false)
  })

  await check('read-only attached folder refuses mutations', async () => {
    await syncRoots(ctx, invocation, {
      roots: [{ id: 'r1', alias: 'game', path: root, writable: false }],
    })
    const created = await command({ action: 'create', kind: 'file', dir: rootPath, name: 'nope.txt' })
    assert.deepEqual([created.kind, created.text], ['error', 'read-only'])
    const written = await command({ action: 'write', path: filePath, content: 'x', force: true })
    assert.deepEqual([written.kind, written.text], ['error', 'read-only'])
  })

  await check('workspace-relative actions still work', async () => {
    const created = await command({ action: 'create', kind: 'folder', dir: '', name: 'sub2' })
    assert.deepEqual([created.kind, created.text], ['success', 'created'])
    const deleted = await command({ action: 'delete', path: 'sub2' })
    assert.deepEqual([deleted.kind, deleted.text], ['success', 'deleted'])
  })

  await check('path reports the absolute path inside an attached folder', async () => {
    await syncRoots(ctx, invocation, {
      roots: [{ id: 'r1', alias: 'game', path: root, writable: true }],
    })
    const result = await command({ action: 'path', path: filePath })
    assert.deepEqual([result.kind, await canonical(result.text)], ['success', await canonical(filePath)])
  })

  await check('move inside an attached folder works', async () => {
    await writeFile(join(rootPath, 'movable.txt'), 'x')
    const moved = await command({ action: 'move', path: join(rootPath, 'movable.txt'), dir: join(rootPath, 'sub') })
    assert.equal(moved.kind, 'success')
    assert.equal(await fileExists(join(rootPath, 'sub', 'movable.txt')), true)
  })

  await check('the roots list is persisted in the profile file', async () => {
    await syncRoots(ctx, invocation, {
      roots: [{ id: 'r1', alias: 'game', path: root, writable: true }],
    })
    const data = JSON.parse(await readFile(rootsFile, 'utf8'))
    assert.equal(data.length, 1)
    assert.equal(await canonical(data[0].path), await canonical(root))
    assert.equal(data[0].writable, true)
  })

  await check('cross-root move and paste are refused', async () => {
    const other = await mkdtemp(join(tmpdir(), 'bpnd-root2-'))
    const otherPath = await canonical(other)
    await writeFile(join(otherPath, 'to.txt'), 'x')
    await syncRoots(ctx, invocation, {
      roots: [
        { id: 'r1', alias: 'game', path: root, writable: true },
        { id: 'r2', alias: 'other', path: other, writable: true },
      ],
    })
    const moved = await command({ action: 'move', path: filePath, dir: otherPath })
    assert.deepEqual([moved.kind, moved.text], ['error', 'cross-root'])
    const pasted = await command({ action: 'paste', mode: 'copy', path: filePath, dir: otherPath })
    assert.deepEqual([pasted.kind, pasted.text], ['error', 'cross-root'])
    await rm(other, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  })
} finally {
  await syncRoots(ctx, invocation, { roots: [] })
  const remove = { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }
  await rm(workspace, remove)
  await rm(root, remove)
  await rm(rootsFile, remove)
}

console.log(`\nall checks passed (${checks})`)
