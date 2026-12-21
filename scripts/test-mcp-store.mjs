import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { clientConfigFor } from '../src/mcp-controller.js'
import {
  McpStore,
  normalizeMcpDocument,
  oauthCredentialKey,
  staticCredentialRef,
  validateMcpServer,
} from '../src/mcp-store.js'

const tempRoot = join(process.cwd(), '.dev', 'tmp')
await mkdir(tempRoot, { recursive: true })
const dir = await mkdtemp(join(tempRoot, 'mcp-store-'))
const file = join(dir, 'mcp.json')

try {
  const store = new McpStore(file)
  assert.deepEqual(await store.read(), { version: 1, servers: [], attachments: {}, priorities: {} })

  const valid = validateMcpServer({
    name: 'mint_oauth',
    url: 'http://127.0.0.1:8765/protected/mcp',
    authType: 'oauth',
    scope: 'mcp',
  })
  assert.equal(valid.ok, true)
  assert.equal(valid.server.auth.scope, 'mcp')
  assert.equal(validateMcpServer({ name: 'bad name', url: 'https://example.test/mcp', authType: 'none' }).ok, false)
  assert.equal(validateMcpServer({ name: 'valid', url: 'https://user:pass@example.test/mcp', authType: 'none' }).ok, false)
  assert.equal(validateMcpServer({ name: 'valid', url: 'https://example.test/mcp', authType: 'apikey', headerName: 'Host' }).ok, false)

  const id = 'mcp-test1'
  await store.update((doc) => {
    doc.servers.push({ ...valid.server, id, revision: 1 })
    doc.attachments['session-1'] = [id, 'missing-server']
    doc.priorities['session-1'] = [id, 'missing-server']
  })

  const first = await readFile(file, 'utf8')
  assert.equal(first.includes('"token"'), false)
  assert.equal(first.includes('"password"'), false)

  const loaded = await new McpStore(file).read()
  assert.equal(loaded.servers.length, 1)
  assert.equal(loaded.servers[0].id, id)
  assert.deepEqual(loaded.attachments, { 'session-1': [id] })
  assert.deepEqual(loaded.priorities, { 'session-1': [id] })
  assert.equal(staticCredentialRef(id), 'BPND_MCP_MCP_TEST1_SECRET')
  assert.equal(oauthCredentialKey(id), 'mcp-client/bpnd-mcp-test1')

  const oauth = clientConfigFor(loaded.servers[0])
  assert.equal(oauth.transport, 'streamable-http')
  assert.equal(oauth.oauth.credentialKey, 'mcp-client/bpnd-mcp-test1')
  assert.equal(oauth.oauth.scope, 'mcp')
  assert.deepEqual(oauth.headers, {})

  const bearer = clientConfigFor({ id: 'mcp-test2', name: 'bearer', url: 'http://127.0.0.1/mcp', auth: { type: 'bearer' } })
  assert.equal(bearer.headers.Authorization, 'Bearer ${credential:BPND_MCP_MCP_TEST2_SECRET}')
  assert.equal(bearer.expandTemplates, true)
  const apiKey = clientConfigFor({ id: 'mcp-test3', name: 'apikey', url: 'http://127.0.0.1/mcp', auth: { type: 'apikey', header: 'X-API-Key' } })
  assert.equal(apiKey.headers['X-API-Key'], '${credential:BPND_MCP_MCP_TEST3_SECRET}')
  const basic = clientConfigFor({ id: 'mcp-test4', name: 'basic', url: 'http://127.0.0.1/mcp', auth: { type: 'basic' } })
  assert.equal(basic.headers.Authorization, 'Basic ${credential:BPND_MCP_MCP_TEST4_SECRET}')

  const normalized = normalizeMcpDocument({
    version: 1,
    servers: [loaded.servers[0], { ...loaded.servers[0], name: 'duplicate' }],
    attachments: { 'session-1': [id, id, 'missing-server'], '../../bad': [id] },
    priorities: { 'session-1': [id, 'missing-server'], '../../bad': [id] },
  })
  assert.equal(normalized.servers.length, 1)
  assert.deepEqual(normalized.attachments, { 'session-1': [id] })
  assert.deepEqual(normalized.priorities, { 'session-1': [id] })
  const migrated = normalizeMcpDocument({
    servers: [{ ...loaded.servers[0], prefer: true }],
    attachments: { 'session-2': [id] },
  })
  assert.deepEqual(migrated.priorities, { 'session-2': [id] })

  console.log('ok   MCP catalog: validation, persistence, attachments and client config')
} finally {
  await rm(dir, { recursive: true, force: true })
}
