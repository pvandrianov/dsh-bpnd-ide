import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { mkdtemp, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const home = await mkdtemp(join(tmpdir(), 'bpnd-ssh-scope-home-'))
const rawA = await mkdtemp(join(tmpdir(), 'bpnd-ssh-scope-a-'))
const rawB = await mkdtemp(join(tmpdir(), 'bpnd-ssh-scope-b-'))
const rawC = await mkdtemp(join(tmpdir(), 'bpnd-ssh-scope-c-'))
process.env.DSH_HOME = home
const wsA = await realpath(rawA)
const wsB = await realpath(rawB)
const wsC = await realpath(rawC)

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
            let stdout = ''
            let stderr = ''
            if (command === 'sudo -n true') {
              code = 1
            } else if (command.startsWith('LC_ALL=C sudo -S')) {
              stdout = 'root\n'
            } else if (command.startsWith('echo ')) {
              stdout = command.slice(5) + '\n'
            } else {
              stdout = 'ok\n'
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

  // One connection is shared by A and B; B has a second private connection.
  assert.equal((await host.bindConnectionToWorkspace(connA, wsA)).ok, true)
  assert.equal((await host.bindConnectionToWorkspace(connA, wsB)).ok, true)
  assert.equal((await host.bindConnectionToWorkspace(connB, wsB)).ok, true)
  const recordA = fakeRecord(connA)
  const recordB = fakeRecord(connB)
  internals.records.set(connA, recordA)
  internals.records.set(connB, recordB)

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
  const listFor = async (body) => {
    const result = await handle('list', body)
    assert.equal(result.ok, true, JSON.stringify(result))
    return result.connections
  }
  const pendingEntry = async (workspace, command) => {
    for (let attempt = 0; attempt < 100; attempt += 1) {
      const entry = (await logFor(workspace)).find((item) => item.awaitingPassword === true
        && item.command === command)
      if (entry !== undefined) return entry
      await delay(20)
    }
    return undefined
  }

  // --- command log: own project only; workspace is recorded at execution ----
  const first = await execOn(connA, 'echo hello', wsA)
  assert.equal(first.ok, true, JSON.stringify(first))
  const firstEntries = await logFor(wsA)
  assert.equal(firstEntries.length, 1)
  assert.equal(firstEntries[0].workspace, wsA, 'the entry remembers the project it ran in')
  assert.equal(firstEntries[0].stdout, 'hello\n')
  assert.deepEqual(await logFor(wsB), [], 'sharing the connection does not expose A commands to B')
  assert.deepEqual(await logFor(), [], 'no project means no command log')
  assert.deepEqual(await logFor(''), [], 'an empty project means no command log')

  const second = await execOn(connA, 'echo two', wsA)
  assert.equal(second.ok, true)
  const allEntries = await logFor(wsA)
  assert.equal(allEntries.length, 2)
  const afterFirst = await logFor(wsA, allEntries[0].id)
  assert.equal(afterFirst.length, 1, 'sinceId only returns newer entries of this project')
  assert.equal(afterFirst[0].command, 'echo two')

  const [parallelA, parallelB] = await Promise.all([
    execOn(connA, 'echo and-a', wsA),
    execOn(connA, 'echo and-b', wsB),
  ])
  assert.equal(parallelA.ok, true, 'A can run on the shared connection')
  assert.equal(parallelB.ok, true, 'B can run on the same connection simultaneously')
  assert.deepEqual((await logFor(wsA)).map((entry) => entry.command), ['echo hello', 'echo two', 'echo and-a'])
  assert.deepEqual((await logFor(wsB)).map((entry) => entry.command), ['echo and-b'])
  assert.equal((await logFor(wsB)).some((entry) => entry.workspace !== wsB), false)

  // --- a third, unattached project cannot use the shared connection by id ----
  const foreignExec = await execOn(connA, 'echo intrusion', wsC)
  assert.equal(foreignExec.ok, false)
  assert.equal(foreignExec.code, 'attached-elsewhere')
  const noProjectExec = await execOn(connA, 'echo intrusion')
  assert.equal(noProjectExec.ok, false)
  assert.equal(noProjectExec.code, 'workspace-required')
  const foreignFs = await handle('fs', { id: connA, sub: 'home', workspace: wsC })
  assert.equal(foreignFs.ok, false)
  assert.equal(foreignFs.code, 'attached-elsewhere')
  const noProjectFs = await handle('fs', { id: connA, sub: 'home' })
  assert.equal(noProjectFs.ok, false)
  assert.equal(noProjectFs.code, 'workspace-required')
  assert.equal(recordA.calls.some((call) => call.command === 'echo intrusion'), false,
    'a foreign exec must never reach the remote session')
  assert.equal((await logFor(wsA)).length, 3, 'foreign attempts add no entries')

  // --- list marks only the requesting project's attachment --------------------
  const listA = await listFor({ workspace: wsA })
  const listB = await listFor({ workspace: wsB })
  const listC = await listFor({ workspace: wsC })
  assert.deepEqual(new Set(listA.map((item) => item.id)), new Set([connA, connB, connFree]),
    'profiles used only by another project stay available for attachment')
  assert.equal(listA.find((item) => item.id === connA).attachedHere, true)
  assert.equal(listA.find((item) => item.id === connA).attachedCount, 2)
  assert.equal(listA.find((item) => item.id === connB).attachedHere, false)
  assert.equal(listA.find((item) => item.id === connB).attachedCount, 1)
  assert.equal(listB.find((item) => item.id === connA).attachedHere, true)
  assert.equal(listB.find((item) => item.id === connB).attachedHere, true)
  assert.equal(listC.find((item) => item.id === connA).attachedHere, false)
  assert.deepEqual(await listFor({ workspace: '' }), listC.map((item) => ({ ...item, attachedHere: false })))
  assert.deepEqual(await listFor({}), listC.map((item) => ({ ...item, attachedHere: false })),
    'the global SSH-sessions manager still gets every profile')

  // --- two projects have separate terminals on one live connection ------------
  const openA = await handle('terminal-open', { id: connA, workspace: wsA, cols: 80, rows: 24 })
  const openB = await handle('terminal-open', { id: connA, workspace: wsB, cols: 80, rows: 24 })
  assert.equal(openA.ok, true, JSON.stringify(openA))
  assert.equal(openB.ok, true, JSON.stringify(openB))
  const terminalAId = JSON.parse(openA.text).terminalId
  const terminalBId = JSON.parse(openB.text).terminalId
  assert.notEqual(terminalAId, terminalBId)
  const terminalA = internals.terminals.get(terminalAId)
  const terminalB = internals.terminals.get(terminalBId)
  assert.equal(terminalA.workspace, wsA)
  assert.equal(terminalB.workspace, wsB)
  const foreignOpen = await handle('terminal-open', { id: connA, workspace: wsC, cols: 80, rows: 24 })
  assert.equal(foreignOpen.ok, false)
  assert.equal(foreignOpen.code, 'attached-elsewhere')

  // Another project cannot read, type into, resize or close a terminal it does
  // not own, even with the correct terminal id.
  for (const [action, extra] of [
    ['terminal-read', { cursor: 0 }],
    ['terminal-input', { data: Buffer.from('other\n').toString('base64') }],
    ['terminal-resize', { cols: 100, rows: 30 }],
    ['terminal-close', {}],
  ]) {
    const foreign = await handle(action, { terminalId: terminalAId, workspace: wsB, ...extra })
    assert.equal(foreign.ok, false, `${action} must reject another project`)
    assert.equal(foreign.code, 'not-attached', `${action} reports a terminal of another project`)
  }
  assert.equal(terminalA.stream.closed, false, 'a foreign close must not touch A shell')
  assert.equal(terminalA.stream.written, '', 'a foreign input must not reach A shell')
  assert.equal(internals.terminals.has(terminalAId), true)
  assert.equal((await handle('terminal-read', { terminalId: terminalBId, cursor: 0, workspace: wsA })).code,
    'not-attached', 'A cannot read B terminal')
  assert.equal((await handle('terminal-input', {
    terminalId: terminalBId, data: Buffer.from('a\n').toString('base64'), workspace: wsA,
  })).code, 'not-attached', 'A cannot type into B terminal')

  assert.equal((await handle('terminal-input', {
    terminalId: terminalAId, data: Buffer.from('a\n').toString('base64'), workspace: wsA,
  })).ok, true)
  assert.equal((await handle('terminal-input', {
    terminalId: terminalBId, data: Buffer.from('b\n').toString('base64'), workspace: wsB,
  })).ok, true)
  assert.equal(terminalA.stream.written, 'a\n')
  assert.equal(terminalB.stream.written, 'b\n')

  // --- sudo prompt: only the project that issued the command can answer --------
  const pendingARun = handle('exec', {
    id: connA, command: 'rm -rf /', sudo: true, workspace: wsA, timeoutMs: 5000,
  })
  const pendingBRun = handle('exec', {
    id: connA, command: 'whoami', sudo: true, workspace: wsB, timeoutMs: 5000,
  })
  const pendingA = await pendingEntry(wsA, 'rm -rf /')
  const pendingB = await pendingEntry(wsB, 'whoami')
  assert.ok(pendingA, 'A sudo command waits for a password in A')
  assert.ok(pendingB, 'B sudo command waits for a password in B')
  const beforeForeignSudo = recordA.calls.length
  const foreignPassword = await handle('exec-sudo', {
    entryId: pendingA.id, password: 's3cret', workspace: wsB,
  })
  assert.equal(foreignPassword.ok, false)
  assert.equal(foreignPassword.code, 'not-attached', 'B is attached to the connection but does not own A command')
  const foreignDismiss = await handle('exec-sudo-cancel', {
    entryId: pendingA.id, workspace: wsB,
  })
  assert.equal(foreignDismiss.ok, false)
  assert.equal(recordA.calls.length, beforeForeignSudo, 'a foreign password must not be passed to sudo')
  assert.equal((await logFor(wsA)).find((entry) => entry.id === pendingA.id).awaitingPassword, true)

  // --- detaching A closes only A terminals and only A sudo prompt ---------------
  assert.equal((await host.unbindConnectionFromWorkspace(connA, wsA)).ok, true)
  assert.equal(terminalA.stream.closed, true, 'detaching A closes A shell')
  assert.equal(internals.terminals.has(terminalAId), false)
  assert.equal(terminalB.stream.closed, false, 'detaching A must not close B shell')
  assert.equal(internals.terminals.has(terminalBId), true)
  const cancelledA = await pendingARun
  assert.equal(cancelledA.ok, false)
  assert.equal(cancelledA.code, 'not-attached')
  const bEntriesAfterDetach = await logFor(wsB)
  const bPending = bEntriesAfterDetach.find((entry) => entry.id === pendingB.id)
  assert.equal(bPending.awaitingPassword, true, 'detaching A does not cancel B pending sudo')
  assert.deepEqual(bEntriesAfterDetach.map((entry) => entry.command), ['echo and-b', 'whoami'])
  assert.deepEqual(await logFor(wsA), [], 'A no longer sees the shared connection history')
  assert.equal((await execOn(connA, 'echo blocked', wsA)).code, 'attached-elsewhere')
  assert.equal((await execOn(connA, 'echo b-still', wsB)).ok, true,
    'B keeps using the shared connection after A is detached')
  assert.equal(recordA.calls.some((call) => call.command === 'echo blocked'), false)

  const listAfterDetach = await listFor({ workspace: wsA })
  const detachedA = listAfterDetach.find((item) => item.id === connA)
  assert.equal(detachedA.attachedHere, false)
  assert.equal(detachedA.attachedCount, 1)
  assert.equal((await listFor({ workspace: wsB })).find((item) => item.id === connA).attachedHere, true)

  // B can complete its own sudo request after A was detached.
  const ownPassword = await handle('exec-sudo', {
    entryId: pendingB.id, password: 's3cret', workspace: wsB,
  })
  assert.equal(ownPassword.ok, true, JSON.stringify(ownPassword))
  const finishedB = await pendingBRun
  assert.equal(finishedB.ok, true, JSON.stringify(finishedB))
  assert.equal(JSON.parse(finishedB.text).stdout, 'root\n')
  const sudoCall = recordA.calls.find((call) => call.command.startsWith('LC_ALL=C sudo -S'))
  assert.ok(sudoCall !== undefined)
  assert.match(sudoCall.stdin, /s3cret/u, 'the password is passed to sudo over stdin')
  assert.equal(JSON.stringify(await logFor(wsB)).includes('s3cret'), false,
    'the password is never written to the command log')
  assert.equal(JSON.stringify(await logFor(wsA)).includes('s3cret'), false)
  assert.equal((await handle('terminal-input', {
    terminalId: terminalBId, data: Buffer.from('still\n').toString('base64'), workspace: wsB,
  })).ok, true, 'B terminal survives detaching A')
  assert.equal((await handle('terminal-close', { terminalId: terminalBId, workspace: wsB })).ok, true)
  assert.equal(terminalB.stream.closed, true)

  // --- history stays pinned to the project where each command ran --------------
  const bExec = await execOn(connA, 'echo b-side', wsB)
  assert.equal(bExec.ok, true)
  const bCommands = (await logFor(wsB)).map((entry) => entry.command)
  assert.ok(bCommands.includes('echo b-side'))
  assert.equal(bCommands.includes('echo hello'), false)
  assert.equal((await host.bindConnectionToWorkspace(connA, wsA)).ok, true)
  const restoredA = await logFor(wsA)
  assert.deepEqual(restoredA.map((entry) => entry.command), ['echo hello', 'echo two', 'echo and-a', 'rm -rf /'],
    're-attaching A returns only commands that ran in A')
  assert.equal(restoredA.find((entry) => entry.command === 'rm -rf /').error, 'not-attached',
    'A cancelled sudo command remains in A history only')
  assert.deepEqual((await logFor(wsB)).map((entry) => entry.command),
    ['echo and-b', 'whoami', 'echo b-still', 'echo b-side'],
    'A detach/reattach never mixes B history')

  // A can open a new terminal after re-attaching; the old A terminal is gone.
  const reopened = await handle('terminal-open', { id: connA, workspace: wsA, cols: 80, rows: 24 })
  assert.equal(reopened.ok, true)
  const reopenedId = JSON.parse(reopened.text).terminalId
  assert.notEqual(reopenedId, terminalAId)
  assert.equal((await handle('terminal-close', { terminalId: reopenedId, workspace: wsA })).ok, true)

  // --- HTTP bridge: both project sessions may use the same shared connection ---
  const handler = host.createSshHost('tok', async (sessionId) => {
    if (sessionId === 'sess-a') return wsA
    if (sessionId === 'sess-b') return wsB
    if (sessionId === 'sess-c') return wsC
    return ''
  })
  const viaA = await callHost(handler, {
    action: 'exec', id: connA, command: 'echo via-a', sessionId: 'sess-a', workspace: wsB, timeoutMs: 5000,
  })
  assert.equal(viaA.status, 200)
  assert.equal(viaA.body.ok, true, JSON.stringify(viaA.body))
  assert.equal((await logFor(wsA)).some((entry) => entry.command === 'echo via-a'), true)
  assert.equal((await logFor(wsB)).some((entry) => entry.command === 'echo via-a'), false,
    'a forged workspace in the body is ignored')
  const viaB = await callHost(handler, {
    action: 'exec', id: connA, command: 'echo via-b', sessionId: 'sess-b', workspace: wsA, timeoutMs: 5000,
  })
  assert.equal(viaB.body.ok, true, JSON.stringify(viaB.body))
  assert.equal((await logFor(wsB)).some((entry) => entry.command === 'echo via-b'), true)
  assert.equal((await logFor(wsA)).some((entry) => entry.command === 'echo via-b'), false)

  const intruder = await callHost(handler, {
    action: 'exec', id: connA, command: 'echo intrusion', sessionId: 'sess-c', workspace: wsA, timeoutMs: 5000,
  })
  assert.equal(intruder.body.ok, false)
  assert.equal(intruder.body.code, 'attached-elsewhere', 'unattached project stays rejected')
  assert.equal(recordA.calls.some((call) => call.command === 'echo intrusion'), false,
    'a forged workspace in the body must not let another session run a command')
  const forged = await callHost(handler, {
    action: 'exec', id: connA, command: 'echo forged', workspace: wsA, timeoutMs: 5000,
  })
  assert.equal(forged.body.ok, false)
  assert.equal(forged.body.code, 'workspace-required',
    'without a session the body workspace is ignored and the call fails closed')
  assert.equal(recordA.calls.some((call) => call.command === 'echo forged'), false)

  const logViaA = await callHost(handler, { action: 'exec-log', sessionId: 'sess-a', workspace: wsB })
  const logViaAEntries = JSON.parse(logViaA.body.text).entries
  assert.equal(logViaAEntries.some((entry) => entry.command === 'echo via-a'), true)
  assert.equal(logViaAEntries.some((entry) => entry.command === 'echo via-b'), false,
    'A sees only its own commands on the shared connection')
  const logViaB = await callHost(handler, { action: 'exec-log', sessionId: 'sess-b', workspace: wsA })
  const logViaBEntries = JSON.parse(logViaB.body.text).entries
  assert.equal(logViaBEntries.some((entry) => entry.command === 'echo via-b'), true)
  assert.equal(logViaBEntries.some((entry) => entry.command === 'echo via-a'), false,
    'B sees only its own commands on the shared connection')

  const listViaA = await callHost(handler, { action: 'list', sessionId: 'sess-a', workspace: wsB })
  assert.equal(listViaA.body.connections.length, 3)
  assert.equal(listViaA.body.connections.find((item) => item.id === connA).attachedHere, true)
  assert.equal(listViaA.body.connections.find((item) => item.id === connB).attachedHere, false)
  const listManager = await callHost(handler, { action: 'list' })
  assert.deepEqual(new Set(listManager.body.connections.map((connection) => connection.id)),
    new Set([connA, connB, connFree]))
  assert.equal(listManager.body.connections.some((item) => item.attachedHere === true), false)

  console.log('ok   shared SSH has per-project commands, terminals, sudo prompts and detach scope')
} finally {
  await rm(rawA, remove)
  await rm(rawB, remove)
  await rm(rawC, remove)
  await rm(home, remove)
}
