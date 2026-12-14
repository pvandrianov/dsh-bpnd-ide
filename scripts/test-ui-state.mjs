import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const home = await mkdtemp(join(tmpdir(), 'bpnd-ui-state-'))
const file = join(home, 'ui-state.json')
process.env.DSH_HOME = home
process.env.DSH_PROFILE_DIR = join(home, 'profile')
process.env.BPND_IDE_UI_STATE_FILE = file

const remove = { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }

try {
  const { __internals } = await import('../index.js')
  const call = (request) => __internals.uiState({}, {}, request)

  // A missing file is an empty state, not an error.
  const empty = JSON.parse((await call({ op: 'get', sessionId: 's1' })).text)
  assert.deepEqual(empty.state, {})

  // Patches merge per section inside one session and stay isolated per session.
  const terminals = { active: 'term-1', items: [{ key: 'term-1', connectionId: 'id-1', title: 'Mint', terminalId: 't-1' }] }
  assert.equal((await call({ op: 'patch', sessionId: 's1', patch: { terminals } })).kind, 'ok')
  assert.equal((await call({ op: 'patch', sessionId: 's1', patch: { localTree: { expanded: ['src'] } } })).kind, 'ok')
  assert.equal((await call({ op: 'patch', sessionId: 's1', patch: { 'sshTree:id-1': { rootPath: '/home/p', expanded: ['/home/p/src'] } } })).kind, 'ok')
  const merged = JSON.parse((await call({ op: 'get', sessionId: 's1' })).text).state
  assert.deepEqual(merged.terminals, terminals)
  assert.deepEqual(merged.localTree, { expanded: ['src'] })
  assert.deepEqual(merged['sshTree:id-1'], { rootPath: '/home/p', expanded: ['/home/p/src'] })
  assert.deepEqual(JSON.parse((await call({ op: 'get', sessionId: 's2' })).text).state, {})

  // The panel sends no sessionId in the payload; the invocation carries it.
  const viaInvocation = await __internals.uiState({}, { agent: { id: 'agent-session' } }, {
    op: 'patch',
    patch: { localTree: { expanded: ['docs'] } },
  })
  assert.equal(viaInvocation.kind, 'ok')
  const storedAgent = JSON.parse((await __internals.uiState({}, {}, {
    op: 'get',
    sessionId: 'agent-session',
  })).text).state
  assert.deepEqual(storedAgent.localTree, { expanded: ['docs'] })

  // The state lands in the profile file as JSON.
  const written = JSON.parse(await readFile(file, 'utf8'))
  assert.deepEqual(written.sessions.s1.terminals, terminals)

  // A later patch replaces only its own section.
  assert.equal((await call({ op: 'patch', sessionId: 's1', patch: { terminals: { active: '', items: [] } } })).kind, 'ok')
  const after = JSON.parse((await call({ op: 'get', sessionId: 's1' })).text).state
  assert.deepEqual(after.terminals, { active: '', items: [] })
  assert.deepEqual(after.localTree, { expanded: ['src'] })

  // Bad requests are refused without touching the file.
  assert.equal((await call({ op: 'get', sessionId: '../evil' })).kind, 'error')
  assert.equal((await call({ op: 'patch', sessionId: 's1', patch: [] })).kind, 'error')
  assert.equal((await call({ op: 'patch', sessionId: 's1', patch: { big: 'x'.repeat(300 * 1024) } })).kind, 'error')

  // Only the newest 50 sessions are kept.
  for (let index = 0; index < 60; index += 1) {
    assert.equal((await call({ op: 'patch', sessionId: `bulk-${index}`, patch: { localTree: { expanded: [] } } })).kind, 'ok')
  }
  const kept = JSON.parse(await readFile(file, 'utf8')).sessions
  assert.equal(Object.keys(kept).length, 50)
  assert.equal(kept['bulk-59'] !== undefined, true)
  assert.equal(kept['bulk-0'], undefined)

  console.log('ok   panel state stored in the profile and restored per session')
} finally {
  await rm(home, remove)
}
