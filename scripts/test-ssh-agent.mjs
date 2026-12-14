import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const dshHome = await mkdtemp(join(tmpdir(), 'bpnd-ssh-agent-home-'))
const workspace = await mkdtemp(join(tmpdir(), 'bpnd-ssh-agent-ws-'))
process.env.DSH_HOME = dshHome

const remove = { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }

function hash(text) {
  return createHash('sha256').update(Buffer.from(text)).digest('hex')
}

/** In-memory provider shaped like createSftpProvider/createLocalProvider. */
function memoryProvider(initial = {}) {
  const files = new Map()
  for (const [path, value] of Object.entries(initial)) {
    files.set(path, typeof value === 'string'
      ? { kind: 'file', data: Buffer.from(value) }
      : value)
  }
  return {
    files,
    join: (dir, name) => (dir === '' || dir === '/' ? (dir === '/' ? '/' : '') + name : dir.replace(/\/+$/u, '') + '/' + name),
    basename: (path) => {
      const parts = String(path).split('/').filter(Boolean)
      return parts.length === 0 ? String(path) : parts[parts.length - 1]
    },
    async stat(path) {
      const value = files.get(path)
      if (value === undefined) return undefined
      return { kind: value.kind, size: value.kind === 'file' ? value.data.length : 0 }
    },
    async read(path) {
      return files.get(path).data
    },
    async write(path, bytes) {
      files.set(path, { kind: 'file', data: Buffer.from(bytes) })
    },
    async mkdir(path) {
      files.set(path, { kind: 'dir', data: Buffer.alloc(0) })
    },
  }
}

try {
  const { normalizeBinding, writeBinding } = await import('../src/ssh-binding.js')
  const host = await import('../src/ssh-host.js')
  const agent = await import('../src/ssh-agent.js')

  // A v1 object, a v2 list, duplicates and invalid ids all normalize to one list.
  const migrated = normalizeBinding({
    version: 1,
    ssh: { connectionId: 'abc-123', root: '/srv', attachedAt: '2026-01-01T00:00:00.000Z' },
  })
  assert.equal(migrated.version, 2)
  assert.equal(migrated.ssh.length, 1)
  assert.equal(migrated.ssh[0].root, '/srv')
  const deduped = normalizeBinding({
    ssh: [{ connectionId: 'a' }, { connectionId: 'a' }, { connectionId: 'bad id' }, null],
  })
  assert.equal(deduped.ssh.length, 1)

  // Remote target resolution: home, `~/`, absolute and Windows paths.
  assert.equal(agent.resolveRemoteTarget('/home/pasha', '~/x.pdf'), '/home/pasha/x.pdf')
  assert.equal(agent.resolveRemoteTarget('/home/pasha', 'x/y.pdf'), '/home/pasha/x/y.pdf')
  assert.equal(agent.resolveRemoteTarget('/home/pasha', '/tmp/x.pdf'), '/tmp/x.pdf')
  assert.equal(agent.resolveRemoteTarget('/home/pasha', ''), '/home/pasha')
  assert.equal(agent.resolveRemoteTarget('C:/Users/u', 'D:/x.pdf'), 'D:/x.pdf')
  assert.equal(agent.resolveRemoteTarget('C:/Users/u', '/C:/x.pdf'), 'C:/x.pdf')
  assert.equal(agent.resolveRemoteTarget('C:/Users/u', '~/x.pdf'), 'C:/Users/u/x.pdf')
  assert.throws(() => agent.resolveRemoteTarget('/home/u', '~root/x'), /unsupported home/u)

  // Upload writes the exact bytes, reports the hash and refuses a silent replace.
  const source = memoryProvider({ 'C:/in/a.pdf': 'PDF-BYTES' })
  const target = memoryProvider({ '/home/pasha': { kind: 'dir', data: Buffer.alloc(0) } })
  const uploaded = await agent.uploadFile({
    source,
    target,
    sourcePath: 'C:/in/a.pdf',
    targetPath: '/home/pasha/a.pdf',
    replace: false,
  })
  assert.equal(uploaded.ok, true, JSON.stringify(uploaded))
  assert.equal(uploaded.bytes, 9)
  assert.equal(uploaded.sha256, hash('PDF-BYTES'))
  assert.deepEqual(target.files.get('/home/pasha/a.pdf').data, Buffer.from('PDF-BYTES'))

  const conflict = await agent.uploadFile({
    source,
    target,
    sourcePath: 'C:/in/a.pdf',
    targetPath: '/home/pasha/a.pdf',
  })
  assert.equal(conflict.ok, false)
  assert.equal(conflict.code, 'exists')

  const replaced = await agent.uploadFile({
    source,
    target,
    sourcePath: 'C:/in/a.pdf',
    targetPath: '/home/pasha/a.pdf',
    replace: true,
  })
  assert.equal(replaced.ok, true)

  const missing = await agent.uploadFile({
    source,
    target,
    sourcePath: 'C:/in/none.pdf',
    targetPath: '/home/pasha/none.pdf',
  })
  assert.equal(missing.code, 'not-found')

  // Download mirrors upload; an existing local file needs replace.
  const localTarget = memoryProvider({ 'C:/out/b.pdf': 'OLD' })
  const blocked = await agent.downloadFile({
    source: target,
    target: localTarget,
    sourcePath: '/home/pasha/a.pdf',
    targetPath: 'C:/out/b.pdf',
  })
  assert.equal(blocked.code, 'exists')
  const downloaded = await agent.downloadFile({
    source: target,
    target: localTarget,
    sourcePath: '/home/pasha/a.pdf',
    targetPath: 'C:/out/b.pdf',
    replace: true,
  })
  assert.equal(downloaded.ok, true)
  assert.equal(downloaded.sha256, hash('PDF-BYTES'))

  // A remote hash matches the uploaded bytes.
  const remoteHash = await agent.hashRemoteFile(target, '/home/pasha/a.pdf')
  assert.equal(remoteHash.ok, true)
  assert.equal(remoteHash.sha256, hash('PDF-BYTES'))
  assert.equal((await agent.hashRemoteFile(target, '/home/pasha/none.pdf')).code, 'not-found')

  // Line search: literal, case-sensitive, regular expression, cap and bad regex.
  const sample = 'Alpha\nbeta Alpha\r\ngamma'
  assert.equal(agent.searchText(sample, 'alpha').length, 2)
  assert.equal(agent.searchText(sample, 'Alpha', { caseSensitive: true }).length, 2)
  assert.equal(agent.searchText(sample, '^beta', { regex: true }).length, 1)
  assert.equal(agent.searchText(sample, '(', { regex: true }), null)
  const capped = agent.searchText('a\na\na', 'a', { maxResults: 2 })
  assert.equal(capped.length, 2)
  assert.deepEqual(capped[0], { line: 1, text: 'a' })
  assert.equal(agent.searchText(sample, 'ALPHA', { caseSensitive: true }).length, 0)

  // Only sessions attached to this workspace are visible to the tool.
  const first = await host.__internals.create({
    title: 'attached', host: 'example.test', port: 22, user: 'tester', auth: 'password',
  })
  assert.equal(first.ok, true)
  const second = await host.__internals.create({
    title: 'loose', host: 'example2.test', port: 22, user: 'tester', auth: 'password',
  })
  assert.equal(second.ok, true)
  await host.bindConnectionToWorkspace(first.connection.id, workspace)
  await writeBinding(workspace, [{ connectionId: first.connection.id, root: '', attachedAt: '' }])

  const attached = await agent.attachedConnections(workspace)
  assert.equal(attached.length, 1)
  assert.equal(attached[0].id, first.connection.id)
  assert.equal(await agent.isAttached(workspace, first.connection.id), true)
  assert.equal(await agent.isAttached(workspace, second.connection.id), false)

  console.log('ok   SSH agent tool: paths, upload/download/hash, attached-only sessions')
} finally {
  await rm(workspace, remove)
  await rm(dshHome, remove)
}
