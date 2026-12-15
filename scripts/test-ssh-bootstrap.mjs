import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const home = await mkdtemp(join(tmpdir(), 'bpnd-ssh-bootstrap-'))
process.env.DSH_HOME = home

const BLOB_OURS = 'AAAAC3NzaC1lZDI1NTE5AAAAIOMqqnkVzrm0SdG6UOoqKLsabgH5C9okWi0dh2l9GKJl'
const BLOB_OTHER = 'AAAAC3NzaC1lZDI1NTE5AAAAIAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA'

try {
  const { __internals } = await import('../src/ssh-host.js')
  const { splitPublicKey, authorizedKeysContains, appendAuthorizedKey, publicKeyEntry, friendlyError, handle } = __internals

  const ours = splitPublicKey(`ssh-ed25519 ${BLOB_OURS} panda@host`)
  assert.equal(ours.type, 'ssh-ed25519')
  assert.equal(ours.blob, BLOB_OURS)
  assert.equal(ours.comment, 'panda@host')
  const bare = splitPublicKey(`  ssh-ed25519 ${BLOB_OURS}\n`)
  assert.equal(bare.comment, '')

  // Our key is recognised with options, tabs, CRLF and a comment, but a
  // different key (or the same blob under another type) is never matched.
  assert.equal(authorizedKeysContains(`ssh-ed25519 ${BLOB_OURS} panda@host\n`, ours), true)
  assert.equal(authorizedKeysContains(`from="10.0.0.0/8",no-pty ssh-ed25519 ${BLOB_OURS}\r\n`, ours), true)
  assert.equal(authorizedKeysContains(`ssh-ed25519\t${BLOB_OURS}\n`, ours), true)
  assert.equal(authorizedKeysContains(`# ssh-ed25519 ${BLOB_OURS}\n`, ours), false)
  assert.equal(authorizedKeysContains(`ssh-ed25519 ${BLOB_OTHER} panda@host\n`, ours), false)
  assert.equal(authorizedKeysContains(`ssh-rsa ${BLOB_OURS} panda@host\n`, ours), false)
  assert.equal(authorizedKeysContains('', ours), false)

  assert.equal(appendAuthorizedKey('', 'ssh-ed25519 BLOB new'), 'ssh-ed25519 BLOB new\n')
  assert.equal(appendAuthorizedKey('ssh-rsa OLD other\n', 'ssh-ed25519 BLOB new'), 'ssh-rsa OLD other\nssh-ed25519 BLOB new\n')
  assert.equal(appendAuthorizedKey('ssh-rsa OLD other', 'ssh-ed25519 BLOB new'), 'ssh-rsa OLD other\nssh-ed25519 BLOB new\n')
  assert.equal(appendAuthorizedKey('ssh-rsa OLD other\r\n', 'ssh-ed25519 BLOB new'), 'ssh-rsa OLD other\r\nssh-ed25519 BLOB new\n')

  // Existing keys, comments and options stay untouched and a newline inside a
  // key/comment cannot inject another authorized_keys line.
  const existing = `# work key\nfrom="10.0.0.5",no-agent-forwarding ssh-rsa OTHER1 alice@work\nssh-ed25519 ${BLOB_OTHER} alice@laptop`
  const next = appendAuthorizedKey(existing, `ssh-ed25519 ${BLOB_OURS} panda@host\nssh-rsa EVIL attacker`)
  assert.equal(next.startsWith(existing + '\n'), true)
  assert.equal(next.split('\n').some((line) => line.trim().startsWith('ssh-rsa EVIL')), false)
  assert.equal(next.split('\n').filter((line) => line.includes(BLOB_OURS)).length, 1)

  assert.equal(publicKeyEntry({ type: 'ssh-ed25519', blob: BLOB_OURS, comment: '' }, { user: 'panda', host: 'h' }), `ssh-ed25519 ${BLOB_OURS} panda@h`)
  assert.equal(publicKeyEntry({ type: 'ssh-ed25519', blob: BLOB_OURS, comment: 'a\nb' }, { user: 'panda', host: 'h' }), `ssh-ed25519 ${BLOB_OURS} a b`)

  // Key and passphrase failures are not confused with a rejected key.
  assert.equal(friendlyError(new Error('Encrypted private OpenSSH key detected, but no passphrase given')).code, 'passphrase')
  assert.equal(friendlyError(new Error('OpenSSH key integrity check failed -- bad passphrase?')).code, 'passphrase')
  const rejected = Object.assign(new Error('All configured authentication methods failed'), { level: 'client-authentication' })
  assert.equal(friendlyError(rejected).code, 'auth')
  assert.equal(friendlyError(new Error('Host denied (verification failed)')).code, 'hostkey')

  const missing = await handle('bootstrap-key', { id: 'missing', password: 'x' })
  assert.equal(missing.ok, false)
  assert.equal(missing.error, 'not-found')

  const passwordConnection = await handle('create', { title: 'pw', host: '127.0.0.1', port: 22, user: 'u', auth: 'password' })
  assert.equal(passwordConnection.ok, true)
  const notKey = await handle('bootstrap-key', { id: passwordConnection.connection.id, password: 'x' })
  assert.equal(notKey.ok, false)
  assert.equal(notKey.error, 'invalid')

  const keyWithoutKey = await handle('create', { title: 'nokey', host: '127.0.0.1', port: 22, user: 'u', auth: 'key' })
  assert.equal(keyWithoutKey.ok, true)
  const noPassword = await handle('bootstrap-key', { id: keyWithoutKey.connection.id, password: '' })
  assert.equal(noPassword.ok, false)
  assert.equal(noPassword.error, 'password-required')
  const noKey = await handle('bootstrap-key', { id: keyWithoutKey.connection.id, password: 'x' })
  assert.equal(noKey.ok, false)
  assert.equal(noKey.error, 'key-missing')
  const badLogin = await handle('bootstrap-key', { id: keyWithoutKey.connection.id, user: 'bad user', password: 'x' })
  assert.equal(badLogin.ok, false)
  assert.equal(badLogin.error, 'invalid')
  const badConnectLogin = await handle('connect', { id: keyWithoutKey.connection.id, user: 'bad user' })
  assert.equal(badConnectLogin.ok, false)
  assert.equal(badConnectLogin.error, 'invalid')

  console.log('ok   SSH key bootstrap: authorized_keys merge, matching, validation guards')
} finally {
  await rm(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 })
}
