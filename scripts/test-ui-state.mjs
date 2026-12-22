import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises'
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

  // New state belongs to the workspace: two sessions of one project share it,
  // and legacy per-session data is migrated into the project on first access.
  const wsA = join(home, 'ws-a')
  const wsB = join(home, 'ws-b')
  await mkdir(wsA, { recursive: true })
  await mkdir(wsB, { recursive: true })
  const sessions = [
    { id: 'legacy-a', header: { cwd: wsA } },
    { id: 'ws-a-2', header: { cwd: wsA } },
    { id: 'ws-b-1', header: { cwd: wsB } },
  ]
  const ctx = {
    sessions: {
      get: (id) => sessions.find((session) => session.id === id),
      list: () => sessions,
    },
  }
  const workspaceCall = (request, id) => __internals.uiState(ctx, { agent: { id } }, request)

  // Seed one old session-keyed state, then read it under the workspace key.
  await __internals.uiState({}, { agent: { id: 'legacy-a' } }, {
    op: 'patch',
    patch: { localTree: { expanded: ['old-tab'] } },
  })
  const migrated = JSON.parse((await workspaceCall({ op: 'get' }, 'legacy-a')).text)
  assert.deepEqual(migrated.state.localTree, { expanded: ['old-tab'] })
  assert.equal(typeof migrated.workspaceKey, 'string')
  assert.notEqual(migrated.workspaceKey, '')

  // A second session of the same project reads and writes the same workspace state.
  assert.equal((await workspaceCall({
    op: 'patch',
    patch: { terminals: { active: '', items: [] } },
  }, 'ws-a-2')).kind, 'ok')
  const shared = JSON.parse((await workspaceCall({ op: 'get' }, 'legacy-a')).text).state
  assert.deepEqual(shared.localTree, { expanded: ['old-tab'] })
  assert.deepEqual(shared.terminals, { active: '', items: [] })

  // Another project has its own state.
  assert.deepEqual(JSON.parse((await workspaceCall({ op: 'get' }, 'ws-b-1')).text).state, {})
  assert.equal((await workspaceCall({
    op: 'patch',
    patch: { localTree: { expanded: ['other-project'] } },
  }, 'ws-b-1')).kind, 'ok')
  assert.deepEqual(JSON.parse((await workspaceCall({ op: 'get' }, 'ws-b-1')).text).state.localTree,
    { expanded: ['other-project'] })

  const storedWorkspaces = JSON.parse(await readFile(file, 'utf8')).workspaces
  assert.equal(Object.keys(storedWorkspaces).length, 2)
  assert.deepEqual(storedWorkspaces[migrated.workspaceKey].localTree, { expanded: ['old-tab'] })

  // A cold stored Session resolves its project from the persisted header.
  const coldCtx = {
    sessions: { get: () => undefined },
    get: (name) => name === 'sessionPersistence'
      ? {
          stat: async (id) => id === 'cold-a'
            ? { header: { cwd: wsA } }
            : id === 'cold-b' ? { header: { cwd: wsB } } : undefined,
        }
      : undefined,
  }
  const coldRead = JSON.parse((await __internals.uiState(coldCtx, { agent: { id: 'cold-a' } }, { op: 'get' })).text)
  assert.equal(coldRead.workspaceKey, migrated.workspaceKey)
  assert.deepEqual(coldRead.state.localTree, { expanded: ['old-tab'] })
  assert.equal((await __internals.uiState(coldCtx, { agent: { id: 'cold-a' } }, {
    op: 'patch',
    patch: { fromCold: true },
  })).kind, 'ok')
  const afterCold = JSON.parse((await workspaceCall({ op: 'get' }, 'ws-a-2')).text).state
  assert.equal(afterCold.fromCold, true)

  // Concurrent retained panels must not lose each other's sections or fail a
  // rename onto the shared profile file.
  const raced = await Promise.all(Array.from({ length: 24 }, (_, index) => workspaceCall({
    op: 'patch',
    patch: { [`race${index}`]: index },
  }, 'ws-a-2')))
  assert.equal(raced.every((result) => result.kind === 'ok'), true)
  const afterRace = JSON.parse((await workspaceCall({ op: 'get' }, 'ws-a-2')).text).state
  for (let index = 0; index < 24; index += 1) assert.equal(afterRace[`race${index}`], index)

  // Legacy per-session states carrying split terminal areas keep the layout
  // while their terminal keys are renumbered into the merged project state.
  const wsC = join(home, 'ws-c')
  await mkdir(wsC, { recursive: true })
  sessions.push({ id: 'areas-a', header: { cwd: wsC } }, { id: 'areas-b', header: { cwd: wsC } })
  const areas = {
    active: 'term-2',
    items: [
      { key: 'term-1', connectionId: 'id-1', title: 'One', terminalId: 't-1', group: 'left' },
      { key: 'term-2', connectionId: 'id-2', title: 'Two', terminalId: 't-2', group: 'right' },
    ],
    groups: [{ id: 'left' }, { id: 'right' }],
    layout: {
      type: 'split',
      direction: 'row',
      children: [{ type: 'leaf', groupId: 'left' }, { type: 'leaf', groupId: 'right' }],
      sizes: [1, 1],
    },
    groupActive: { left: 'term-1', right: 'term-2' },
    activeGroupId: 'left',
  }
  await __internals.uiState({}, { agent: { id: 'areas-a' } }, { op: 'patch', patch: { terminals: areas } })
  await __internals.uiState({}, { agent: { id: 'areas-b' } }, {
    op: 'patch',
    patch: { terminals: { active: 'term-9', items: [{ key: 'term-9', connectionId: 'id-3', title: 'Three', terminalId: 't-3' }] } },
  })
  const mergedAreas = JSON.parse((await workspaceCall({ op: 'get' }, 'areas-a')).text).state.terminals
  assert.deepEqual(mergedAreas.groups, [{ id: 'left' }, { id: 'right' }])
  assert.deepEqual(mergedAreas.layout, areas.layout)
  assert.deepEqual(mergedAreas.groupActive, { left: 'term-1', right: 'term-2' })
  assert.equal(mergedAreas.activeGroupId, 'left')
  assert.deepEqual(mergedAreas.items.map((item) => [item.key, item.connectionId, item.group]),
    [['term-1', 'id-1', 'left'], ['term-2', 'id-2', 'right'], ['term-3', 'id-3', 'left']])
  assert.equal(mergedAreas.active, 'term-2')

  console.log('ok   panel state stored in the profile and shared per workspace')
} finally {
  await rm(home, remove)
}
