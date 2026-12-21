/**
 * Durable catalog of MCP test connections and per-chat attachments.
 *
 * The catalog holds no secret values: static credentials live in the DSH
 * credentials store under a reference derived from the server id. A chat
 * attachment names only a catalog server id.
 */

import { randomBytes } from 'node:crypto'
import { mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'

export const MCP_AUTH_TYPES = ['none', 'bearer', 'apikey', 'basic', 'oauth']
export const MCP_SERVER_NAME_RE = /^[A-Za-z0-9_-]{1,32}$/u
export const MCP_SERVER_ID_RE = /^[a-z0-9][a-z0-9_-]{3,40}$/u
export const MCP_SESSION_ID_RE = /^[A-Za-z0-9_.-]{1,128}$/u
export const MCP_HEADER_NAME_RE = /^[A-Za-z0-9!#$%&'*+.^_`|~-]+$/u
export const MCP_MAX_SERVERS = 64
export const MCP_MAX_ATTACHMENTS = 64

const FORBIDDEN_HEADERS = new Set([
  'accept', 'accept-encoding', 'authorization', 'connection', 'content-length',
  'content-type', 'cookie', 'host', 'keep-alive', 'origin', 'proxy-authenticate',
  'proxy-authorization', 'referer', 'te', 'trailer', 'transfer-encoding', 'upgrade',
])

/** Address of the profile-owned MCP catalog; the env override is for tests. */
export function mcpStorePath() {
  const override = process.env.BPND_IDE_MCP_FILE
  if (typeof override === 'string' && override !== '') return override
  const profileDir = process.env.DSH_PROFILE_DIR
  if (typeof profileDir === 'string' && profileDir !== '') {
    return join(profileDir, 'bpnd-ide', 'mcp.json')
  }
  const profile = process.env.DSH_PROFILE ?? 'desktop'
  return join(homedir(), '.dsh', 'profiles', profile, 'bpnd-ide', 'mcp.json')
}

/** Credential reference of a static MCP header. POSIX shell identifier. */
export function staticCredentialRef(serverId) {
  return `BPND_MCP_${serverId.replace(/[^A-Za-z0-9]/gu, '_')}_SECRET`.toUpperCase()
}

/** Stable credential record address for an OAuth grant. */
export function oauthCredentialKey(serverId) {
  return `mcp-client/bpnd-${serverId}`
}

function isObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

/** Validate a catalog server before it is stored or mounted. */
export function validateMcpServer(input, existing) {
  if (!isObject(input)) return { ok: false, error: 'invalid-server' }
  const name = typeof input.name === 'string' ? input.name.trim() : ''
  if (!MCP_SERVER_NAME_RE.test(name)) return { ok: false, error: 'invalid-name' }
  const urlText = typeof input.url === 'string' ? input.url.trim() : ''
  let url
  try { url = new URL(urlText) } catch { return { ok: false, error: 'invalid-url' } }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return { ok: false, error: 'invalid-url' }
  if (url.username !== '' || url.password !== '' || url.hash !== '') return { ok: false, error: 'invalid-url' }
  const authType = typeof input.authType === 'string' ? input.authType : 'none'
  if (!MCP_AUTH_TYPES.includes(authType)) return { ok: false, error: 'invalid-auth' }
  const auth = { type: authType }
  if (authType === 'apikey') {
    const header = typeof input.headerName === 'string' && input.headerName.trim() !== ''
      ? input.headerName.trim()
      : 'X-API-Key'
    if (!MCP_HEADER_NAME_RE.test(header) || FORBIDDEN_HEADERS.has(header.toLowerCase())) {
      return { ok: false, error: 'invalid-header' }
    }
    auth.header = header
  }
  if (authType === 'oauth' && typeof input.scope === 'string' && input.scope.trim() !== '') {
    const scope = input.scope.trim()
    if (scope.length > 512 || /[\r\n]/u.test(scope)) return { ok: false, error: 'invalid-scope' }
    auth.scope = scope
  }
  return {
    ok: true,
    server: {
      id: existing?.id ?? input.id,
      name,
      url: url.href,
      auth,
      revision: Number.isSafeInteger(input.revision) ? input.revision : (existing?.revision ?? 0),
      createdAt: existing?.createdAt ?? new Date().toISOString(),
      updatedAt: existing?.updatedAt ?? new Date().toISOString(),
    },
  }
}

function copyServer(server) {
  return {
    id: server.id,
    name: server.name,
    url: server.url,
    auth: { ...server.auth },
    revision: server.revision,
    createdAt: server.createdAt,
    updatedAt: server.updatedAt,
  }
}

function normalizeServer(value) {
  if (!isObject(value) || typeof value.id !== 'string' || !MCP_SERVER_ID_RE.test(value.id)) return undefined
  const checked = validateMcpServer({
    ...value,
    authType: value.auth?.type,
    headerName: value.auth?.header,
    scope: value.auth?.scope,
  }, value)
  if (!checked.ok) return undefined
  return copyServer(checked.server)
}

/** Normalize one persisted document; malformed entries are dropped. */
export function normalizeMcpDocument(raw) {
  const doc = { version: 1, servers: [], attachments: {}, priorities: {} }
  if (!isObject(raw)) return doc
  const seenNames = new Set()
  const seenIds = new Set()
  const legacyPreferred = new Set()
  for (const value of Array.isArray(raw.servers) ? raw.servers : []) {
    if (doc.servers.length >= MCP_MAX_SERVERS) break
    const server = normalizeServer(value)
    if (server === undefined || seenIds.has(server.id) || seenNames.has(server.name.toLowerCase())) continue
    seenIds.add(server.id)
    seenNames.add(server.name.toLowerCase())
    doc.servers.push(server)
    if (isObject(value) && value.prefer === true) legacyPreferred.add(server.id)
  }
  if (isObject(raw.attachments)) {
    for (const [sessionId, ids] of Object.entries(raw.attachments)) {
      if (!MCP_SESSION_ID_RE.test(sessionId) || !Array.isArray(ids)) continue
      const unique = []
      for (const id of ids) {
        if (typeof id !== 'string' || !seenIds.has(id) || unique.includes(id)) continue
        unique.push(id)
        if (unique.length >= MCP_MAX_ATTACHMENTS) break
      }
      if (unique.length > 0) doc.attachments[sessionId] = unique
    }
  }
  const rawPriorities = isObject(raw.priorities) ? raw.priorities : {}
  for (const [sessionId, ids] of Object.entries(doc.attachments)) {
    const attached = new Set(ids)
    const priority = []
    for (const id of [...(Array.isArray(rawPriorities[sessionId]) ? rawPriorities[sessionId] : []), ...legacyPreferred]) {
      if (typeof id !== 'string' || !attached.has(id) || priority.includes(id)) continue
      priority.push(id)
    }
    if (priority.length > 0) doc.priorities[sessionId] = priority
  }
  return doc
}

function enoent(error) {
  return error !== null && typeof error === 'object' && error.code === 'ENOENT'
}

/** File-backed document with serialized mutations and atomic replacement. */
export class McpStore {
  constructor(file = mcpStorePath()) {
    this.file = file
    this.document = undefined
    this.queue = Promise.resolve()
    this.loadError = undefined
  }

  async load() {
    if (this.document !== undefined) return this.document
    try {
      const text = await readFile(this.file, 'utf8')
      this.document = normalizeMcpDocument(JSON.parse(text))
    } catch (error) {
      if (!enoent(error)) {
        this.loadError = error
        console.warn('[bpnd-ide] cannot read MCP catalog:', error)
      }
      this.document = normalizeMcpDocument(undefined)
    }
    return this.document
  }

  async read() {
    return structuredClone(await this.load())
  }

  /**
   * Apply one synchronous or asynchronous mutation under the store queue.
   * @param mutate - receives a private draft; its return value is passed through.
   */
  update(mutate) {
    const run = this.queue.then(async () => {
      const draft = structuredClone(await this.load())
      const result = await mutate(draft)
      const normalized = normalizeMcpDocument(draft)
      await this.persist(normalized)
      this.document = normalized
      this.loadError = undefined
      return result
    })
    this.queue = run.then(() => undefined, () => undefined)
    return run
  }

  async persist(document) {
    const temporary = `${this.file}.${randomBytes(4).toString('hex')}.tmp`
    try {
      await mkdir(dirname(this.file), { recursive: true })
      await writeFile(temporary, `${JSON.stringify(document, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 })
      await rename(temporary, this.file)
    } catch (error) {
      try { await unlink(temporary) } catch { /* the temporary file may not exist */ }
      throw error
    }
  }
}
