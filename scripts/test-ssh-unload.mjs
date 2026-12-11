import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const home = await mkdtemp(join(tmpdir(), 'bpnd-ssh-unload-'))
process.env.DSH_HOME = home

try {
  const { closeAllSshSessions, __internals } = await import('../src/ssh-host.js')
  let ended = 0
  __internals.liveClients.add({ end() { ended += 1 } })
  __internals.liveClients.add({ end() { ended += 1 } })
  __internals.liveClients.add({ end() { throw new Error('already closed') } })

  closeAllSshSessions()
  assert.equal(ended, 2, 'every live client must be ended once')
  assert.equal(__internals.liveClients.size, 0, 'the live set must be empty after unload')

  // A second unload must be harmless.
  closeAllSshSessions()
  console.log('ok   closeAllSshSessions ends every live client')
} finally {
  await rm(home, { recursive: true, force: true })
}
