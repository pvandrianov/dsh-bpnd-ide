import assert from 'node:assert/strict'
import { mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const workspaceA = await realpath(await mkdtemp(join(tmpdir(), 'bpnd-ssh-binding-a-')))
const workspaceB = await realpath(await mkdtemp(join(tmpdir(), 'bpnd-ssh-binding-b-')))
const dshHome = await mkdtemp(join(tmpdir(), 'bpnd-ssh-binding-home-'))
process.env.DSH_HOME = dshHome

const remove = { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }

try {
  const host = await import('../src/ssh-host.js')
  const { writeBinding } = await import('../src/ssh-binding.js')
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
  const connectionsFile = join(dshHome, 'bpnd-ide', 'ssh', 'connections.json')
  const stored = async () => JSON.parse(await readFile(connectionsFile, 'utf8'))

  const setA = await __internals.sshBinding(ctxA, invA, { op: 'set', connectionId, root: '' })
  assert.equal(setA.kind, 'ok')
  const fileA = join(workspaceA, '.bpnd-ide', 'workspace.json')
  const written = JSON.parse(await readFile(fileA, 'utf8'))
  assert.equal(written.version, 2)
  assert.equal(written.ssh[0].connectionId, connectionId)

  const firstStored = await stored()
  assert.equal(firstStored.version, 2)
  const firstProfile = firstStored.connections.find((item) => item.id === connectionId)
  assert.deepEqual(firstProfile.attachments.map((item) => item.workspace), [workspaceA])
  assert.equal('attachedWorkspace' in firstProfile, false, 'a saved profile uses the attachment list')

  const gotA = await __internals.sshBinding(ctxA, invA, { op: 'get' })
  const listA = JSON.parse(gotA.text).ssh
  assert.equal(listA.length, 1)
  assert.equal(listA[0].connectionId, connectionId)

  // Several connections may be attached to one workspace.
  const setA2 = await __internals.sshBinding(ctxA, invA, { op: 'set', connectionId: secondId, root: '' })
  assert.equal(setA2.kind, 'ok')
  const two = JSON.parse((await __internals.sshBinding(ctxA, invA, { op: 'get' })).text).ssh
  assert.equal(two.length, 2)

  // The same connection can now be attached to a second workspace without
  // losing the first attachment.
  const setB = await __internals.sshBinding(ctxB, invB, { op: 'set', connectionId, root: '/srv' })
  assert.equal(setB.kind, 'ok')
  const attachedIds = await host.attachedConnectionIds(workspaceA)
  assert.equal(attachedIds.has(connectionId), true)
  assert.equal((await host.attachedConnectionIds(workspaceB)).has(connectionId), true)
  const gotB = await __internals.sshBinding(ctxB, invB, { op: 'get' })
  assert.equal(JSON.parse(gotB.text).ssh.length, 1)
  assert.equal(JSON.parse(gotB.text).ssh[0].connectionId, connectionId)
  assert.equal(JSON.parse(gotB.text).ssh[0].root, '/srv')
  assert.equal(JSON.parse((await __internals.sshBinding(ctxA, invA, { op: 'get' })).text).ssh.length, 2,
    'attaching to B keeps the A tree')
  const both = await stored()
  assert.deepEqual(
    both.connections.find((item) => item.id === connectionId).attachments.map((item) => item.workspace).sort(),
    [workspaceA, workspaceB].sort(),
  )

  // A copy descriptor is allowed while its own project is attached. The test
  // has no live client, so it must get past the project gate and fail later.
  const allowedCopy = await __internals.handleCommand(ctxB, {
    agent: { id: 'probe' },
    rawInput: JSON.stringify({
      action: 'copy-scan',
      source: { kind: 'ssh', connectionId, path: '/home/tester/file.txt' },
      target: { kind: 'local', path: '' },
    }),
  })
  assert.notEqual(allowedCopy.text, 'attached-elsewhere')
  assert.notEqual(allowedCopy.text, 'not-attached')

  // Removing one entry from B leaves B's other connections and all of A alone.
  const clearB = await __internals.sshBinding(ctxB, invB, { op: 'clear', connectionId })
  assert.equal(clearB.kind, 'ok')
  assert.equal(JSON.parse((await __internals.sshBinding(ctxB, invB, { op: 'get' })).text).ssh.length, 0)
  const one = JSON.parse((await __internals.sshBinding(ctxA, invA, { op: 'get' })).text).ssh
  assert.equal(one.length, 2)
  assert.equal(one[0].connectionId, connectionId)

  // A stale project file cannot restore access by itself: the host-managed
  // attachment list is authoritative.
  await writeBinding(workspaceB, [{ connectionId, root: '', attachedAt: '' }])
  assert.equal(JSON.parse((await __internals.sshBinding(ctxB, invB, { op: 'get' })).text).ssh.length, 0)
  const staleCopy = await __internals.handleCommand(ctxB, {
    agent: { id: 'probe' },
    rawInput: JSON.stringify({
      action: 'copy-scan',
      source: { kind: 'ssh', connectionId, path: '/home/tester/file.txt' },
      target: { kind: 'local', path: '' },
    }),
  })
  assert.equal(staleCopy.kind, 'error')
  assert.equal(staleCopy.text, 'attached-elsewhere')

  // Clearing the whole A binding does not touch the connection used by B.
  await host.bindConnectionToWorkspace(connectionId, workspaceB)
  const clearAllA = await __internals.sshBinding(ctxA, invA, { op: 'clear' })
  assert.equal(clearAllA.kind, 'ok')
  assert.equal(JSON.parse(clearAllA.text).ssh.length, 0)
  assert.equal(JSON.parse((await __internals.sshBinding(ctxB, invB, { op: 'get' })).text).ssh.length, 1)
  const afterClear = await stored()
  const surviving = afterClear.connections.find((item) => item.id === connectionId)
  assert.deepEqual(surviving.attachments.map((item) => item.workspace), [workspaceB])
  assert.equal(afterClear.connections.find((item) => item.id === secondId).attachments.length, 0)

  // A host attachment is still listed when the project's mirror file is gone.
  await host.bindConnectionToWorkspace(secondId, workspaceB)
  await rm(join(workspaceB, '.bpnd-ide'), remove)
  const recovered = JSON.parse((await __internals.sshBinding(ctxB, invB, { op: 'get' })).text).ssh
  assert.equal(recovered.some((item) => item.connectionId === secondId), true)
  const withRoot = await __internals.sshBinding(ctxB, invB, { op: 'set', connectionId: secondId, root: '/work' })
  assert.equal(withRoot.kind, 'ok')
  assert.equal(JSON.parse((await __internals.sshBinding(ctxB, invB, { op: 'get' })).text).ssh
    .find((item) => item.connectionId === secondId).root, '/work')

  // Version 1 of connections.json is read as one attachment and rewritten in
  // version 2 as soon as an attachment changes.
  const stamp = '2026-01-01T00:00:00.000Z'
  await writeFile(connectionsFile, JSON.stringify({
    version: 1,
    connections: [{
      id: secondId,
      title: 'Binding smoke 2',
      host: 'example2.test',
      port: 22,
      user: 'tester',
      auth: 'password',
      encrypted: false,
      attachedWorkspace: workspaceA,
      attachedAt: stamp,
      createdAt: stamp,
      updatedAt: stamp,
    }],
  }, null, 2), 'utf8')
  const migrated = await host.getConnection(secondId)
  assert.deepEqual(migrated.attachments, [{ workspace: workspaceA, attachedAt: stamp }])
  assert.equal('attachedWorkspace' in migrated, false)
  const addB = await host.bindConnectionToWorkspace(secondId, workspaceB)
  assert.equal(addB.ok, true)
  const migratedFile = await stored()
  assert.equal(migratedFile.version, 2)
  const migratedProfile = migratedFile.connections.find((item) => item.id === secondId)
  assert.equal(migratedProfile.attachments.length, 2)
  assert.equal('attachedWorkspace' in migratedProfile, false)

  // Concurrent attaches to different projects serialize instead of losing one.
  const third = await host.__internals.create({
    title: 'Binding smoke 3', host: 'example3.test', port: 22, user: 'tester', auth: 'password',
  })
  assert.equal(third.ok, true)
  await Promise.all([
    host.bindConnectionToWorkspace(third.connection.id, workspaceA),
    host.bindConnectionToWorkspace(third.connection.id, workspaceB),
  ])
  assert.deepEqual(
    (await host.getConnection(third.connection.id)).attachments.map((item) => item.workspace).sort(),
    [workspaceA, workspaceB].sort(),
  )

  console.log('ok   project SSH binding is many-to-many, migrates v1 and keeps detached projects isolated')
} finally {
  await rm(workspaceA, remove)
  await rm(workspaceB, remove)
  await rm(dshHome, remove)
}
