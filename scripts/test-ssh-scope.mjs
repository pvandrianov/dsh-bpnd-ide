import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { mkdtemp, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const home = await mkdtemp(join(tmpdir(), 'bpnd-ssh-scope-home-'))
const rawA = await mkdtemp(join(tmpdir(), 'bpnd-ssh-scope-a-'))
const rawB = await mkdtemp(join(tmpdir(), 'bpnd-ssh-scope-b-'))
process.env.DSH_HOME = home
const wsA = await realpath(rawA)
const wsB = await realpath(rawB)

const remove = { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

/**
 * A live connection record whose `exec` and `shell` are answered in memory: no
 * network is touched, and every command plus the stdin it received is recorded.
 */
function fakeRecord(id) {
  const record = {
    id,
    state: 'connected',
    calls: [],
    client: {
      exec(command, callback) {
        const channel = new EventEmitter()
        channel.stderr = new EventEmitter()
        let stdin = ''
        channel.write = (chunk) => {
          stdin += Buffer.isBuffer(chunk) ? chunk.toString('utf8') : String(chunk)
        }
        channel.end = () => {}
        channel.close = () => {}
        setImmediate(() => {
          callback(null, channel)
          setImmediate(() => {
            record.calls.push({ command, stdin })
            let code = 0
            let stdout = 'ok\n'
            let stderr = ''
            if (command === 'sudo -n true') {
              code = 1
              stdout = ''
            } else if (command.startsWith('LC_ALL=C sudo -S')) {
              stdout = 'root\n'
            } else if (command === 'echo hello') {
              stdout = 'hello\n'
            } else if (command === 'echo two') {
              stdout = 'two\n'
            } else if (command === 'echo b-side') {
              stdout = 'b\n'
            }
            if (stdout !== '') channel.emit('data', Buffer.from(stdout))
            if (stderr !== '') channel.stderr.emit('data', Buffer.from(stderr))
            channel.emit('close', code)
          })
        })
      },
      shell(_options, callback) {
        const stream = new EventEmitter()
        stream.stderr = new EventEmitter()
        stream.closed = false
        stream.written = ''
        stream.write = (chunk) => { stream.written += String(chunk) }
        stream.close = () => { stream.closed = true }
        stream.setWindow = () => {}
        setImmediate(() => callback(null, stream))
      },
    },
  }
  return record
}

/** Minimal request/response pair good enough for the HTTP bridge handler. */
function callHost(handler, body) {
  const req = new EventEmitter()
  req.method = 'POST'
  req.headers = { 'x-bpnd-token': 'tok' }
  req.destroy = () => {}
  setImmediate(() => {
    req.emit('data', Buffer.from(JSON.stringify(body)))
    req.emit('end')
  })
  return new Promise((resolve, reject) => {
    const res = {
      statusCode: 200,
      writeHead(status) { this.statusCode = status },
      setHeader() {},
      end(text) {
        try {
          resolve({
            status: this.statusCode,
            body: text === undefined || text === '' ? undefined : JSON.parse(text),
          })
        } catch (error) {
          reject(error)
        }
      },
    }
    Promise.resolve(handler(req, res)).catch(reject)
  })
}

try {
  const host = await import('../src/ssh-host.js')
  const internals = host.__internals

  const connA = (await internals.create({
    title: 'alpha', host: 'a.test', port: 22, user: 'u', auth: 'password',
  })).connection.id
  const connB = (await internals.create({
    title: 'beta', host: 'b.test', port: 22, user: 'u', auth: 'password',
  })).connection.id
  const connFree = (await internals.create({
    title: 'free', host: 'c.test', port: 22, user: 'u', auth: 'password',
  })).connection.id

  await host.bindConnectionToWorkspace(connA, wsA)
  await host.bindConnectionToWorkspace(connB, wsB)
  internals.records.set(connA, fakeRecord(connA))
  internals.records.set(connB, fakeRecord(connB))

  const handle = (action, body) => internals.handle(action, body)
  const execOn = (id, command, workspace, extra = {}) => handle('exec', {
    id, command, workspace, timeoutMs: 5000, ...extra,
  })
  const logFor = async (workspace, sinceId) => {
    const body = {}
    if (workspace !== undefined) body.workspace = workspace
    if (sinceId !== undefined) body.sinceId = sinceId
    const result = await handle('exec-log', body)
    assert.equal(result.ok, true, JSON.stringify(result))
    return JSON.parse(result.text).entries
  }
  const listIds = async (body) => {
    const result = await handle('list', body)
    assert.equal(result.ok, true, JSON.stringify(result))
    return new Set(result.connections.map((connection) => connection.id))
  }

  // --- command log: own project only; workspace is recorded at execution ----
  const first = await execOn(connA, 'echo hello', wsA)
  assert.equal(first.ok, true, JSON.stringify(first))
  const firstEntries = await logFor(wsA)
  assert.equal(firstEntries.length, 1)
  assert.equal(firstEntries[0].workspace, wsA, 'the entry remembers the project it ran in')
  assert.equal(firstEntries[0].stdout, 'hello\n')
  assert.deepEqual(await logFor(wsB), [], 'the other project sees no command')
  assert.deepEqual(await logFor(), [], 'no project means no command log')
  assert.deepEqual(await logFor(''), [], 'an empty project means no command log')

  const second = await execOn(connA, 'echo two', wsA)
  assert.equal(second.ok, true, JSON.stringify(second))
  const allEntries = await logFor(wsA)
  assert.equal(allEntries.length, 2)
  const afterFirst = await logFor(wsA, allEntries[0].id)
  assert.equal(afterFirst.length, 1, 'sinceId only returns newer entries of this project')
  assert.equal(afterFirst[0].command, 'echo two')

  // --- interaction: a connection of another project cannot be used by id -----
  const foreignExec = await execOn(connA, 'echo intrusion', wsB)
  assert.equal(foreignExec.ok, false)
  assert.equal(foreignExec.code, 'attached-elsewhere')
  const noProjectExec = await execOn(connA, 'echo intrusion')
  assert.equal(noProjectExec.ok, false)
  assert.equal(noProjectExec.code, 'workspace-required')
  const foreignSudo = await handle('exec-sudo', { entryId: allEntries[0].id, password: 'x', workspace: wsB })
  assert.equal(foreignSudo.ok, false)
  assert.equal(foreignSudo.code, 'not-found', 'a finished command has no pending sudo prompt')
  const foreignFs = await handle('fs', { id: connA, sub: 'home', workspace: wsB })
  assert.equal(foreignFs.ok, false)
  assert.equal(foreignFs.code, 'attached-elsewhere')
  const noProjectFs = await handle('fs', { id: connA, sub: 'home' })
  assert.equal(noProjectFs.ok, false)
  assert.equal(noProjectFs.code, 'workspace-required')
  assert.equal(
    internals.records.get(connA).calls.some((call) => call.command === 'echo intrusion'),
    false,
    'a foreign exec must never reach the remote session',
  )
  assert.equal((await logFor(wsA)).length, 2, 'foreign attempts add no entries')

  // --- list: the panel sees own attached + unbound, never another project's --
  assert.deepEqual(await listIds({ workspace: wsA }), new Set([connA, connFree]))
  assert.deepEqual(await listIds({ workspace: wsB }), new Set([connB, connFree]))
  assert.deepEqual(await listIds({ workspace: '' }), new Set([connFree]))
  assert.deepEqual(await listIds({}), new Set([connA, connB, connFree]),
    'the global SSH-sessions manager still gets every profile')
  assert.deepEqual(await listIds(), new Set([connA, connB, connFree]))

  // --- terminals belong to the project of their session ----------------------
  const foreignOpen = await handle('terminal-open', { id: connA, workspace: wsB, cols: 80, rows: 24 })
  assert.equal(foreignOpen.ok, false)
  assert.equal(foreignOpen.code, 'attached-elsewhere')
  const opened = await handle('terminal-open', { id: connA, workspace: wsA, cols: 80, rows: 24 })
  assert.equal(opened.ok, true, JSON.stringify(opened))
  const terminalId = JSON.parse(opened.text).terminalId
  const terminal = internals.terminals.get(terminalId)
  assert.equal(terminal.workspace, wsA, 'the terminal remembers the project it was opened for')
  for (const [action, extra] of [
    ['terminal-read', { cursor: 0 }],
    ['terminal-input', { data: Buffer.from('id\n').toString('base64') }],
    ['terminal-resize', { cols: 100, rows: 30 }],
    ['terminal-close', {}],
  ]) {
    const foreign = await handle(action, { terminalId, workspace: wsB, ...extra })
    assert.equal(foreign.ok, false, `${action} must reject another project`)
    assert.equal(foreign.code, 'not-attached', `${action} reports a terminal of another project`)
  }
  assert.equal(terminal.stream.closed, false, 'a foreign close must not touch the shell')
  assert.equal(terminal.stream.written, '', 'a foreign input must not reach the shell')
  assert.equal(internals.terminals.has(terminalId), true)
  const ownRead = await handle('terminal-read', { terminalId, cursor: 0, workspace: wsA })
  assert.equal(ownRead.ok, true)
  const ownInput = await handle('terminal-input', {
    terminalId, data: Buffer.from('id\n').toString('base64'), workspace: wsA,
  })
  assert.equal(ownInput.ok, true)
  assert.equal(terminal.stream.written, 'id\n')
  const ownClose = await handle('terminal-close', { terminalId, workspace: wsA })
  assert.equal(ownClose.ok, true)
  assert.equal(terminal.stream.closed, true)
  assert.equal(internals.terminals.has(terminalId), false)

  // --- detaching hides the history and closes the shells ---------------------
  const detachTerminal = await handle('terminal-open', { id: connA, workspace: wsA, cols: 80, rows: 24 })
  assert.equal(detachTerminal.ok, true)
  const detachTerminalId = JSON.parse(detachTerminal.text).terminalId
  const detachShell = internals.terminals.get(detachTerminalId)
  await host.unbindConnectionFromWorkspace(connA, wsA)
  assert.equal(detachShell.stream.closed, true, 'detaching closes the shells of the session')
  assert.equal(internals.terminals.has(detachTerminalId), false)
  assert.deepEqual(await logFor(wsA), [], 'a detached session hides its commands')
  assert.deepEqual(await logFor(wsB), [], 'another project never sees them')
  // Unbound, the session shows up for the attach dialog, not as a tab/history.
  assert.deepEqual(await listIds({ workspace: wsA }), new Set([connA, connFree]))

  // --- history stays pinned to the project where the command ran -------------
  await host.bindConnectionToWorkspace(connA, wsB)
  assert.deepEqual(await logFor(wsA), [], 'detached from A: its history is hidden')
  assert.deepEqual(await logFor(wsB), [], 'moved to B: old commands do not move with the session')
  const bExec = await execOn(connA, 'echo b-side', wsB)
  assert.equal(bExec.ok, true, JSON.stringify(bExec))
  const bEntries = await logFor(wsB)
  assert.deepEqual(bEntries.map((entry) => entry.command), ['echo b-side'])
  assert.deepEqual(await logFor(wsA), [])
  await host.unbindConnectionFromWorkspace(connA, wsB)
  await host.bindConnectionToWorkspace(connA, wsA)
  const restored = await logFor(wsA)
  assert.deepEqual(restored.map((entry) => entry.command), ['echo hello', 'echo two'],
    'back in A, only the commands that ran in A return')
  assert.equal(restored.some((entry) => entry.command === 'echo b-side'), false)
  assert.deepEqual(await logFor(wsB), [], 'B no longer sees the session or its command')

  // --- sudo prompt: only the owning project can submit or cancel -------------
  const pendingRun = handle('exec', {
    id: connA, command: 'rm -rf /', sudo: true, workspace: wsA, timeoutMs: 5000,
  })
  let pendingEntry
  for (let attempt = 0; attempt < 100; attempt += 1) {
    pendingEntry = (await logFor(wsA)).find((entry) => entry.awaitingPassword === true)
    if (pendingEntry !== undefined) break
    await delay(20)
  }
  assert.ok(pendingEntry, 'the sudo command waits for a password in its project')
  const beforeForeignSudo = internals.records.get(connA).calls.length
  const foreignPassword = await handle('exec-sudo', {
    entryId: pendingEntry.id, password: 's3cret', workspace: wsB,
  })
  assert.equal(foreignPassword.ok, false)
  assert.equal(foreignPassword.code, 'attached-elsewhere')
  assert.equal(internals.records.get(connA).calls.length, beforeForeignSudo,
    'a foreign password must not be passed to sudo')
  const foreignDismiss = await handle('exec-sudo-cancel', {
    entryId: pendingEntry.id, workspace: wsB,
  })
  assert.equal(foreignDismiss.ok, false)
  assert.equal(
    (await logFor(wsA)).find((entry) => entry.id === pendingEntry.id).awaitingPassword,
    true,
    'a foreign cancel must not dismiss the prompt',
  )
  const ownCancel = await handle('exec-sudo-cancel', { entryId: pendingEntry.id, workspace: wsA })
  assert.equal(ownCancel.ok, true)
  const cancelled = await pendingRun
  assert.equal(cancelled.ok, false)
  assert.equal(cancelled.code, 'cancelled')

  const sudoRun = handle('exec', {
    id: connA, command: 'whoami', sudo: true, workspace: wsA, timeoutMs: 5000,
  })
  let sudoEntry
  for (let attempt = 0; attempt < 100; attempt += 1) {
    sudoEntry = (await logFor(wsA)).find((entry) => entry.awaitingPassword === true)
    if (sudoEntry !== undefined) break
    await delay(20)
  }
  assert.ok(sudoEntry)
  const ownPassword = await handle('exec-sudo', {
    entryId: sudoEntry.id, password: 's3cret', workspace: wsA,
  })
  assert.equal(ownPassword.ok, true, JSON.stringify(ownPassword))
  const finished = await sudoRun
  assert.equal(finished.ok, true, JSON.stringify(finished))
  assert.equal(JSON.parse(finished.text).stdout, 'root\n')
  const sudoCall = internals.records.get(connA).calls.find((call) => call.command.startsWith('LC_ALL=C sudo -S'))
  assert.ok(sudoCall !== undefined)
  assert.match(sudoCall.stdin, /s3cret/u, 'the password is passed to sudo over stdin')
  assert.equal(JSON.stringify(await logFor(wsA)).includes('s3cret'), false,
    'the password is never written to the command log')

  // --- HTTP bridge: the project comes from the calling session, not the body --
  const handler = host.createSshHost('tok', async (sessionId) => {
    if (sessionId === 'sess-a') return wsA
    if (sessionId === 'sess-b') return wsB
    return ''
  })
  const viaSession = await callHost(handler, {
    action: 'exec', id: connA, command: 'echo via-a', sessionId: 'sess-a', workspace: wsB, timeoutMs: 5000,
  })
  assert.equal(viaSession.status, 200)
  assert.equal(viaSession.body.ok, true, JSON.stringify(viaSession.body))
  assert.equal((await logFor(wsA)).some((entry) => entry.command === 'echo via-a'), true)
  assert.equal((await logFor(wsB)).some((entry) => entry.command === 'echo via-a'), false)

  const intruder = await callHost(handler, {
    action: 'exec', id: connA, command: 'echo intrusion', sessionId: 'sess-b', workspace: wsA, timeoutMs: 5000,
  })
  assert.equal(intruder.body.ok, false)
  assert.equal(intruder.body.code, 'attached-elsewhere')
  assert.equal(
    internals.records.get(connA).calls.some((call) => call.command === 'echo intrusion'),
    false,
    'a forged workspace in the body must not let another session run a command',
  )
  const forged = await callHost(handler, {
    action: 'exec', id: connA, command: 'echo forged', workspace: wsA, timeoutMs: 5000,
  })
  assert.equal(forged.body.ok, false)
  assert.equal(forged.body.code, 'workspace-required',
    'without a session the body workspace is ignored and the call fails closed')
  assert.equal(
    internals.records.get(connA).calls.some((call) => call.command === 'echo forged'),
    false,
  )

  const logViaA = await callHost(handler, {
    action: 'exec-log', sessionId: 'sess-a', workspace: wsB,
  })
  const logViaAEntries = JSON.parse(logViaA.body.text).entries
  assert.equal(logViaAEntries.some((entry) => entry.command === 'echo via-a'), true)
  assert.equal(logViaAEntries.some((entry) => entry.command === 'echo b-side'), false,
    'the session decides the project, the body workspace is ignored')
  const listViaA = await callHost(handler, { action: 'list', sessionId: 'sess-a', workspace: wsB })
  assert.deepEqual(new Set(listViaA.body.connections.map((connection) => connection.id)),
    new Set([connA, connFree]))
  const listManager = await callHost(handler, { action: 'list' })
  assert.deepEqual(new Set(listManager.body.connections.map((connection) => connection.id)),
    new Set([connA, connB, connFree]))

  console.log('ok   SSH sessions, commands, terminals and sudo prompts stay inside their project')
} finally {
  try {
    const host = await import('../src/ssh-host.js')
    host.closeAllSshSessions()
  } catch { /* host never loaded */ }
  await rm(rawA, remove)
  await rm(rawB, remove)
  await rm(home, remove)
}
