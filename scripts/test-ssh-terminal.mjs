import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const home = await mkdtemp(join(tmpdir(), 'bpnd-ssh-terminal-'))
process.env.DSH_HOME = home

try {
  const { closeAllSshSessions, __internals } = await import('../src/ssh-host.js')

  function fakeTerminal(id) {
    const calls = []
    return {
      calls,
      terminal: {
        id,
        connectionId: 'conn-1',
        chunks: [],
        seq: 0,
        base: 0,
        bytes: 0,
        closed: false,
        stream: {
          close() { calls.push('close') },
          end() { calls.push('end') },
        },
      },
    }
  }

  // Closing a tab must close the SSH channel, not merely end the data stream.
  const one = fakeTerminal('term-1')
  __internals.terminals.set('term-1', one.terminal)
  const closed = await __internals.handle('terminal-close', { terminalId: 'term-1' })
  assert.equal(closed.ok, true, 'terminal-close must succeed')
  assert.deepEqual(one.calls, ['close'], 'terminal-close must close the SSH channel')
  assert.equal(__internals.terminals.size, 0, 'a closed terminal must leave the map')

  // An unknown terminal is harmless.
  const missing = await __internals.handle('terminal-close', { terminalId: 'term-404' })
  assert.equal(missing.ok, true)

  // Unloading the plugin must also close the channels it still holds.
  const two = fakeTerminal('term-2')
  __internals.terminals.set('term-2', two.terminal)
  closeAllSshSessions()
  assert.deepEqual(two.calls, ['close'], 'unload must close every terminal channel')
  assert.equal(__internals.terminals.size, 0)

  console.log('ok   terminal close ends the SSH channel')
} finally {
  await rm(home, { recursive: true, force: true })
}
