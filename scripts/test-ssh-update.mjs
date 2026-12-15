import assert from 'node:assert/strict'
import { access, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const home = await mkdtemp(join(tmpdir(), 'bpnd-ssh-update-'))
process.env.DSH_HOME = home

try {
  const { __internals } = await import('../src/ssh-host.js')
  const { handle, records, ROOT } = __internals
  const keyFile = (id) => join(ROOT, id, 'id_ed25519')
  const hostKeyFile = (id) => join(ROOT, id, 'hostkey.txt')

  const created = await handle('create', {
    title: 'devbox',
    host: '192.168.1.10',
    port: 22,
    user: 'panda',
    auth: 'key',
    key: { mode: 'generate', passphrase: 'secret' },
  })
  assert.equal(created.ok, true)
  const id = created.connection.id
  assert.equal(created.connection.encrypted, true)
  const keyBefore = await readFile(keyFile(id), 'utf8')
  await writeFile(hostKeyFile(id), 'SHA256:old\n')

  // Change every endpoint field: the stored key survives, the old server
  // fingerprint is dropped so the next connect confirms the new server.
  let res = await handle('update', {
    id,
    title: 'devbox 2',
    host: '192.168.1.20',
    port: 2222,
    user: 'panda2',
    auth: 'key',
    key: { mode: 'keep' },
  })
  assert.equal(res.ok, true)
  assert.equal(res.connection.id, id)
  assert.equal(res.connection.title, 'devbox 2')
  assert.equal(res.connection.host, '192.168.1.20')
  assert.equal(res.connection.port, 2222)
  assert.equal(res.connection.user, 'panda2')
  assert.equal(res.connection.hasKey, true)
  assert.equal(res.connection.encrypted, true)
  assert.equal(await readFile(keyFile(id), 'utf8'), keyBefore)
  await assert.rejects(access(hostKeyFile(id)), 'the old fingerprint must be removed')

  // A live connection cannot be edited.
  records.set(id, {
    id,
    state: 'connected',
    message: '',
    reason: '',
    auth: 'key',
    manual: false,
    attempts: 0,
    client: {},
  })
  res = await handle('update', {
    id,
    title: 'devbox 2',
    host: '192.168.1.20',
    port: 2222,
    user: 'panda2',
    auth: 'password',
  })
  assert.equal(res.ok, false)
  assert.equal(res.error, 'active')
  records.delete(id)

  // Switching to password keeps the stored key for later key auth.
  res = await handle('update', {
    id,
    title: 'devbox 2',
    host: '192.168.1.20',
    port: 2222,
    user: 'panda2',
    auth: 'password',
  })
  assert.equal(res.ok, true)
  assert.equal(res.connection.auth, 'password')
  assert.equal(res.connection.hasKey, true)
  assert.equal(await readFile(keyFile(id), 'utf8'), keyBefore)

  res = await handle('update', {
    id,
    title: 'devbox 2',
    host: '192.168.1.20',
    port: 2222,
    user: 'panda2',
    auth: 'key',
    key: { mode: 'keep' },
  })
  assert.equal(res.ok, true)

  // Replacing the key clears the old encryption state.
  res = await handle('update', {
    id,
    title: 'devbox 2',
    host: '192.168.1.20',
    port: 2222,
    user: 'panda2',
    auth: 'key',
    key: { mode: 'generate', passphrase: '' },
  })
  assert.equal(res.ok, true)
  assert.equal(res.connection.encrypted, false)

  // Duplicate titles are refused, empty titles fall back to the host, and
  // key auth cannot keep a key that was never created.
  const second = await handle('create', {
    title: 'other',
    host: '10.0.0.5',
    port: 22,
    user: 'u',
    auth: 'password',
  })
  assert.equal(second.ok, true)
  const secondId = second.connection.id

  res = await handle('update', {
    id: secondId,
    title: 'devbox 2',
    host: '10.0.0.5',
    port: 22,
    user: 'u',
    auth: 'password',
  })
  assert.equal(res.ok, false)
  assert.equal(res.error, 'duplicate-title')

  res = await handle('update', {
    id: secondId,
    title: '',
    host: '10.0.0.6',
    port: 22,
    user: 'u',
    auth: 'password',
  })
  assert.equal(res.ok, true)
  assert.equal(res.connection.title, '10.0.0.6')

  res = await handle('update', {
    id: secondId,
    title: '10.0.0.6',
    host: '10.0.0.6',
    port: 22,
    user: 'u',
    auth: 'key',
    key: { mode: 'keep' },
  })
  assert.equal(res.ok, false)
  assert.equal(res.error, 'key-missing')

  res = await handle('update', { id, title: 'x', host: '', port: 22, user: 'u', auth: 'password' })
  assert.equal(res.ok, false)
  assert.equal(res.error, 'invalid')

  res = await handle('update', { id: 'missing', title: 'x', host: 'h', port: 22, user: 'u', auth: 'password' })
  assert.equal(res.ok, false)
  assert.equal(res.error, 'not-found')

  console.log('ok   SSH profile update: fields, keys, host key reset, active guard')
} finally {
  await rm(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 })
}
