import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { mkdtemp, readFile, readdir, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const home = await mkdtemp(join(tmpdir(), 'bpnd-agent-log-home-'))
const profile = join(home, 'profile')
const rawWorkspace = await mkdtemp(join(tmpdir(), 'bpnd-agent-log-ws-'))
process.env.DSH_HOME = home
process.env.DSH_PROFILE_DIR = profile
const workspace = await realpath(rawWorkspace)
const cleanup = [rawWorkspace, home]

function fakeRecord(id) {
  const record = {
    id,
    state: 'connected',
    client: {
      exec(command, callback) {
        const channel = new EventEmitter()
        channel.stderr = new EventEmitter()
        channel.write = () => {}
        channel.end = () => {}
        channel.close = () => {}
        setImmediate(() => {
          callback(null, channel)
          setImmediate(() => {
            let stdout = 'ok\n'
            let stderr = ''
            if (command === 'echo hello') stdout = 'hello\n'
            else if (command === 'echo two') stdout = 'two\n'
            else if (command === 'echo morning') stderr = 'warn\n'
            else if (command === 'exit seven') stdout = ''
            else if (command === 'echo b-side') stdout = 'b\n'
            if (stdout !== '') channel.emit('data', Buffer.from(stdout))
            if (stderr !== '') channel.stderr.emit('data', Buffer.from(stderr))
            channel.emit('close', command === 'exit seven' ? 7 : 0)
          })
        })
      },
    },
  }
  return record
}

try {
  const host = await import('../src/ssh-host.js')
  const internals = host.__internals
  const handle = (action, body) => internals.handle(action, body)
  const created = await internals.create({
    title: 'alpha', host: 'a.test', port: 22, user: 'u', auth: 'password',
  })
  const connectionId = created.connection.id
  await host.bindConnectionToWorkspace(connectionId, workspace)
  internals.records.set(connectionId, fakeRecord(connectionId))

  const exec = (command, extra = {}) => handle('exec', {
    id: connectionId, command, workspace, timeoutMs: 5000, ...extra,
  })
  const setLog = async (enabled) => {
    const result = await handle('agent-log', { op: 'set', enabled, workspace })
    assert.equal(result.ok, true, JSON.stringify(result))
    return JSON.parse(result.text)
  }
  const logToggle = async () => {
    const result = await handle('agent-log', { op: 'get', workspace })
    assert.equal(result.ok, true, JSON.stringify(result))
    return JSON.parse(result.text)
  }
  const entries = async () => {
    const result = await handle('exec-log', { workspace })
    assert.equal(result.ok, true, JSON.stringify(result))
    return JSON.parse(result.text).entries
  }
  const logRoot = join(workspace, '.dsh-bpnd-agent-logs')
  const sessionDir = join(logRoot, 'alpha_u@a.test')

  const initial = await logToggle()
  assert.equal(initial.enabled, true, 'logging is on by default')
  assert.equal(initial.notice, true, 'the first-use notice starts unseen')
  const rootBefore = await readdir(workspace)
  assert.equal(rootBefore.includes('.dsh-bpnd-agent-logs'), false, 'the default state must not create the folder')
  const noticed = await handle('agent-log', { op: 'notice', workspace })
  assert.equal(noticed.ok, true, JSON.stringify(noticed))
  assert.equal((await logToggle()).notice, false)

  const first = await exec('echo hello')
  assert.equal(first.ok, true, JSON.stringify(first))
  const firstFiles = (await readdir(sessionDir)).filter((name) => name.endsWith('.log'))
  assert.equal(firstFiles.length, 1)
  assert.match(firstFiles[0], /^\d{4}-\d{2}-\d{2}_\d{2}-\d{2}-\d{2}\.log$/u)
  const firstText = await readFile(join(sessionDir, firstFiles[0]), 'utf8')
  assert.match(firstText, /^\$ echo hello$/mu)
  assert.match(firstText, /^connection: alpha$/mu)
  assert.match(firstText, /^user: u@a\.test$/mu)
  assert.match(firstText, /^exit: 0$/mu)
  assert.match(firstText, /^duration_ms: \d+$/mu)
  assert.match(firstText, /^stdout:\nhello\n\nstderr:\n/mu)

  const failed = await exec('exit seven')
  assert.equal(failed.ok, true, JSON.stringify(failed))
  const failedText = await readFile(join(sessionDir, firstFiles[0]), 'utf8')
  assert.match(failedText, /^exit: 7$/mu)

  await setLog(false)
  const hiddenFirstFiles = (await readdir(sessionDir)).filter((name) => name.endsWith('.log'))
  await exec('echo b-side')
  const afterDisabled = (await entries()).find((entry) => entry.command === 'echo b-side')
  assert.ok(afterDisabled)
  assert.equal(afterDisabled.logged, false)
  const filesWhileDisabled = (await readdir(sessionDir)).filter((name) => name.endsWith('.log'))
  assert.deepEqual(filesWhileDisabled, hiddenFirstFiles)
  await setLog(true)
  const imported = await handle('agent-log', { op: 'import', workspace, ids: [afterDisabled.id] })
  assert.equal(imported.ok, true, JSON.stringify(imported))
  assert.deepEqual(JSON.parse(imported.text).written, [afterDisabled.id])
  const importedText = await readFile(join(sessionDir, (await readdir(sessionDir)).filter((name) => name.endsWith('.log')).sort()[0]), 'utf8')
  assert.match(importedText, /^\$ echo b-side$/mu)
  const importedAgain = await handle('agent-log', { op: 'import', workspace, ids: [afterDisabled.id] })
  assert.equal(importedAgain.ok, true, JSON.stringify(importedAgain))
  assert.deepEqual(JSON.parse(importedAgain.text).written, [])

  await rm(logRoot, { recursive: true, force: true })
  await exec('echo two')
  const recreated = (await readdir(sessionDir)).filter((name) => name.endsWith('.log'))
  assert.equal(recreated.length, 1)
  const recreatedText = await readFile(join(sessionDir, recreated[0]), 'utf8')
  assert.match(recreatedText, /^\$ echo two$/mu)

  // Imported entries keep their own local day: a command from another day opens
  // that day's file instead of mixing with today's log.
  await setLog(false)
  await exec('echo morning')
  const morningEntry = host.execLogSnapshot('', workspace).find((entry) => entry.command === 'echo morning')
  assert.ok(morningEntry)
  const old = new Date(2026, 0, 2, 23, 55, 0)
  morningEntry.startedAt = new Date(old.getTime() - 1000).toISOString()
  morningEntry.finishedAt = old.toISOString()
  await setLog(true)
  await handle('agent-log', { op: 'import', workspace, ids: [morningEntry.id] })
  const fileNames = (await readdir(sessionDir)).filter((name) => name.endsWith('.log'))
  assert.equal(fileNames.some((name) => name.startsWith('2026-01-02_')), true, fileNames.join(', '))
  const otherWorkspace = await mkdtemp(join(tmpdir(), 'bpnd-agent-log-other-'))
  cleanup.push(otherWorkspace)
  const other = await handle('agent-log', { op: 'get', workspace: await realpath(otherWorkspace) })
  assert.equal(other.ok, true, JSON.stringify(other))
  assert.equal(JSON.parse(other.text).enabled, true)

  console.log('ok   agent log: lazy folder, import, recreation, day split, per-project state')
} finally {
  for (const path of cleanup) {
    try { await rm(path, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }) } catch { /* best effort */ }
  }
}
