import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { createMcpController } from '../src/mcp-controller.js'
import { staticCredentialRef } from '../src/mcp-store.js'

const tempRoot = join(process.cwd(), '.dev', 'tmp')
await mkdir(tempRoot, { recursive: true })
const dir = await mkdtemp(join(tempRoot, 'mcp-controller-'))
const previousStore = process.env.BPND_IDE_MCP_FILE
process.env.BPND_IDE_MCP_FILE = join(dir, 'mcp.json')

const instances = []
const hosts = []
const owners = []
const sections = []
let disposedOwners = 0

class FakeHost {
  constructor(ctx) {
    this.ctx = ctx
    hosts.push(ctx)
  }

  validate(config, path) {
    if (typeof config?.serverName !== 'string') throw new Error(`${path.join('.')}: missing serverName`)
    return { ...config, validated: true }
  }

  mount(config) {
    const record = { config, disposed: false }
    instances.push(record)
    const status = { state: 'connected', toolCount: 2, connectedAt: 1 }
    const handle = {
      current: () => status,
      onChange: () => () => undefined,
      closure: () => ({ closeConfirmed: true }),
      registers: () => false,
    }
    return {
      ready: Promise.resolve(handle),
      dispose: async () => { record.disposed = true },
    }
  }

  authorization(config) {
    const owner = {
      current: () => ({ phase: 'waiting-browser', authorizationUrl: 'https://auth.example.test/start' }),
      start: async () => ({ phase: 'waiting-browser', authorizationUrl: 'https://auth.example.test/start' }),
      dispose: async () => { disposedOwners += 1 },
    }
    owners.push({ config, owner })
    return owner
  }
}

const credentials = new Map()
const records = new Set()
const agents = new Map()
const ctx = {
  agents: {
    get: (id) => agents.get(id),
    list: () => [...agents.values()],
  },
  credentials: {
    set: async (ref, value) => { credentials.set(ref, value) },
    unset: async (ref) => { credentials.delete(ref) },
    describe: async (ref) => ({ configured: credentials.has(ref) }),
    deleteRecord: async (key) => { records.delete(key) },
  },
}

function addAgent(id) {
  const agent = {
    id,
    ctx: {
      owner: id,
      isolate: (name) => ({ owner: id, isolated: name }),
      plugin(plugin) {
        let sectionDispose = () => {}
        let disposed = false
        const scope = {
          systemPrompt: {
            section(definition) {
              const section = { agentId: id, definition, active: true }
              sections.push(section)
              sectionDispose = () => { section.active = false }
              return sectionDispose
            },
          },
        }
        return {
          await: async () => {
            if (!disposed) await plugin.apply(scope)
          },
          dispose: async () => {
            if (disposed) return
            disposed = true
            sectionDispose()
          },
        }
      },
    },
  }
  agents.set(id, agent)
  return agent
}

const module = { McpClientHost: FakeHost }
const controller = createMcpController(ctx, { loadClient: async () => module })

try {
  const agentA = addAgent('session-a')
  const agentB = addAgent('session-b')
  await controller.ensureAgent(agentA)
  await controller.ensureAgent(agentB)
  assert.equal(instances.length, 0)
  assert.equal(hosts.length, 0)

  const bearer = await controller.action('session-a', {
    op: 'save',
    server: { name: 'lab_bearer', url: 'http://127.0.0.1:8765/bearer/mcp', authType: 'bearer' },
    secret: 'test-bearer-secret',
  })
  assert.deepEqual(bearer, { ok: true, id: bearer.id })
  assert.equal(credentials.get(staticCredentialRef(bearer.id)), 'test-bearer-secret')
  assert.equal(JSON.stringify(bearer).includes('test-bearer-secret'), false)
  assert.equal(instances.length, 0)

  let listed = await controller.action('session-a', { op: 'list' })
  assert.equal(listed.ok, true)
  assert.equal(listed.servers.length, 1)
  assert.equal(listed.servers[0].hasSecret, true)
  assert.equal(JSON.stringify(listed).includes('test-bearer-secret'), false)
  assert.deepEqual(listed.attachments, [])
  const catalogOnly = await controller.action('', { op: 'list' })
  assert.equal(catalogOnly.ok, true)
  assert.equal(catalogOnly.servers.length, 1)
  assert.deepEqual(catalogOnly.attachments, [])
  assert.deepEqual(await controller.action('', { op: 'attach', serverId: bearer.id }), { ok: false, error: 'invalid-session' })

  const duplicateName = await controller.action('session-a', {
    op: 'save',
    server: { name: 'lab_bearer', url: 'http://127.0.0.1:8765/mcp', authType: 'none' },
  })
  assert.deepEqual(duplicateName, { ok: false, error: 'name-taken' })
  assert.deepEqual(
    await controller.action('session-a', { op: 'save', server: { name: 'bad name', url: 'http://127.0.0.1/mcp', authType: 'none' } }),
    { ok: false, error: 'invalid-name' },
  )
  assert.deepEqual(
    await controller.action('session-a', { op: 'save', server: { name: 'no_secret', url: 'http://127.0.0.1/mcp', authType: 'basic' } }),
    { ok: false, error: 'secret-required' },
  )

  assert.deepEqual(await controller.action('session-a', { op: 'attach', serverId: bearer.id }), { ok: true })
  assert.equal(instances.length, 1)
  assert.equal(instances[0].config.serverName, 'lab_bearer')
  assert.equal(instances[0].config.headers.Authorization, `Bearer \${credential:${staticCredentialRef(bearer.id)}}`)
  assert.equal(instances[0].config.expandTemplates, true)
  listed = await controller.action('session-a', { op: 'list' })
  assert.deepEqual(listed.attachments, [bearer.id])
  assert.equal(listed.servers[0].status.state, 'connected')
  assert.equal((await controller.action('session-b', { op: 'list' })).attachments.length, 0)

  await controller.ensureAgent(agentB)
  assert.equal(instances.length, 1)
  assert.deepEqual(await controller.action('session-b', { op: 'attach', serverId: bearer.id }), { ok: true })
  assert.equal(instances.length, 2)
  assert.equal(hosts.length, 2)
  await controller.ensureAgent(agentB)
  assert.equal(instances.length, 2)

  assert.deepEqual(await controller.action('session-a', { op: 'detach', serverId: bearer.id }), { ok: true })
  assert.equal(instances[0].disposed, true)
  assert.equal(instances[1].disposed, false)
  assert.deepEqual((await controller.action('session-a', { op: 'list' })).attachments, [])
  assert.deepEqual((await controller.action('session-b', { op: 'list' })).attachments, [bearer.id])

  const basic = await controller.action('session-a', {
    op: 'save',
    server: { name: 'lab_basic', url: 'http://127.0.0.1:8765/basic/mcp', authType: 'basic' },
    username: 'mcp-test',
    password: 'basic-password',
  })
  assert.equal(basic.ok, true)
  assert.equal(Buffer.from(credentials.get(staticCredentialRef(basic.id)), 'base64').toString('utf8'), 'mcp-test:basic-password')

  const oauth = await controller.action('session-a', {
    op: 'save',
    server: { name: 'lab_oauth', url: 'http://127.0.0.1:8765/protected/mcp', authType: 'oauth', scope: 'mcp' },
  })
  assert.equal(oauth.ok, true)
  assert.deepEqual(await controller.action('session-a', { op: 'authorize', serverId: oauth.id }), { ok: false, error: 'not-attached' })
  await controller.action('session-a', { op: 'attach', serverId: oauth.id })
  assert.equal(owners.length, 1)
  assert.equal(owners[0].config.oauth.credentialKey, `mcp-client/bpnd-${oauth.id}`)
  assert.equal(owners[0].config.oauth.scope, 'mcp')
  const authorization = await controller.action('session-a', { op: 'authorize', serverId: oauth.id })
  assert.equal(authorization.ok, true)
  assert.equal(authorization.authorization.phase, 'waiting-browser')
  assert.equal(authorization.authorization.authorizationUrl, 'https://auth.example.test/start')

  assert.equal(sections.length, 0)
  assert.deepEqual(
    await controller.action('session-a', { op: 'priority', serverId: bearer.id, enabled: true }),
    { ok: false, error: 'not-attached' },
  )
  assert.deepEqual(
    await controller.action('session-b', { op: 'priority', serverId: bearer.id, enabled: true }),
    { ok: true },
  )
  assert.equal(sections.filter((section) => section.agentId === 'session-b' && section.active).length, 1)
  const guidance = sections.find((section) => section.agentId === 'session-b' && section.active)
  assert.match(guidance.definition.text(), /lab_bearer/)
  assert.equal(guidance.definition.text().includes('lab_oauth'), false)
  assert.deepEqual((await controller.action('session-b', { op: 'list' })).priorities, [bearer.id])
  assert.deepEqual((await controller.action('session-a', { op: 'list' })).priorities, [])
  await controller.action('session-b', { op: 'priority', serverId: bearer.id, enabled: false })
  assert.equal(guidance.definition.text(), '')
  assert.deepEqual((await controller.action('session-b', { op: 'list' })).priorities, [])
  await controller.action('session-b', { op: 'priority', serverId: bearer.id, enabled: true })
  assert.match(guidance.definition.text(), /lab_bearer/)
  await controller.action('session-b', { op: 'detach', serverId: bearer.id })
  assert.equal(guidance.definition.text(), '')
  assert.deepEqual((await controller.action('session-b', { op: 'list' })).priorities, [])

  assert.deepEqual(await controller.action('session-b', { op: 'delete', serverId: bearer.id }), { ok: true })
  assert.equal(instances[1].disposed, true)
  assert.equal(credentials.has(staticCredentialRef(bearer.id)), false)
  assert.deepEqual((await controller.action('session-b', { op: 'list' })).attachments, [])

  await controller.dispose()
  assert.equal(disposedOwners, 1)
  assert.equal(instances.filter((record) => !record.disposed).length, 0)
  assert.equal(sections.filter((section) => section.active).length, 0)
  console.log('ok   MCP controller: catalog, per-chat mounts, isolation, credentials and OAuth')
} finally {
  process.env.BPND_IDE_MCP_FILE = previousStore
  await rm(dir, { recursive: true, force: true })
}
