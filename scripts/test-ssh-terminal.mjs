import assert from 'node:assert/strict'
import { mkdtemp, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const home = await mkdtemp(join(tmpdir(), 'bpnd-ssh-terminal-'))
process.env.DSH_HOME = home

const workspace = await realpath(await mkdtemp(join(tmpdir(), 'bpnd-ssh-terminal-ws-a-')))
const otherWorkspace = await realpath(await mkdtemp(join(tmpdir(), 'bpnd-ssh-terminal-ws-b-')))

try {
  const { closeAllSshSessions, __internals } = await import('../src/ssh-host.js')

  function fakeTerminal(id, owner = workspace) {
    const calls = []
    return {
      calls,
      terminal: {
        id,
        connectionId: 'conn-1',
        workspace: owner,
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
  // A terminal belongs to the project it was opened for: another project can
  // neither read, type into, resize nor close it.
  const foreignClose = await __internals.handle('terminal-close', {
    terminalId: 'term-1',
    workspace: otherWorkspace,
  })
  assert.equal(foreignClose.ok, false, 'another project must not close the terminal')
  assert.equal(__internals.terminals.has('term-1'), true, 'the terminal must stay open')
  assert.deepEqual(one.calls, [], 'the remote shell must not be touched')

  const closed = await __internals.handle('terminal-close', { terminalId: 'term-1', workspace })
  assert.equal(closed.ok, true, 'terminal-close must succeed in its own project')
  assert.deepEqual(one.calls, ['close'], 'terminal-close must close the SSH channel')
  assert.equal(__internals.terminals.size, 0, 'a closed terminal must leave the map')

  // An unknown terminal is harmless, but the project is still required.
  const noWorkspace = await __internals.handle('terminal-close', { terminalId: 'term-404' })
  assert.equal(noWorkspace.ok, false, 'a project is required for terminal actions')
  assert.equal(noWorkspace.code, 'workspace-required')
  const missing = await __internals.handle('terminal-close', { terminalId: 'term-404', workspace })
  assert.equal(missing.ok, true)

  // A foreign project cannot read output, type into or resize a live shell.
  const live = fakeTerminal('term-live')
  let typed = ''
  let sized = 0
  live.terminal.stream.write = (bytes) => { typed += bytes.toString('utf8') }
  live.terminal.stream.setWindow = () => { sized += 1 }
  __internals.terminals.set('term-live', live.terminal)
  const foreignRead = await __internals.handle('terminal-read', {
    terminalId: 'term-live',
    cursor: 0,
    workspace: otherWorkspace,
  })
  assert.equal(foreignRead.ok, false)
  const foreignInput = await __internals.handle('terminal-input', {
    terminalId: 'term-live',
    data: Buffer.from('rm -rf /\n').toString('base64'),
    workspace: otherWorkspace,
  })
  assert.equal(foreignInput.ok, false)
  assert.equal(typed, '', 'foreign input must not reach the shell')
  const foreignResize = await __internals.handle('terminal-resize', {
    terminalId: 'term-live',
    cols: 120,
    rows: 40,
    workspace: otherWorkspace,
  })
  assert.equal(foreignResize.ok, false)
  assert.equal(sized, 0, 'foreign resize must not reach the shell')
  const ownRead = await __internals.handle('terminal-read', {
    terminalId: 'term-live',
    cursor: 0,
    workspace,
  })
  assert.equal(ownRead.ok, true)
  const ownInput = await __internals.handle('terminal-input', {
    terminalId: 'term-live',
    data: Buffer.from('echo hi\n').toString('base64'),
    workspace,
  })
  assert.equal(ownInput.ok, true)
  assert.equal(typed, 'echo hi\n')
  const ownResize = await __internals.handle('terminal-resize', {
    terminalId: 'term-live',
    cols: 120,
    rows: 40,
    workspace,
  })
  assert.equal(ownResize.ok, true)
  assert.equal(sized, 1)
  __internals.terminals.delete('term-live')

  // Unloading the plugin must also close the channels it still holds.
  const two = fakeTerminal('term-2')
  __internals.terminals.set('term-2', two.terminal)
  closeAllSshSessions()
  assert.deepEqual(two.calls, ['close'], 'unload must close every terminal channel')
  assert.equal(__internals.terminals.size, 0)

  console.log('ok   terminal close ends the SSH channel and terminals stay in their project')
} finally {
  await rm(workspace, { recursive: true, force: true })
  await rm(otherWorkspace, { recursive: true, force: true })
  await rm(home, { recursive: true, force: true })
}
