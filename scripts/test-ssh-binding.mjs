import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const workspaceA = await mkdtemp(join(tmpdir(), 'bpnd-ssh-binding-a-'))
const workspaceB = await mkdtemp(join(tmpdir(), 'bpnd-ssh-binding-b-'))
const dshHome = await mkdtemp(join(tmpdir(), 'bpnd-ssh-binding-home-'))
process.env.DSH_HOME = dshHome

const remove = { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }

try {
  const host = await import('../src/ssh-host.js')
  const first = await host.__internals.create({
    title: 'Binding smoke',
    host: 'example.test',
    port: 22,
    user: 'tester',
    auth: 'password',
  })
  assert.equal(first.ok, true)
  const connectionId = first.connection.id
  const second = await host.__internals.create({
    title: 'Binding smoke 2',
    host: 'example2.test',
    port: 22,
    user: 'tester',
    auth: 'password',
  })
  assert.equal(second.ok, true)
  const secondId = second.connection.id

  const { __internals } = await import('../index.js')
  const ctxA = { sessions: { get: () => ({ header: { cwd: workspaceA } }) } }
  const ctxB = { sessions: { get: () => ({ header: { cwd: workspaceB } }) } }
  const invA = { agent: { id: 'session-a' } }
  const invB = { agent: { id: 'session-b' } }

  const setA = await __internals.sshBinding(ctxA, invA, { op: 'set', connectionId, root: '' })
  assert.equal(setA.kind, 'ok')
  const fileA = join(workspaceA, '.bpnd-ide', 'workspace.json')
  const written = JSON.parse(await readFile(fileA, 'utf8'))
  assert.equal(written.version, 2)
  assert.equal(written.ssh[0].connectionId, connectionId)

  const gotA = await __internals.sshBinding(ctxA, invA, { op: 'get' })
  const listA = JSON.parse(gotA.text).ssh
  assert.equal(listA.length, 1)
  assert.equal(listA[0].connectionId, connectionId)

  // A second connection may be attached to the same workspace.
  const setA2 = await __internals.sshBinding(ctxA, invA, { op: 'set', connectionId: secondId, root: '' })
  assert.equal(setA2.kind, 'ok')
  const two = JSON.parse((await __internals.sshBinding(ctxA, invA, { op: 'get' })).text).ssh
  assert.equal(two.length, 2)

  // Another workspace neither inherits the binding nor may claim a session.
  const getB = await __internals.sshBinding(ctxB, invB, { op: 'get' })
  assert.equal(JSON.parse(getB.text).ssh.length, 0)
  const setB = await __internals.sshBinding(ctxB, invB, { op: 'set', connectionId, root: '' })
  assert.equal(setB.kind, 'error')
  assert.equal(setB.text, 'attached-elsewhere')

  // Removing one entry frees only that session.
  const clearA = await __internals.sshBinding(ctxA, invA, { op: 'clear', connectionId })
  assert.equal(clearA.kind, 'ok')
  const one = JSON.parse((await __internals.sshBinding(ctxA, invA, { op: 'get' })).text).ssh
  assert.equal(one.length, 1)
  assert.equal(one[0].connectionId, secondId)
  const setB2 = await __internals.sshBinding(ctxB, invB, { op: 'set', connectionId, root: '' })
  assert.equal(setB2.kind, 'ok')
  const gotB = await __internals.sshBinding(ctxB, invB, { op: 'get' })
  assert.equal(JSON.parse(gotB.text).ssh[0].connectionId, connectionId)
  // While the session is attached to workspace B, a copy from workspace A
  // cannot reach it either: the descriptor belongs to a foreign project.
  const foreignCopy = await __internals.handleCommand(ctxA, {
    agent: { id: 'probe' },
    rawInput: JSON.stringify({
      action: 'copy-scan',
      source: { kind: 'ssh', connectionId, path: '/home/tester/file.txt' },
      target: { kind: 'local', path: '' },
    }),
  })
  assert.equal(foreignCopy.kind, 'error')
  assert.equal(foreignCopy.text, 'attached-elsewhere')
  await __internals.sshBinding(ctxB, invB, { op: 'clear', connectionId })

  // A v1 file is read as a one-session v2 list.
  await writeFile(fileA, JSON.stringify({
    version: 1,
    ssh: { connectionId: secondId, root: '/home/tester', attachedAt: '2026-01-01T00:00:00.000Z' },
  }), 'utf8')
  const migrated = JSON.parse((await __internals.sshBinding(ctxA, invA, { op: 'get' })).text)
  assert.equal(migrated.version, 2)
  assert.equal(migrated.ssh.length, 1)
  assert.equal(migrated.ssh[0].root, '/home/tester')

  // A copy descriptor may name an SSH session only when it is attached to this
  // project: the session was just released from workspace B and is unbound, so
  // the call is refused instead of reaching the remote session.
  const scan = await __internals.handleCommand(ctxA, {
    agent: { id: 'probe' },
    rawInput: JSON.stringify({
      action: 'copy-scan',
      source: { kind: 'ssh', connectionId, path: '/home/tester/file.txt' },
      target: { kind: 'local', path: '' },
    }),
  })
  assert.equal(scan.kind, 'error')
  assert.equal(scan.text, 'not-attached')

  console.log('ok   project SSH binding v2 is exclusive per workspace and supports many sessions')
} finally {
  await rm(workspaceA, remove)
  await rm(workspaceB, remove)
  await rm(dshHome, remove)
}
