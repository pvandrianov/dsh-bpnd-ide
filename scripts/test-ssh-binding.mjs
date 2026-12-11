import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const workspaceA = await mkdtemp(join(tmpdir(), 'bpnd-ssh-binding-a-'))
const workspaceB = await mkdtemp(join(tmpdir(), 'bpnd-ssh-binding-b-'))
const dshHome = await mkdtemp(join(tmpdir(), 'bpnd-ssh-binding-home-'))
process.env.DSH_HOME = dshHome

try {
  const host = await import('../src/ssh-host.js')
  const created = await host.__internals.create({
    title: 'Binding smoke',
    host: 'example.test',
    port: 22,
    user: 'tester',
    auth: 'password',
  })
  assert.equal(created.ok, true)
  const connectionId = created.connection.id

  const { __internals } = await import('../index.js')
  const ctxA = { sessions: { get: () => ({ header: { cwd: workspaceA } }) } }
  const ctxB = { sessions: { get: () => ({ header: { cwd: workspaceB } }) } }
  const invA = { agent: { id: 'session-a' } }
  const invB = { agent: { id: 'session-b' } }

  const setA = await __internals.sshBinding(ctxA, invA, { op: 'set', connectionId, root: '' })
  assert.equal(setA.kind, 'ok')
  const fileA = join(workspaceA, '.bpnd-ide', 'workspace.json')
  const written = JSON.parse(await readFile(fileA, 'utf8'))
  assert.equal(written.ssh.connectionId, connectionId)

  const gotA = await __internals.sshBinding(ctxA, invA, { op: 'get' })
  assert.equal(JSON.parse(gotA.text).ssh.connectionId, connectionId)

  // Another workspace neither inherits the binding nor may claim the session.
  const getB = await __internals.sshBinding(ctxB, invB, { op: 'get' })
  assert.equal(JSON.parse(getB.text).ssh, null)
  const setB = await __internals.sshBinding(ctxB, invB, { op: 'set', connectionId, root: '' })
  assert.equal(setB.kind, 'error')
  assert.equal(setB.text, 'attached-elsewhere')

  // Detaching in A frees the session for B.
  const clearA = await __internals.sshBinding(ctxA, invA, { op: 'clear', connectionId })
  assert.equal(clearA.kind, 'ok')
  const setB2 = await __internals.sshBinding(ctxB, invB, { op: 'set', connectionId, root: '' })
  assert.equal(setB2.kind, 'ok')
  const gotB = await __internals.sshBinding(ctxB, invB, { op: 'get' })
  assert.equal(JSON.parse(gotB.text).ssh.connectionId, connectionId)
  await __internals.sshBinding(ctxB, invB, { op: 'clear', connectionId })

  console.log('ok   project SSH binding is exclusive per workspace')
} finally {
  const remove = { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }
  await rm(workspaceA, remove)
  await rm(workspaceB, remove)
  await rm(dshHome, remove)
}
