/**
 * Per-chat MCP runtime of the plugin.
 *
 * The catalog lives in the profile. Attachments are keyed by Session id and
 * are materialised as mcp-client instances on the live Agent's own scope, so
 * their tools and server instructions never become global. The official
 * mcp-client implementation supplies transports, tool naming, reconnection
 * and OAuth; this module owns only the catalog, lifecycle and chat selection.
 */

import { randomBytes } from 'node:crypto'
import { existsSync } from 'node:fs'
import { createRequire } from 'node:module'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import {
  McpStore,
  MCP_MAX_ATTACHMENTS,
  MCP_MAX_SERVERS,
  MCP_SESSION_ID_RE,
  oauthCredentialKey,
  staticCredentialRef,
  validateMcpServer,
} from './mcp-store.js'

const HOST_CACHE = Symbol.for('dsh-bpnd-ide.mcp.clientHosts.v1')
let loadedClient

async function loadMcpClient() {
  if (loadedClient !== undefined) return loadedClient
  let firstError
  try {
    return (loadedClient = await import('@deepseek-ai/dsh-mcp-client'))
  } catch (error) {
    firstError = error
  }
  const installDir = process.env.DSH_INSTALL_DIR
  if (typeof installDir === 'string' && installDir !== '') {
    try {
      const require = createRequire(join(installDir, 'package.json'))
      const resolved = require.resolve('@deepseek-ai/dsh-mcp-client')
      return (loadedClient = await import(pathToFileURL(resolved).href))
    } catch (error) {
      firstError = error
    }
  }
  const packagePath = join('dsh', 'node_modules', '@deepseek-ai', 'dsh-mcp-client', 'lib', 'index.js')
  const bundled = [
    typeof process.resourcesPath === 'string' && process.resourcesPath !== ''
      ? join(process.resourcesPath, 'app.asar', packagePath)
      : undefined,
    join(dirname(process.execPath), 'resources', 'app.asar', packagePath),
  ]
  for (const candidate of bundled) {
    if (candidate === undefined || !existsSync(candidate)) continue
    try {
      return (loadedClient = await import(pathToFileURL(candidate).href))
    } catch (error) {
      firstError = error
    }
  }
  throw new Error('MCP client module is unavailable', { cause: firstError })
}

function clientHostFor(module, agent) {
  const cache = globalThis[HOST_CACHE] ??= new WeakMap()
  let host = cache.get(agent)
  if (host === undefined) {
    // The global mcp-manager already provides `mcpClientHost`. Isolate that
    // one service so this host can live on the Agent's own scope without
    // colliding with the manager; every other service (tools, credentials,
    // webServer, authorization) still resolves from the Agent's context.
    host = new module.McpClientHost(agent.ctx.isolate('mcpClientHost'))
    cache.set(agent, host)
  }
  return host
}

function newServerId(doc) {
  for (let attempt = 0; attempt < 8; attempt += 1) {
    const id = `mcp-${randomBytes(5).toString('hex')}`
    if (!doc.servers.some((server) => server.id === id)) return id
  }
  throw new Error('cannot allocate MCP server id')
}

function headerTemplate(prefix, ref) {
  return `${prefix} \${credential:${ref}}`
}

/** Build the official mcp-client config for one catalog entry. */
export function clientConfigFor(server) {
  const config = {
    serverName: server.name,
    transport: 'streamable-http',
    url: server.url,
    headers: {},
    toolCallTimeoutMs: 60_000,
    startupTimeoutMs: 30_000,
    closeTimeoutMs: 5_000,
    expandTemplates: true,
    failOnStartupError: false,
    toolLoading: 'eager',
    catalogDescriptionMaxLength: 160,
  }
  const type = server.auth?.type
  if (type === 'bearer') {
    config.headers.Authorization = headerTemplate('Bearer', staticCredentialRef(server.id))
  } else if (type === 'apikey') {
    config.headers[server.auth.header] = `\${credential:${staticCredentialRef(server.id)}}`
  } else if (type === 'basic') {
    config.headers.Authorization = headerTemplate('Basic', staticCredentialRef(server.id))
  } else if (type === 'oauth') {
    config.oauth = {
      credentialKey: oauthCredentialKey(server.id),
      ...(typeof server.auth.scope === 'string' && server.auth.scope !== '' ? { scope: server.auth.scope } : null),
    }
  }
  return config
}

function cloneView(status) {
  return status === undefined ? undefined : structuredClone(status)
}

function mcpPreferencePrompt(names) {
  if (names.length === 0) return ''
  const list = names.map((name) => JSON.stringify(name)).join(', ')
  return `MCP priority is enabled for the attached server${names.length === 1 ? '' : 's'} ${list}. When the user's request matches a tool advertised by ${names.length === 1 ? 'that server' : 'those servers'}, prefer that MCP tool over an otherwise similar built-in tool or web search. Use only tools that are actually available to you. If no attached MCP tool matches, use other tools normally.`
}

/**
 * @param ctx - a child context carrying agents, tools and credentials.
 * @param options - test seam for the mcp-client module loader.
 */
export function createMcpController(ctx, options = {}) {
  const store = new McpStore()
  const loadClient = options.loadClient ?? loadMcpClient
  const runtimes = new Map()
  let disposed = false

  function runtimeFor(agent) {
    let runtime = runtimes.get(agent.id)
    if (runtime === undefined || runtime.agent !== agent) {
      runtime = {
        agent,
        installed: new Map(),
        queue: Promise.resolve(),
        disposed: false,
        preferredNames: [],
        guidanceFiber: undefined,
      }
      runtimes.set(agent.id, runtime)
    }
    return runtime
  }

  function enqueue(runtime, task) {
    const run = runtime.queue.then(task, task)
    runtime.queue = run.then(() => undefined, () => undefined)
    return run
  }

  async function disposeEntry(entry) {
    if (entry.disposed) return entry.disposing
    entry.disposed = true
    entry.disposing = (async () => {
      try { entry.unsubscribe?.() } catch { /* status observer may already be gone */ }
      try { await entry.authOwner?.dispose?.() } catch (error) {
        console.warn(`[bpnd-ide] MCP OAuth owner cleanup failed for ${entry.serverId}:`, error)
      }
      try { await entry.instance?.dispose?.() } catch (error) {
        console.warn(`[bpnd-ide] MCP client cleanup failed for ${entry.serverId}:`, error)
      }
    })()
    return entry.disposing
  }

  async function ensurePreferenceGuidance(runtime) {
    if (runtime.guidanceFiber !== undefined) return
    try {
      const fiber = runtime.agent.ctx.plugin({
        name: 'bpnd-ide:mcp-preference',
        inject: ['systemPrompt'],
        apply(scope) {
          scope.systemPrompt.section({
            name: 'bpnd-ide:mcp-preference',
            order: 910,
            interpolate: false,
            text: () => mcpPreferencePrompt(runtime.preferredNames),
          })
        },
      })
      runtime.guidanceFiber = fiber
      await fiber.await?.()
    } catch (error) {
      runtime.guidanceFiber = undefined
      console.warn('[bpnd-ide] cannot install MCP preference guidance:', error)
    }
  }

  async function mountServer(runtime, server) {
    const entry = {
      serverId: server.id,
      revision: server.revision,
      fingerprint: JSON.stringify(server),
      instance: undefined,
      handle: undefined,
      unsubscribe: undefined,
      authOwner: undefined,
      status: { state: 'connecting', attempt: 0 },
      activationError: undefined,
      disposed: false,
      disposing: undefined,
    }
    runtime.installed.set(server.id, entry)
    try {
      const module = await loadClient()
      const host = clientHostFor(module, runtime.agent)
      const resolved = host.validate(clientConfigFor(server), [server.name])
      if (server.auth?.type === 'oauth') {
        entry.authOwner = host.authorization(resolved, () => undefined)
      }
      const instance = host.mount(resolved)
      entry.instance = instance
      const handle = await instance.ready
      if (entry.disposed) {
        await instance.dispose().catch(() => undefined)
        return
      }
      entry.handle = handle
      entry.status = handle.current()
      entry.unsubscribe = handle.onChange((status) => { entry.status = status })
    } catch (error) {
      entry.activationError = String(error?.message ?? error).slice(0, 500)
      entry.status = { state: 'failed', reason: 'load', lastError: entry.activationError }
      console.warn(`[bpnd-ide] cannot attach MCP server ${server.name}:`, error)
    }
  }

  async function syncAgent(agent) {
    if (disposed) return
    const runtime = runtimeFor(agent)
    await enqueue(runtime, async () => {
      if (disposed || runtime.disposed) return
      let doc
      try {
        doc = await store.read()
      } catch (error) {
        console.warn('[bpnd-ide] cannot read MCP catalog:', error)
        return
      }
      const byId = new Map(doc.servers.map((server) => [server.id, server]))
      const attached = (doc.attachments[agent.id] ?? []).filter((id) => byId.has(id))
      for (const [serverId, entry] of [...runtime.installed]) {
        const server = byId.get(serverId)
        if (server === undefined || !attached.includes(serverId)
          || entry.revision !== server.revision || entry.fingerprint !== JSON.stringify(server)) {
          runtime.installed.delete(serverId)
          await disposeEntry(entry)
        }
      }
      for (const serverId of attached) {
        if (runtime.installed.has(serverId)) continue
        const server = byId.get(serverId)
        if (server === undefined) continue
        await mountServer(runtime, server)
      }
      const priority = new Set(doc.priorities?.[agent.id] ?? [])
      runtime.preferredNames = attached
        .map((id) => byId.get(id))
        .filter((server) => server !== undefined && priority.has(server.id))
        .map((server) => server.name)
        .sort()
      if (runtime.preferredNames.length > 0) await ensurePreferenceGuidance(runtime)
    })
  }

  function ensureAgent(agent) {
    if (disposed || agent === undefined || typeof agent?.id !== 'string' || !MCP_SESSION_ID_RE.test(agent.id)) return Promise.resolve()
    const runtime = runtimeFor(agent)
    return syncAgent(runtime.agent)
  }

  async function syncAll() {
    await Promise.all([...runtimes.values()].map((runtime) => syncAgent(runtime.agent)))
  }

  function forgetAgent(agent) {
    const runtime = runtimes.get(agent?.id)
    if (runtime === undefined || runtime.agent !== agent) return
    runtime.disposed = true
    runtimes.delete(agent.id)
    for (const entry of runtime.installed.values()) void disposeEntry(entry)
    runtime.installed.clear()
    try {
      void Promise.resolve(runtime.guidanceFiber?.dispose?.()).catch(() => undefined)
    } catch { /* agent teardown may already have disposed the guidance */ }
  }

  async function dispose() {
    if (disposed) return
    disposed = true
    const all = []
    for (const runtime of runtimes.values()) {
      runtime.disposed = true
      for (const entry of runtime.installed.values()) all.push(disposeEntry(entry))
      runtime.installed.clear()
      if (runtime.guidanceFiber !== undefined) {
        all.push(Promise.resolve(runtime.guidanceFiber.dispose?.()).catch(() => undefined))
      }
    }
    runtimes.clear()
    await Promise.all(all)
  }

  async function credentialState(server) {
    const type = server.auth?.type
    try {
      if (type === 'none' || type === 'oauth') return undefined
      const info = await ctx.credentials.describe(staticCredentialRef(server.id))
      return info?.configured === true
    } catch {
      return false
    }
  }

  async function listView(sessionId) {
    const doc = await store.read()
    const live = sessionId === '' ? undefined : ctx.agents.get(sessionId)
    if (live !== undefined) ensureAgent(live)
    const runtime = runtimes.get(sessionId)
    const attachments = (doc.attachments[sessionId] ?? []).filter((id) => doc.servers.some((server) => server.id === id))
    const priority = new Set(doc.priorities?.[sessionId] ?? [])
    const servers = []
    for (const server of doc.servers) {
      const entry = runtime?.installed.get(server.id)
      const authView = entry?.authOwner?.current?.()
      servers.push({
        id: server.id,
        name: server.name,
        url: server.url,
        auth: { ...server.auth },
        revision: server.revision,
        hasSecret: await credentialState(server),
        ...(entry === undefined ? {} : { status: cloneView(entry.status) }),
        ...(entry?.activationError === undefined ? {} : { activationError: entry.activationError }),
        ...(authView === undefined ? {} : { authorization: authView }),
      })
    }
    return {
      ok: true,
      servers,
      attachments,
      priorities: attachments.filter((id) => priority.has(id)),
      sessionId,
      live: live !== undefined,
      ...(store.loadError === undefined ? {} : { storeError: true }),
    }
  }

  function secretFromRequest(request) {
    if (typeof request?.secret === 'string' && request.secret !== '') return { ok: true, value: request.secret }
    if (typeof request?.username === 'string' && typeof request?.password === 'string'
      && request.username !== '' && request.password !== '') {
      return { ok: true, value: Buffer.from(`${request.username}:${request.password}`, 'utf8').toString('base64') }
    }
    return { ok: false }
  }

  async function saveServer(sessionId, request) {
    const incoming = request?.server
    if (incoming === null || typeof incoming !== 'object' || Array.isArray(incoming)) return { ok: false, error: 'invalid-server' }
    const outcome = await store.update(async (doc) => {
      const existing = typeof incoming.id === 'string' && incoming.id !== ''
        ? doc.servers.find((server) => server.id === incoming.id)
        : undefined
      if (typeof incoming.id === 'string' && incoming.id !== '' && existing === undefined) {
        return { ok: false, error: 'not-found' }
      }
      if (existing === undefined && doc.servers.length >= MCP_MAX_SERVERS) return { ok: false, error: 'too-many' }
      const id = existing?.id ?? newServerId(doc)
      const checked = validateMcpServer({
        ...incoming,
        id,
        revision: (existing?.revision ?? 0) + 1,
      }, existing)
      if (!checked.ok) return checked
      const duplicate = doc.servers.find((server) => server.id !== id
        && server.name.toLowerCase() === checked.server.name.toLowerCase())
      if (duplicate !== undefined) return { ok: false, error: 'name-taken' }

      const type = checked.server.auth.type
      const ref = staticCredentialRef(id)
      let staticSecret
      if (type === 'bearer' || type === 'apikey' || type === 'basic') {
        const read = secretFromRequest(request)
        if (read.ok) staticSecret = read.value
        else if (existing === undefined || existing.auth?.type !== type) return { ok: false, error: 'secret-required' }
        if (staticSecret !== undefined) await ctx.credentials.set(ref, staticSecret)
      } else if (existing !== undefined) {
        await ctx.credentials.unset(ref).catch(() => undefined)
      }

      const previousType = existing?.auth?.type
      const next = {
        ...checked.server,
        revision: (existing?.revision ?? 0) + 1,
        createdAt: existing?.createdAt ?? new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      }
      if (existing === undefined) doc.servers.push(next)
      else doc.servers[doc.servers.indexOf(existing)] = next
      // A renamed or re-pointed server must not keep a grant from an older
      // authorization-server binding. The official client re-checks binding too.
      if (existing !== undefined && type === 'oauth' && previousType === 'oauth'
        && (existing.url !== next.url || existing.auth.scope !== next.auth.scope)) {
        // Existing grants remain in the credentials store; the new binding is
        // validated by mcp-client and will request a fresh authorization.
      }
      return { ok: true, id: next.id }
    })
    if (outcome.ok === true) await syncAll()
    return outcome
  }

  async function deleteServer(sessionId, request) {
    const id = typeof request?.serverId === 'string' ? request.serverId : ''
    const outcome = await store.update(async (doc) => {
      const index = doc.servers.findIndex((server) => server.id === id)
      if (index < 0) return { ok: false, error: 'not-found' }
      const [removed] = doc.servers.splice(index, 1)
      for (const ids of Object.values(doc.attachments)) {
        const at = ids.indexOf(id)
        if (at >= 0) ids.splice(at, 1)
      }
      for (const [key, ids] of Object.entries(doc.attachments)) if (ids.length === 0) delete doc.attachments[key]
      for (const ids of Object.values(doc.priorities ?? {})) {
        const at = ids.indexOf(id)
        if (at >= 0) ids.splice(at, 1)
      }
      for (const [key, ids] of Object.entries(doc.priorities ?? {})) if (ids.length === 0) delete doc.priorities[key]
      return { ok: true, removed }
    })
    if (outcome.ok === true) {
      await ctx.credentials.unset(staticCredentialRef(id)).catch(() => undefined)
      try { await ctx.credentials.deleteRecord(oauthCredentialKey(id)) } catch { /* no grant or no provider */ }
      await syncAll()
    }
    return outcome.ok === true ? { ok: true } : outcome
  }

  async function setAttachment(sessionId, request, attach) {
    const id = typeof request?.serverId === 'string' ? request.serverId : ''
    const outcome = await store.update(async (doc) => {
      const server = doc.servers.find((item) => item.id === id)
      if (server === undefined) return { ok: false, error: 'not-found' }
      const current = doc.attachments[sessionId] ?? []
      if (attach && !current.includes(id)) {
        if (current.length >= MCP_MAX_ATTACHMENTS) return { ok: false, error: 'too-many' }
        doc.attachments[sessionId] = [...current, id]
      } else if (!attach) {
        const next = current.filter((item) => item !== id)
        if (next.length === 0) delete doc.attachments[sessionId]
        else doc.attachments[sessionId] = next
        const prioritized = (doc.priorities?.[sessionId] ?? []).filter((item) => item !== id)
        if (prioritized.length === 0) delete doc.priorities?.[sessionId]
        else doc.priorities[sessionId] = prioritized
      }
      return { ok: true }
    })
    if (outcome.ok === true) {
      const agent = ctx.agents.get(sessionId)
      if (agent !== undefined) await syncAgent(agent)
    }
    return outcome
  }

  async function setPriority(sessionId, request) {
    const id = typeof request?.serverId === 'string' ? request.serverId : ''
    const enabled = request?.enabled === true
    const outcome = await store.update(async (doc) => {
      const current = doc.attachments[sessionId] ?? []
      if (!current.includes(id)) return { ok: false, error: 'not-attached' }
      const prioritized = doc.priorities?.[sessionId] ?? []
      if (enabled) {
        if (!prioritized.includes(id)) doc.priorities[sessionId] = [...prioritized, id]
      } else {
        const next = prioritized.filter((item) => item !== id)
        if (next.length === 0) delete doc.priorities?.[sessionId]
        else doc.priorities[sessionId] = next
      }
      return { ok: true }
    })
    if (outcome.ok === true) {
      const agent = ctx.agents.get(sessionId)
      if (agent !== undefined) await syncAgent(agent)
    }
    return outcome
  }

  async function authorize(sessionId, request) {
    const id = typeof request?.serverId === 'string' ? request.serverId : ''
    const agent = ctx.agents.get(sessionId)
    if (agent === undefined) return { ok: false, error: 'no-active-chat' }
    const doc = await store.read()
    if (!(doc.attachments[sessionId] ?? []).includes(id)) return { ok: false, error: 'not-attached' }
    ensureAgent(agent)
    let runtime = runtimes.get(sessionId)
    await syncAgent(agent)
    runtime = runtimes.get(sessionId)
    const entry = runtime?.installed.get(id)
    if (entry?.authOwner === undefined) return { ok: false, error: 'oauth-unavailable' }
    try {
      const view = await entry.authOwner.start()
      return { ok: true, authorization: view }
    } catch (error) {
      return { ok: false, error: 'oauth-start-failed', detail: String(error?.message ?? error).slice(0, 300) }
    }
  }

  async function action(sessionId, request) {
    if (disposed) return { ok: false, error: 'mcp-unavailable' }
    const op = request?.op
    const catalogOnly = op === 'list' || op === 'save' || op === 'delete' || op === 'retry'
    const validSession = typeof sessionId === 'string' && MCP_SESSION_ID_RE.test(sessionId)
    if (!validSession && !catalogOnly) return { ok: false, error: 'invalid-session' }
    try {
      if (op === 'list') return await listView(sessionId)
      if (op === 'save') return await saveServer(sessionId, request)
      if (op === 'delete') return await deleteServer(sessionId, request)
      if (op === 'attach') return await setAttachment(sessionId, request, true)
      if (op === 'detach') return await setAttachment(sessionId, request, false)
      if (op === 'priority') return await setPriority(sessionId, request)
      if (op === 'authorize') return await authorize(sessionId, request)
      if (op === 'retry') {
        await syncAll()
        return { ok: true }
      }
      return { ok: false, error: 'invalid-request' }
    } catch (error) {
      console.warn('[bpnd-ide] MCP action failed:', error)
      return { ok: false, error: 'request-failed' }
    }
  }

  return { action, ensureAgent, forgetAgent, dispose }
}
