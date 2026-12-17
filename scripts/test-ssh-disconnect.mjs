import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const home = await mkdtemp(join(tmpdir(), 'bpnd-ssh-disconnect-'))
process.env.DSH_HOME = home

class FakeClient extends EventEmitter {
  constructor() {
    super()
    this.connected = false
    this.ended = false
    this.connectCalls = 0
  }
  connect(config) {
    this.connectCalls += 1
    this.config = config
  }
  end() {
    if (this.ended) return
    this.ended = true
    setImmediate(() => {
      if (!this.connected) {
        this.emit('error', Object.assign(new Error('socket closed while connecting'), { level: 'client-socket' }))
      }
      this.emit('close')
    })
  }
}

const settle = () => new Promise((resolve) => setImmediate(resolve))

async function waitFor(check, label) {
  const started = Date.now()
  while (!check()) {
    if (Date.now() - started > 1000) throw new Error('timeout: ' + label)
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
}

try {
  const { __internals } = await import('../src/ssh-host.js')
  const { attemptSession, disconnect, records } = __internals
  const id = 'test-disconnect-race'
  const connection = { id, title: 'race', host: '127.0.0.1', port: 22, user: 'u', auth: 'password' }
  const newRecord = () => ({
    id,
    client: undefined,
    state: 'connecting',
    message: '',
    reason: '',
    fingerprint: '',
    pendingFingerprint: '',
    auth: 'password',
    manual: false,
    attempts: 0,
    attemptId: 0,
    attemptClient: undefined,
    reconnectTimer: undefined,
  })

  // Disconnecting while the connection attempt is still in flight must cancel
  // the attempt: no "error" may replace the "idle" state a few seconds later.
  const record = newRecord()
  records.set(id, record)
  let fake
  const pending = attemptSession(record, connection, { password: 'secret' }, () => {
    fake = new FakeClient()
    return fake
  })
  await waitFor(() => fake !== undefined && record.attemptClient === fake, 'attempt client')
  const stopped = await disconnect(id)
  assert.equal(stopped.state, 'idle')
  assert.equal(record.state, 'idle')
  assert.equal(fake.ended, true)
  const cancelled = await pending
  await settle()
  assert.equal(cancelled.ok, false)
  assert.equal(cancelled.error, 'cancelled')
  assert.equal(record.state, 'idle')
  assert.equal(record.message, '')
  assert.equal(record.reason, '')
  records.delete(id)

  // The normal established-session disconnect also stays idle after the old
  // client's close event arrives.
  const record2 = newRecord()
  records.set(id, record2)
  let fake2
  const pending2 = attemptSession(record2, connection, { password: 'secret' }, () => {
    fake2 = new FakeClient()
    return fake2
  })
  await waitFor(() => fake2 !== undefined && record2.attemptClient === fake2, 'connected client')
  fake2.connected = true
  fake2.emit('ready')
  const connected = await pending2
  assert.equal(connected.ok, true)
  assert.equal(record2.state, 'connected')
  assert.equal(record2.client, fake2)
  await disconnect(id)
  await settle()
  assert.equal(record2.state, 'idle')
  assert.equal(record2.message, '')
  assert.equal(fake2.ended, true)
  records.delete(id)

  // A real connection failure must still be reported as an error.
  const record3 = newRecord()
  records.set(id, record3)
  let fake3
  const pending3 = attemptSession(record3, connection, { password: 'bad' }, () => {
    fake3 = new FakeClient()
    return fake3
  })
  await waitFor(() => fake3 !== undefined && record3.attemptClient === fake3, 'failing client')
  fake3.emit('error', Object.assign(new Error('connect ECONNREFUSED 127.0.0.1:22'), { code: 'ECONNREFUSED' }))
  const failed = await pending3
  await settle()
  assert.equal(failed.ok, false)
  assert.equal(record3.state, 'error')
  assert.equal(record3.reason, 'refused')
  records.delete(id)

  console.log('ok   SSH manual disconnect cancels in-flight attempts and stays idle')
} finally {
  await rm(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 })
}
