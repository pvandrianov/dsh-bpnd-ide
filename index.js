/**
 * Host half of dsh-bpnd-ide.
 *
 * Three duties: the model contract for reference tokens (the core file-reference
 * grammar treats everything up to whitespace as a path, so `@path#L10:5-L12:3`
 * needs its own explanation), the attached-folder registry with its writable-root
 * grants for the model, and the user-settings schema the panel reads and writes
 * through the Host settings service.
 *
 * File actions and the editor's saves ride the human-command registry: the
 * browser has no generic Host-call channel for a plugin, while a command
 * handler runs Host-side with the receiving Session. The command is also
 * visible as `/bpnd-ide`; its input is a JSON operation and
 * `recordInput: false` keeps it out of the session log. File content never
 * travels through the command result (the command log would record it); the
 * panel reads bytes through `workspaceFiles.readBytes` instead.
 */

import { constants, readFileSync } from 'node:fs'
import { copyFile, lstat, mkdir, readdir, readFile, readlink, realpath, rename, rm, stat, symlink, unlink, writeFile } from 'node:fs/promises'
import { randomBytes } from 'node:crypto'
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { homedir } from 'node:os'
import {
  ALIAS_RE,
  ROOT_ID_RE,
  aliasFromName,
  insidePath,
  MAX_ROOTS,
  parseRoots,
  parseRootsStore,
  rootsPrompt,
  samePath,
  uniqueAlias,
} from './src/roots.js'
import {
  attachedConnectionIds,
  bindConnectionToWorkspace,
  closeAllSshSessions,
  createSshHost,
  getConnection,
  isConnectionAttachedToWorkspace,
  sameWorkspace,
  sshDebugStats,
  unbindConnectionFromWorkspace,
  unbindWorkspaceFromConnections,
  withRemote,
} from './src/ssh-host.js'
import { copyItem, createLocalProvider, createSftpProvider, scanCopy } from './src/copy.js'
import { CONNECTION_ID_RE, readBinding, writeBinding } from './src/ssh-binding.js'
import { createSshTool } from './src/ssh-agent.js'
import { createMcpController } from './src/mcp-controller.js'
import { configureDebug, debugEnabled, debugError, debugLog, debugStatus, ingestClientDebug, setDebugStatsProvider } from './src/debug-log.js'

/** Services this plugin waits for before applying. */
export const inject = ['systemPrompt']

/** Slash command used by the panel as its Host-call channel. */
const CREATE_COMMAND = 'bpnd-ide'

/** Largest file the panel opens in the editor, in bytes. */
const EDIT_LIMIT = 32 * 1024 * 1024

/** Windows-only reserved device names, with or without an extension. */
const RESERVED_NAME = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\..*)?$/iu

/** Characters the running platform forbids in one entry name. */
const FORBIDDEN_NAME = process.platform === 'win32'
  ? /[\\/:*?"<>|\u0000-\u001f]/u
  : /[\\/\u0000]/u

/** Whether the platform reserves device names and rejects trailing dots/spaces. */
const WINDOWS_NAMES = process.platform === 'win32'

/**
 * Validate one workspace-root entry name.
 * @param name - proposed file or folder basename.
 * @returns an error code, or undefined when the name is usable.
 */
function entryNameError(name) {
  if (name.length === 0 || name.length > 255) return 'invalid-name'
  if (name === '.' || name === '..') return 'invalid-name'
  if (FORBIDDEN_NAME.test(name)) return 'invalid-name'
  if (WINDOWS_NAMES && /[. ]$/u.test(name)) return 'invalid-name'
  if (WINDOWS_NAMES && RESERVED_NAME.test(name)) return 'invalid-name'
  return undefined
}

/**
 * Validate the optional destination folder path from the panel.
 * @param dir - workspace-relative folder path, or an empty string for the root.
 * @returns an error code, or undefined when the path is usable.
 */
function relativeDirError(dir) {
  if (dir === '') return undefined
  if (isAbsolute(dir) || dir.includes('\\') || /[\u0000-\u001f]/u.test(dir)) return 'invalid-path'
  for (const part of dir.split('/')) {
    if (part === '' || part === '.' || part === '..') return 'invalid-path'
  }
  return undefined
}

/**
 * Resolve the receiving Session's workspace root to its canonical form.
 * @param ctx - host context carrying the Session store and optional persistence.
 * @param invocation - command invocation with the receiving Agent.
 * @returns the resolved and canonical roots, or undefined without a workspace.
 */
async function workspaceOf(ctx, invocation) {
  const sessionId = invocation?.agent?.id
  if (typeof sessionId !== 'string' || sessionId === '') return undefined
  let root
  try {
    root = ctx.sessions?.get?.(sessionId)?.header.cwd
  } catch { /* fall through to the stored header */ }
  if (typeof root !== 'string' || root === '') {
    // DSH keeps cold restored Sessions out of the live store until their first
    // prompt. Their stored header already names the project, so the panel can
    // show its tree, SSH roots and files without activating an Agent.
    let persistence
    try {
      persistence = ctx.get?.('sessionPersistence')
    } catch { /* optional service */ }
    if (persistence !== undefined && typeof persistence.stat === 'function') {
      try {
        const stored = await persistence.stat(sessionId)
        if (typeof stored?.header?.cwd === 'string' && stored.header.cwd !== '') root = stored.header.cwd
      } catch { /* unknown or unreadable stored Session */ }
    }
  }
  if (typeof root !== 'string' || root === '') return undefined
  const base = resolve(root)
  try {
    const baseReal = await realpath(base)
    return {
      base,
      baseReal,
      key: uiWorkspaceKey(baseReal),
      roots: rootsForWorkspacePath(baseReal),
    }
  } catch {
    return undefined
  }
}

/**
 * Resolve one relative folder inside a canonical workspace root.
 * @param baseReal - canonical workspace root.
 * @param dir - workspace-relative folder path, or an empty string for the root.
 * @returns the canonical folder path, or undefined when it is not a directory.
 */
async function resolveParent(baseReal, dir) {
  const candidate = dir === '' ? baseReal : join(baseReal, dir)
  try {
    const real = await realpath(candidate)
    const info = await stat(real)
    return info.isDirectory() ? real : undefined
  } catch {
    return undefined
  }
}

/**
 * Read or write the SSH binding of the receiving Session's workspace. The file
 * holds only the connection id, the chosen root and a timestamp: profiles and
 * keys stay in the user's `~/.dsh/bpnd-ide/ssh`. Membership is authorized by
 * the host-managed attachment list; this file mirrors the list and keeps each
 * project's chosen root.
 */
let sshBindingLock = Promise.resolve()
function withSshBindingLock(task) {
  const run = sshBindingLock.then(task, task)
  sshBindingLock = run.then(() => undefined, () => undefined)
  return run
}

async function sshBinding(ctx, invocation, request) {
  const workspace = await workspaceOf(ctx, invocation)
  if (workspace === undefined) return { kind: 'error', text: 'no-workspace' }
  const read = () => readBinding(workspace.baseReal)
  const write = (ssh) => writeBinding(workspace.baseReal, ssh)

  const visibleBindings = async () => {
    const value = await read()
    const attached = await attachedConnectionIds(workspace.baseReal)
    const visible = value.ssh.filter((item) => attached.has(item.connectionId))
    const seen = new Set(visible.map((item) => item.connectionId))
    for (const id of attached) {
      if (seen.has(id)) continue
      let attachedAt = ''
      try {
        const connection = await getConnection(id)
        attachedAt = connection?.attachments
          .find((item) => sameWorkspace(item.workspace, workspace.baseReal))?.attachedAt ?? ''
      } catch { /* timestamp is optional metadata */ }
      visible.push({ connectionId: id, root: '', attachedAt })
    }
    return visible
  }

  if (request?.op === 'get') {
    return { kind: 'ok', text: JSON.stringify({ version: 2, ssh: await visibleBindings() }) }
  }

  if (request?.op === 'clear') {
    return await withSshBindingLock(async () => {
      const current = await read()
      const requested = typeof request.connectionId === 'string' ? request.connectionId : ''
      if (requested === '') {
        await unbindWorkspaceFromConnections(workspace.baseReal)
        await write([])
        return { kind: 'ok', text: JSON.stringify({ version: 2, ssh: [] }) }
      }
      await unbindConnectionFromWorkspace(requested, workspace.baseReal)
      const next = current.ssh.filter((item) => item.connectionId !== requested)
      await write(next)
      return { kind: 'ok', text: JSON.stringify({ version: 2, ssh: await visibleBindings() }) }
    })
  }

  if (request?.op === 'set') {
    const connectionId = typeof request.connectionId === 'string' && CONNECTION_ID_RE.test(request.connectionId)
      ? request.connectionId
      : ''
    if (connectionId === '') return { kind: 'error', text: 'invalid-connection' }
    return await withSshBindingLock(async () => {
      const current = await read()
      const existing = current.ssh.find((item) => item.connectionId === connectionId)
      const root = typeof request.root === 'string' ? request.root.slice(0, 1024) : (existing?.root ?? '')
      const entry = {
        connectionId,
        root,
        attachedAt: new Date().toISOString(),
      }
      const bound = await bindConnectionToWorkspace(connectionId, workspace.baseReal)
      if (!bound.ok) return { kind: 'error', text: bound.error }
      try {
        const attached = await attachedConnectionIds(workspace.baseReal)
        let replaced = false
        const next = current.ssh.flatMap((item) => {
          if (item.connectionId === connectionId) {
            replaced = true
            return [entry]
          }
          return attached.has(item.connectionId) ? [item] : []
        })
        if (!replaced) next.push(entry)
        await write(next)
      } catch (error) {
        if (bound.added === true) {
          await unbindConnectionFromWorkspace(connectionId, workspace.baseReal).catch(() => {})
        }
        throw error
      }
      return { kind: 'ok', text: JSON.stringify({ version: 2, ssh: await visibleBindings() }) }
    })
  }

  return { kind: 'error', text: 'invalid-request' }
}

/**
 * Attached folders per project. Version 1 of the profile file was one global
 * list; it waits here until the first project accesses the panel, then moves
 * only into that project. The model-facing list is resolved per Session.
 */
let rootsByWorkspace = new Map()
let pendingLegacyRoots = []

/**
 * Path of the profile-owned roots file. The profile folder is the one place
 * that survives restarts, port changes and a browser without local storage.
 * `BPND_IDE_ROOTS_FILE` overrides it for the probe tests.
 */
function rootsStorePath() {
  const override = process.env.BPND_IDE_ROOTS_FILE
  if (typeof override === 'string' && override !== '') return override
  const profileDir = process.env.DSH_PROFILE_DIR
  if (typeof profileDir === 'string' && profileDir !== '') {
    return join(profileDir, 'bpnd-ide', 'roots.json')
  }
  const profile = process.env.DSH_PROFILE ?? 'desktop'
  return join(homedir(), '.dsh', 'profiles', profile, 'bpnd-ide', 'roots.json')
}

/** Read the persisted per-project roots; undefined means "no file yet". */
function loadStoredRoots() {
  let text
  try {
    text = readFileSync(rootsStorePath(), 'utf8')
  } catch {
    return undefined
  }
  return parseRootsStore(text)
}

/**
 * The attached-folder list of one canonical project. A legacy profile-wide
 * list is claimed once by the first project that reads its panel roots; other
 * projects start empty.
 */
function rootsForWorkspacePath(value) {
  if (typeof value !== 'string' || value === '') return []
  const key = uiWorkspaceKey(value)
  if (pendingLegacyRoots.length > 0) {
    const legacy = pendingLegacyRoots
    pendingLegacyRoots = []
    if (!rootsByWorkspace.has(key)) rootsByWorkspace.set(key, legacy)
    void saveRoots()
  }
  return rootsByWorkspace.get(key) ?? []
}

/** Serialize roots writes so concurrent Sessions cannot replace each other. */
let rootsWriteLock = Promise.resolve()

/** Persist all project lists atomically in the profile. */
function saveRoots() {
  const run = rootsWriteLock.then(async () => {
    const projects = {}
    for (const [key, list] of rootsByWorkspace) {
      if (list.length === 0) continue
      projects[key] = list.map(({ id, alias, path, writable }) => ({ id, alias, path, writable }))
    }
    const text = JSON.stringify({ version: 2, projects }, null, 2)
    const file = rootsStorePath()
    try {
      await mkdir(dirname(file), { recursive: true })
      const temporary = `${file}.${randomBytes(4).toString('hex')}.tmp`
      await writeFile(temporary, text, 'utf8')
      await rename(temporary, file)
      return true
    } catch (error) {
      console.warn('[bpnd-ide] cannot persist attached folders:', error)
      return false
    }
  })
  rootsWriteLock = run.then(() => undefined, () => undefined)
  return run
}

/** Path of the profile-owned panel state (terminal tabs, expanded folders). */
function uiStateStorePath() {
  const override = process.env.BPND_IDE_UI_STATE_FILE
  if (typeof override === 'string' && override !== '') return override
  const profileDir = process.env.DSH_PROFILE_DIR
  if (typeof profileDir === 'string' && profileDir !== '') {
    return join(profileDir, 'bpnd-ide', 'ui-state.json')
  }
  const profile = process.env.DSH_PROFILE ?? 'desktop'
  return join(homedir(), '.dsh', 'profiles', profile, 'bpnd-ide', 'ui-state.json')
}

/** Read the panel state; a missing or broken file reads as empty. */
async function loadUiState() {
  let text
  try {
    text = await readFile(uiStateStorePath(), 'utf8')
  } catch {
    return { sessions: {}, workspaces: {} }
  }
  try {
    const parsed = JSON.parse(text)
    if (parsed !== null && typeof parsed === 'object') {
      return {
        sessions: parsed.sessions !== null && typeof parsed.sessions === 'object'
          && !Array.isArray(parsed.sessions) ? parsed.sessions : {},
        workspaces: parsed.workspaces !== null && typeof parsed.workspaces === 'object'
          && !Array.isArray(parsed.workspaces) ? parsed.workspaces : {},
      }
    }
  } catch { /* a broken file is replaced on the next save */ }
  return { sessions: {}, workspaces: {} }
}

/** Write the panel state atomically: the profile survives restarts and ports. */
async function saveUiState(doc) {
  const file = uiStateStorePath()
  const temporary = `${file}.${randomBytes(4).toString('hex')}.tmp`
  try {
    await mkdir(dirname(file), { recursive: true })
    await writeFile(temporary, JSON.stringify(doc), 'utf8')
    await rename(temporary, file)
    return true
  } catch (error) {
    console.warn('[bpnd-ide] cannot persist panel state:', error)
    try { await unlink(temporary) } catch { /* never created */ }
    return false
  }
}

const UI_STATE_MAX_SESSIONS = 50
const UI_STATE_MAX_WORKSPACES = 50
const UI_STATE_MAX_BYTES = 256 * 1024
const UI_STATE_MERGED = '_uiStateMerged'

/** Stable project key for the panel state; Windows paths are case-insensitive. */
function uiWorkspaceKey(value) {
  const text = String(value).replace(/\\/gu, '/').replace(/\/+$/u, '')
  return /^[A-Za-z]:\//u.test(text) ? text.toLowerCase() : text
}

function isUiStateObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function legacyUiStateScore(state) {
  if (!isUiStateObject(state)) return 0
  let score = Array.isArray(state.editor?.docs) ? state.editor.docs.length : 0
  score += Array.isArray(state.terminals?.items) ? state.terminals.items.length : 0
  score += Array.isArray(state.localTree?.expanded) ? state.localTree.expanded.length : 0
  for (const [key, value] of Object.entries(state)) {
    if (key.startsWith('sshTree:') && Array.isArray(value?.expanded)) score += value.expanded.length
  }
  return score
}

/** Merge the old per-session panel states that belong to one workspace. */
function mergeLegacyUiStates(states) {
  const list = states.filter(isUiStateObject)
  if (list.length === 0) return undefined
  let base = list[0]
  for (const state of list) {
    if (legacyUiStateScore(state) > legacyUiStateScore(base)) base = state
  }
  const merged = { ...base }

  const editors = list.map((state) => state.editor).filter(isUiStateObject)
  if (editors.length > 0) {
    let chosen = editors[0]
    for (const editor of editors) {
      if ((editor.docs?.length ?? 0) > (chosen.docs?.length ?? 0)) chosen = editor
    }
    const savedGroups = Array.isArray(chosen.groups)
      ? chosen.groups.filter((group) => isUiStateObject(group) && typeof group.id === 'string' && group.id !== '')
        .slice(0, 9).map((group) => ({ id: group.id }))
      : []
    const groups = savedGroups.length > 0 ? savedGroups : [{ id: 'g0' }]
    const ids = new Set(groups.map((group) => group.id))
    const first = groups[0].id
    const docs = []
    const seen = new Set()
    for (const editor of editors) {
      for (const doc of Array.isArray(editor.docs) ? editor.docs : []) {
        if (!isUiStateObject(doc) || typeof doc.path !== 'string' || doc.path === '') continue
        const group = ids.has(doc.group) ? doc.group : first
        const key = `${doc.path}\u0000${group}`
        if (seen.has(key)) continue
        seen.add(key)
        docs.push({ path: doc.path, group })
        if (docs.length >= 60) break
      }
      if (docs.length >= 60) break
    }
    merged.editor = {
      docs,
      groups,
      layout: chosen.layout,
      groupActive: isUiStateObject(chosen.groupActive) ? chosen.groupActive : {},
      activeGroupId: typeof chosen.activeGroupId === 'string' ? chosen.activeGroupId : first,
    }
  }

  const terminalStates = list.map((state) => state.terminals).filter(isUiStateObject)
  if (terminalStates.length > 0) {
    let activeSource = terminalStates[0]
    for (const terminals of terminalStates) {
      if ((terminals.items?.length ?? 0) > (activeSource.items?.length ?? 0)) activeSource = terminals
    }
    const ordered = [activeSource, ...terminalStates.filter((terminals) => terminals !== activeSource)]
    const items = []
    const seen = new Set()
    const keyMap = new Map()
    const sourceGroups = Array.isArray(activeSource.groups)
      ? activeSource.groups.filter((group) => isUiStateObject(group)
        && typeof group.id === 'string' && group.id !== '')
        .slice(0, 9).map((group) => ({ id: group.id }))
      : []
    const sourceGroupIds = new Set(sourceGroups.map((group) => group.id))
    const hasAreas = sourceGroups.length > 0 && isUiStateObject(activeSource.layout)
    const firstGroup = sourceGroups[0]?.id
    let active = ''
    for (const terminals of ordered) {
      for (const item of Array.isArray(terminals.items) ? terminals.items : []) {
        if (!isUiStateObject(item) || typeof item.connectionId !== 'string' || item.connectionId === '') continue
        const identity = typeof item.terminalId === 'string' && item.terminalId !== ''
          ? `id:${item.terminalId}`
          : `k:${item.connectionId}:${item.key}:${item.title}`
        if (seen.has(identity)) continue
        seen.add(identity)
        const key = `term-${items.length + 1}`
        if (terminals === activeSource && item.key === terminals.active) active = key
        if (terminals === activeSource && typeof item.key === 'string' && !keyMap.has(item.key)) {
          keyMap.set(item.key, key)
        }
        const group = hasAreas
          ? (terminals === activeSource && typeof item.group === 'string' && sourceGroupIds.has(item.group)
            ? item.group
            : firstGroup)
          : undefined
        items.push({
          key,
          connectionId: item.connectionId,
          title: typeof item.title === 'string' ? item.title : item.connectionId,
          ...(typeof item.terminalId === 'string' && item.terminalId !== '' ? { terminalId: item.terminalId } : null),
          ...(group !== undefined ? { group } : null),
        })
        if (items.length >= 64) break
      }
      if (items.length >= 64) break
    }
    if (hasAreas) {
      const groupActive = {}
      const savedActive = isUiStateObject(activeSource.groupActive) ? activeSource.groupActive : {}
      for (const group of sourceGroups) {
        const mapped = keyMap.get(savedActive[group.id])
        if (mapped !== undefined) groupActive[group.id] = mapped
      }
      const activeGroupId = typeof activeSource.activeGroupId === 'string'
        && sourceGroupIds.has(activeSource.activeGroupId)
        ? activeSource.activeGroupId
        : firstGroup
      merged.terminals = {
        active: active !== '' ? active : (groupActive[activeGroupId] ?? items[0]?.key ?? ''),
        items,
        groups: sourceGroups,
        layout: activeSource.layout,
        groupActive,
        activeGroupId,
      }
    } else {
      merged.terminals = { active: active !== '' ? active : (items[0]?.key ?? ''), items }
    }
  }
  if (!isUiStateObject(merged.agentView)) {
    const withAgentView = list.find((state) => isUiStateObject(state.agentView))
    if (withAgentView !== undefined) merged.agentView = withAgentView.agentView
  }

  const expanded = new Set()
  for (const state of list) {
    if (Array.isArray(state.localTree?.expanded)) {
      for (const path of state.localTree.expanded) if (typeof path === 'string') expanded.add(path)
    }
  }
  if (expanded.size > 0) merged.localTree = { expanded: [...expanded] }

  const sshTrees = new Map()
  for (const state of list) {
    for (const [key, value] of Object.entries(state)) {
      if (!key.startsWith('sshTree:') || !isUiStateObject(value)) continue
      const current = sshTrees.get(key) ?? { rootPath: '', expanded: new Set() }
      if (current.rootPath === '' && typeof value.rootPath === 'string') current.rootPath = value.rootPath
      if (Array.isArray(value.expanded)) {
        for (const path of value.expanded) if (typeof path === 'string') current.expanded.add(path)
      }
      sshTrees.set(key, current)
    }
  }
  for (const [key, value] of sshTrees) {
    merged[key] = { rootPath: value.rootPath, expanded: [...value.expanded] }
  }
  return merged
}

function sessionIdFromUiState(session) {
  for (const value of [session?.id, session?.sessionId, session?.header?.id,
    session?.header?.sessionId, session?.snapshot?.id]) {
    if (typeof value === 'string' && value !== '') return value
  }
  return ''
}

/** Old per-session states that belong to this workspace (current + live sessions). */
async function legacyWorkspaceStates(ctx, doc, sessionId, workspace) {
  const states = []
  const seen = new Set()
  const add = (id) => {
    if (typeof id !== 'string' || id === '' || seen.has(id)) return
    seen.add(id)
    const state = doc.sessions[id]
    if (isUiStateObject(state)) states.push(state)
  }
  add(sessionId)
  let sessions = []
  try {
    sessions = ctx.sessions?.list?.() ?? []
  } catch {
    sessions = []
  }
  for (const session of Array.isArray(sessions) ? sessions : []) {
    const id = sessionIdFromUiState(session)
    if (id === '') continue
    const cwd = session?.header?.cwd ?? session?.cwd ?? session?.snapshot?.header?.cwd
    if (typeof cwd !== 'string' || cwd === '') continue
    try {
      const real = await realpath(resolve(cwd))
      if (sameWorkspace(real, workspace.baseReal)) add(id)
    } catch { /* a vanished project cannot own state */ }
  }
  for (const id of Object.keys(doc.sessions)) {
    if (seen.has(id)) continue
    let session
    try {
      session = ctx.sessions?.get?.(id)
    } catch {
      session = undefined
    }
    if (session === undefined || session === null) continue
    const cwd = session?.header?.cwd ?? session?.cwd ?? session?.snapshot?.header?.cwd
    if (typeof cwd !== 'string' || cwd === '') continue
    try {
      const real = await realpath(resolve(cwd))
      if (sameWorkspace(real, workspace.baseReal)) add(id)
    } catch { /* a vanished project cannot own state */ }
  }
  return states
}

/**
 * Serialize every panel-state read-modify-write. Several retained panel tabs
 * keep saving their own state; on Windows concurrent renames onto the same
 * file intermittently fail and silently lose a section.
 */
let uiStateLock = Promise.resolve()
function withUiStateLock(task) {
  const run = uiStateLock.then(task, task)
  uiStateLock = run.then(() => undefined, () => undefined)
  return run
}

/** Restore payload of one workspace (or the legacy per-session state). */
async function uiStateAction(ctx, invocation, request) {
  return await withUiStateLock(() => uiStateActionLocked(ctx, invocation, request))
}

async function uiStateActionLocked(ctx, invocation, request) {
  const requested = typeof request?.sessionId === 'string' && request.sessionId !== '' ? request.sessionId : ''
  const agentId = typeof invocation?.agent?.id === 'string' ? invocation.agent.id : ''
  const sessionId = requested !== '' ? requested : agentId
  if (!/^[A-Za-z0-9_.-]{1,128}$/u.test(sessionId)) return { kind: 'error', text: 'invalid-request' }
  let workspace
  try {
    workspace = await workspaceOf(ctx, { agent: { id: sessionId } })
  } catch {
    workspace = undefined
  }

  if (workspace !== undefined) {
    const key = uiWorkspaceKey(workspace.baseReal)
    const doc = await loadUiState()
    let migrated = false
    const existing = isUiStateObject(doc.workspaces[key]) ? doc.workspaces[key] : undefined
    if (existing === undefined || existing[UI_STATE_MERGED] !== true) {
      const states = await legacyWorkspaceStates(ctx, doc, sessionId, workspace)
      if (existing !== undefined) states.unshift(existing)
      const merged = mergeLegacyUiStates(states)
      if (merged !== undefined) {
        doc.workspaces[key] = { ...merged, [UI_STATE_MERGED]: true }
        migrated = true
      }
    }
    if (request?.op === 'get') {
      if (migrated) await saveUiState(doc)
      const state = isUiStateObject(doc.workspaces[key]) ? doc.workspaces[key] : {}
      return { kind: 'ok', text: JSON.stringify({ ok: true, state, workspace: workspace.baseReal, workspaceKey: key }) }
    }
    if (request?.op === 'patch') {
      const patch = request.patch
      if (!isUiStateObject(patch)) return { kind: 'error', text: 'invalid-request' }
      if (JSON.stringify(patch).length > UI_STATE_MAX_BYTES) return { kind: 'error', text: 'too-large' }
      const previous = doc.workspaces[key]
      const merged = { ...(isUiStateObject(previous) ? previous : {}), ...patch }
      delete doc.workspaces[key]
      doc.workspaces[key] = merged
      const keys = Object.keys(doc.workspaces)
      for (const oldKey of keys.slice(0, Math.max(0, keys.length - UI_STATE_MAX_WORKSPACES))) delete doc.workspaces[oldKey]
      const saved = await saveUiState(doc)
      return saved ? { kind: 'ok', text: JSON.stringify({ ok: true, workspaceKey: key }) } : { kind: 'error', text: 'write-failed' }
    }
    return { kind: 'error', text: 'invalid-request' }
  }

  // Profiles without a resolvable workspace keep the old session-keyed form.
  if (request?.op === 'get') {
    const doc = await loadUiState()
    return { kind: 'ok', text: JSON.stringify({ ok: true, state: doc.sessions[sessionId] ?? {} }) }
  }
  if (request?.op === 'patch') {
    const patch = request.patch
    if (patch === null || typeof patch !== 'object' || Array.isArray(patch)) {
      return { kind: 'error', text: 'invalid-request' }
    }
    if (JSON.stringify(patch).length > UI_STATE_MAX_BYTES) return { kind: 'error', text: 'too-large' }
    const doc = await loadUiState()
    const previous = doc.sessions[sessionId]
    const merged = { ...(previous !== null && typeof previous === 'object' ? previous : {}), ...patch }
    delete doc.sessions[sessionId]
    doc.sessions[sessionId] = merged
    const keys = Object.keys(doc.sessions)
    for (const key of keys.slice(0, Math.max(0, keys.length - UI_STATE_MAX_SESSIONS))) delete doc.sessions[key]
    const saved = await saveUiState(doc)
    return saved ? { kind: 'ok', text: JSON.stringify({ ok: true }) } : { kind: 'error', text: 'write-failed' }
  }
  return { kind: 'error', text: 'invalid-request' }
}

/** Cordis service used to grant write access to a live Session; optional. */
let sandboxPolicy

/** Host-side MCP catalog and per-chat lifecycle, installed by `apply`. */
let mcpController

/** Native directory chooser of the GUI host; optional, absent in web-only setups. */
let directoryPicker

/** Live Session grants: `${agentId}\u0000${rootId}` → `{ path, dispose }`. */
const writableGrants = new Map()

/** Per-process token of the silent UI bridge; issued to the same origin only. */
const bridgeToken = randomBytes(16).toString('hex')

/** Whitelisted request metadata for the opt-in debug log; never bodies or secrets. */
function debugRequestMeta(req, payload, bodyLength) {
  const header = req.headers['x-bpnd-debug-id']
  const requestId = typeof header === 'string' && header !== '' ? header.slice(0, 100) : undefined
  const string = (value, max = 500) => typeof value === 'string' ? value.slice(0, max) : undefined
  return {
    requestId,
    action: string(payload?.action, 80),
    op: string(payload?.op, 80),
    sub: string(payload?.sub, 80),
    connectionId: string(payload?.connectionId ?? payload?.id, 80),
    terminalId: string(payload?.terminalId, 80),
    path: string(payload?.path),
    bytes: typeof bodyLength === 'number' ? bodyLength : undefined,
  }
}

/** Settings/logging actions of the local diagnostic sink. */
function debugAction(request) {
  if (request?.op === 'enable') {
    const status = configureDebug(true)
    debugLog('debug.enabled-by-client', { file: status.file, dir: status.dir })
    return { kind: 'ok', text: JSON.stringify(status) }
  }
  if (request?.op === 'disable') {
    debugLog('debug.disabled-by-client', {})
    return { kind: 'ok', text: JSON.stringify(configureDebug(false)) }
  }
  if (request?.op === 'status') {
    return { kind: 'ok', text: JSON.stringify(debugStatus()) }
  }
  if (request?.op === 'log') {
    const result = ingestClientDebug(request.entries)
    return { kind: 'ok', text: JSON.stringify({ ok: true, ...result }) }
  }
  return { kind: 'error', text: 'invalid-request' }
}

/**
 * Same-origin guard of the UI bridge: the page fetches from the server that
 * serves it, so a missing Origin (same-origin GET) or a matching Origin is
 * accepted; anything else is refused.
 */
function sameOriginRequest(req) {
  const origin = req.headers.origin
  if (origin === undefined) return true
  try {
    return new URL(origin).host === req.headers.host
  } catch {
    return false
  }
}

/**
 * Silent UI→Host bridge: one same-origin POST carries the JSON action and gets
 * the same `{ kind, text }` result the slash command returns, so the panel does
 * not record commands in the session log.
 */
function bridgeHandler(ctxOf) {
  return async (req, res) => {
    const ctx = ctxOf()
    res.setHeader('cache-control', 'no-store')
    if (!sameOriginRequest(req)) {
      res.statusCode = 403
      res.end()
      return
    }
    if (req.method === 'GET') {
      res.setHeader('content-type', 'application/json')
      res.end(JSON.stringify({ token: bridgeToken }))
      return
    }
    if (req.method !== 'POST' || req.headers['x-bpnd-token'] !== bridgeToken) {
      res.statusCode = 403
      res.end()
      return
    }
    let body = ''
    for await (const chunk of req) {
      body += chunk
      if (body.length > 4 * 1024 * 1024) {
        res.statusCode = 413
        res.end()
        return
      }
    }
    let request
    try {
      request = JSON.parse(body)
    } catch {
      res.statusCode = 400
      res.end()
      return
    }
    const sessionId = typeof request?.sessionId === 'string' ? request.sessionId : ''
    const payload = request?.payload
    const catalogOnlyMcp = payload?.action === 'mcp'
      && ['list', 'save', 'delete', 'retry'].includes(payload?.op)
    const debugRequest = payload?.action === 'debug'
    if ((sessionId === '' && !catalogOnlyMcp && !debugRequest) || payload === null || typeof payload !== 'object') {
      res.statusCode = 400
      res.end()
      return
    }
    const trace = !debugRequest && debugEnabled()
    const meta = trace ? debugRequestMeta(req, payload, Buffer.byteLength(body)) : undefined
    const startedAt = trace ? performance.now() : 0
    if (trace) debugLog('bridge.request.start', meta)
    let result
    try {
      result = await handleCommand(ctx, { agent: { id: sessionId }, rawInput: JSON.stringify(payload) })
    } catch (error) {
      console.warn('[bpnd-ide] bridge action failed:', error)
      if (trace) debugError('bridge.request.error', error, { ...meta, durationMs: Math.round(performance.now() - startedAt) })
      result = { kind: 'error', text: 'request-failed' }
    }
    if (trace) {
      debugLog('bridge.request.end', {
        ...meta,
        durationMs: Math.round(performance.now() - startedAt),
        resultKind: result?.kind,
        resultBytes: typeof result?.text === 'string' ? result.text.length : 0,
        errorCode: result?.kind === 'error' ? result.text : undefined,
      })
    }
    res.setHeader('content-type', 'application/json')
    res.end(JSON.stringify({ result }))
  }
}

/** The public shape shared by the commands and persisted by the panel. */
function publicRoot(root) {
  return {
    id: root.id,
    alias: root.alias,
    path: root.path,
    writable: root.writable === true,
    available: root.available !== false,
  }
}

/** Canonical path of an existing directory, or undefined when it is not one. */
async function existingDirectory(path) {
  try {
    const real = await realpath(path)
    const info = await stat(real)
    return info.isDirectory() ? real : undefined
  } catch {
    return undefined
  }
}

/**
 * Validate one folder the user picked for attachment. The path must be an
 * absolute existing directory that does not overlap the workspace or another
 * attached root; the returned entry is not persisted until the panel syncs.
 */
async function attachRoot(ctx, invocation, request) {
  const workspace = await workspaceOf(ctx, invocation)
  if (workspace === undefined) return { kind: 'error', text: 'no-workspace' }
  const raw = typeof request?.path === 'string' ? request.path : ''
  if (raw === '' || raw.includes('\u0000') || !isAbsolute(raw)) {
    return { kind: 'error', text: 'invalid-path' }
  }
  let real
  try {
    real = await realpath(raw)
  } catch (error) {
    return { kind: 'error', text: error?.code === 'ENOENT' ? 'not-found' : 'invalid-path' }
  }
  let info
  try {
    info = await stat(real)
  } catch {
    return { kind: 'error', text: 'not-found' }
  }
  if (!info.isDirectory()) return { kind: 'error', text: 'not-directory' }
  if (insidePath(real, workspace.baseReal) || insidePath(workspace.baseReal, real)) {
    return { kind: 'error', text: 'nested' }
  }
  for (const root of workspace.roots) {
    if (samePath(real, root.path)) return { kind: 'error', text: 'duplicate' }
    if (insidePath(real, root.path) || insidePath(root.path, real)) {
      return { kind: 'error', text: 'nested' }
    }
  }
  const used = new Set(workspace.roots.map((root) => root.alias))
  const requested = typeof request?.alias === 'string' ? request.alias : ''
  const alias = ALIAS_RE.test(requested) ? requested : uniqueAlias(aliasFromName(basename(real)), used)
  if (used.has(alias)) return { kind: 'error', text: 'duplicate-alias' }
  const root = {
    id: `r${randomBytes(4).toString('hex')}`,
    alias,
    path: real,
    writable: request?.writable === true,
    available: true,
  }
  return { kind: 'success', text: JSON.stringify({ root: publicRoot(root) }) }
}

/** Return the workspace and the attached roots of this Session's panel. */
async function rootsInfo(ctx, invocation) {
  const workspace = await workspaceOf(ctx, invocation)
  if (workspace === undefined) return { kind: 'error', text: 'no-workspace' }
  // Reading the list is also the panel's mount call: refresh the writable
  // grants of this live Session so the model can write without another action.
  syncWritableGrants(ctx, invocation, workspace.roots)
  return {
    kind: 'success',
    text: JSON.stringify({ workspace: workspace.base, roots: workspace.roots.map(publicRoot) }),
  }
}

/**
 * Replace the attached-folder list, resolve what is reachable on disk and
 * (re)register writable grants for the calling Session. Unavailable folders are
 * kept, so a disconnected drive does not silently disappear from the profile.
 */
async function syncRoots(ctx, invocation, request) {
  const workspace = await workspaceOf(ctx, invocation)
  if (workspace === undefined) return { kind: 'error', text: 'no-workspace' }
  const rawList = Array.isArray(request?.roots) ? request.roots.slice(0, MAX_ROOTS) : []
  const next = []
  const errors = []
  const ids = new Set()
  const aliases = new Set()
  for (const raw of rawList) {
    if (raw === null || typeof raw !== 'object') {
      errors.push('invalid-entry')
      continue
    }
    const id = typeof raw.id === 'string' && ROOT_ID_RE.test(raw.id) ? raw.id : ''
    const alias = typeof raw.alias === 'string' && ALIAS_RE.test(raw.alias) ? raw.alias : ''
    const path = typeof raw.path === 'string' && !raw.path.includes('\u0000') && isAbsolute(raw.path)
      ? raw.path
      : ''
    if (id === '' || alias === '' || path === '' || ids.has(id) || aliases.has(alias)) {
      errors.push('invalid-entry')
      continue
    }
    const real = await existingDirectory(path)
    const available = real !== undefined
    if (available) {
      if (insidePath(real, workspace.baseReal) || insidePath(workspace.baseReal, real)) {
        errors.push('nested')
        continue
      }
      const overlap = next.some((root) => root.available
        && (samePath(real, root.path) || insidePath(real, root.path) || insidePath(root.path, real)))
      if (overlap) {
        errors.push('nested')
        continue
      }
    }
    ids.add(id)
    aliases.add(alias)
    next.push({ id, alias, path: available ? real : path, writable: raw.writable === true, available })
  }
  if (next.length > 0) rootsByWorkspace.set(workspace.key, next)
  else rootsByWorkspace.delete(workspace.key)
  syncWritableGrants(ctx, invocation, next)
  await saveRoots()
  return {
    kind: 'success',
    text: JSON.stringify({ workspace: workspace.base, roots: next.map(publicRoot), errors }),
  }
}

/**
 * Dispose stale grants and register the writable roots of this Session. The
 * prompt-assembly path passes the live Session explicitly; a cold stored
 * Session has none yet and keeps its grants for the first assembled prompt.
 */
function syncWritableGrants(ctx, invocation, list, liveSession) {
  const agentId = invocation.agent?.id ?? ''
  const writable = list.filter((root) => root.writable && root.available !== false)
  const wanted = new Set(writable.map((root) => root.id))
  for (const [key, grant] of writableGrants) {
    if (!key.startsWith(`${agentId}\u0000`)) continue
    const rootId = key.slice(agentId.length + 1)
    const current = writable.find((root) => root.id === rootId)
    if (current !== undefined && samePath(current.path, grant.path)) {
      wanted.delete(rootId)
      continue
    }
    try {
      grant.dispose()
    } catch (error) {
      console.warn('[bpnd-ide] writable-root disposal failed:', error)
    }
    writableGrants.delete(key)
  }
  if (wanted.size === 0) return
  if (sandboxPolicy === undefined) {
    console.warn('[bpnd-ide] sandboxPolicy is unavailable; attached folders stay read-only for the model')
    return
  }
  let session = liveSession
  if (session === undefined) {
    try {
      session = ctx.sessions.get(invocation.agent.id)
    } catch {
      return
    }
  }
  if (session === undefined) return
  for (const root of writable) {
    const key = `${agentId}\u0000${root.id}`
    if (!wanted.has(root.id)) continue
    try {
      writableGrants.set(key, {
        path: root.path,
        dispose: sandboxPolicy.registerWritableRoot(session, root.path),
      })
    } catch (error) {
      console.warn('[bpnd-ide] writable root refused:', root.path, error)
    }
  }
}

/**
 * Open the Host's native folder chooser and return the picked absolute path, or
 * `{ path: null }` when the operator cancels. A browse-only backend reports
 * `unsupported`, and the panel falls back to the manual path field.
 */
async function pickDirectory(ctx, invocation) {
  if (directoryPicker === undefined) return { kind: 'error', text: 'unsupported' }
  let capability
  try {
    capability = directoryPicker.capability()
  } catch (error) {
    console.warn('[bpnd-ide] directory picker unavailable:', error)
    return { kind: 'error', text: 'unsupported' }
  }
  if (capability?.kind !== 'native' || typeof capability.pick !== 'function') {
    return { kind: 'error', text: 'unsupported' }
  }
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 120000)
  try {
    const path = await capability.pick(controller.signal)
    return { kind: 'success', text: JSON.stringify({ path: typeof path === 'string' ? path : null }) }
  } catch (error) {
    if (controller.signal.aborted) return { kind: 'error', text: 'pick-cancelled' }
    console.warn('[bpnd-ide] native folder chooser failed:', error)
    return { kind: 'error', text: 'pick-failed' }
  } finally {
    clearTimeout(timer)
  }
}

/**
 * List one directory of the workspace or of an attached folder. The core
 * `workspaceFiles.list` is workspace-scoped, so the panel reads attached
 * folders through this action.
 */
async function listDirectory(ctx, invocation, request) {
  const workspace = await workspaceOf(ctx, invocation)
  if (workspace === undefined) return { kind: 'error', text: 'no-workspace' }
  const raw = typeof request?.path === 'string' ? request.path : ''
  if (raw === '' || raw.includes('\u0000') || !isAbsolute(raw)) {
    return { kind: 'error', text: 'invalid-path' }
  }
  let real
  try {
    real = await realpath(raw)
  } catch {
    return { kind: 'error', text: 'not-found' }
  }
  let info
  try {
    info = await stat(real)
  } catch {
    return { kind: 'error', text: 'not-found' }
  }
  if (!info.isDirectory()) return { kind: 'error', text: 'not-directory' }
  const allowed = insidePath(real, workspace.baseReal)
    || workspace.roots.some((root) => root.available !== false && insidePath(real, root.path))
  if (!allowed) return { kind: 'error', text: 'invalid-path' }
  let entries
  try {
    entries = await readdir(real, { withFileTypes: true })
  } catch {
    return { kind: 'error', text: 'read-failed' }
  }
  const rows = entries.map((entry) => ({
    name: entry.name,
    kind: entry.isDirectory() ? 'folder' : entry.isSymbolicLink() ? 'symlink' : entry.isFile() ? 'file' : 'other',
    hidden: entry.name.startsWith('.'),
  }))
  rows.sort((left, right) => (left.kind === 'folder' ? 0 : 1) - (right.kind === 'folder' ? 0 : 1)
    || left.name.localeCompare(right.name))
  return { kind: 'success', text: JSON.stringify({ path: real, entries: rows }) }
}

/**
 * One writable boundary of a Session: the workspace root or an attached folder.
 * Attached boundaries carry their `writable` flag so mutations can be refused
 * before they touch the disk.
 */
function boundariesOf(workspace) {
  const list = [{
    id: '',
    base: workspace.base,
    real: workspace.baseReal,
    writable: true,
    attached: false,
  }]
  for (const root of workspace.roots) {
    if (root.available === false) continue
    list.push({
      id: root.id,
      base: root.path,
      real: root.path,
      writable: root.writable === true,
      attached: true,
    })
  }
  return list
}

/**
 * Split one panel path into its boundary and a `/`-joined relative path.
 * Absolute paths address attached folders; relative paths keep the original
 * workspace-only behaviour. The longest matching boundary wins.
 */
function splitBoundary(workspace, value) {
  if (typeof value !== 'string' || value.includes('\u0000')) return undefined
  const list = boundariesOf(workspace)
  if (isAbsolute(value)) {
    let found
    for (const boundary of list) {
      if (!insidePath(value, boundary.real)) continue
      if (found === undefined || boundary.real.length > found.real.length) found = boundary
    }
    if (found === undefined) return undefined
    return { boundary: found, rel: relative(found.real, value).split(sep).join('/') }
  }
  if (value.includes('\\') || /[\u0000-\u001f]/u.test(value)) return undefined
  return { boundary: list[0], rel: value }
}

/** Whether two boundaries are the same root. */
function sameBoundary(left, right) {
  return left.attached === right.attached && samePath(left.base, right.base)
}

/** Split one workspace-relative target into its parent folder and basename.
 * @param path - `/`-joined path from the panel.
 * @returns the parent-relative folder and basename, or undefined when unusable.
 */
function relativePathParts(path) {
  if (path === '' || path.includes('\\') || isAbsolute(path) || /[\u0000-\u001f]/u.test(path)) return undefined
  const parts = path.split('/')
  if (parts.some((part) => part === '' || part === '.' || part === '..')) return undefined
  const name = parts.pop()
  return { dir: parts.join('/'), name }
}

/**
 * Create one file or folder under the receiving Session's workspace root or one
 * of its folders. Node fs is used because `ctx.fs` exposes no directory creation
 * and its write target must already resolve; the basename, the normalized
 * folder path, and a realpath containment check keep the target inside the
 * workspace, including through symlinks.
 * @param ctx - host context carrying the Session store.
 * @param invocation - command invocation with the receiving Agent.
 * @param request - parsed JSON create operation.
 * @returns the command result rendered by the dispatching UI.
 */
async function createEntry(ctx, invocation, request) {
  const kind = request?.kind
  const name = typeof request?.name === 'string' ? request.name : ''
  const dir = typeof request?.dir === 'string' ? request.dir : ''
  if ((kind !== 'file' && kind !== 'folder') || entryNameError(name) !== undefined) {
    return { kind: 'error', text: 'invalid-name' }
  }
  const workspace = await workspaceOf(ctx, invocation)
  if (workspace === undefined) return { kind: 'error', text: 'no-workspace' }
  const split = splitBoundary(workspace, dir)
  if (split === undefined || relativeDirError(split.rel) !== undefined) {
    return { kind: 'error', text: 'invalid-path' }
  }
  if (split.boundary.attached && !split.boundary.writable) {
    return { kind: 'error', text: 'read-only' }
  }
  const parentReal = await resolveParent(split.boundary.real, split.rel)
  if (parentReal === undefined) return { kind: 'error', text: 'invalid-path' }
  if (!insidePath(parentReal, split.boundary.real)) return { kind: 'error', text: 'invalid-path' }
  const target = join(parentReal, name)
  if (dirname(target) !== parentReal) return { kind: 'error', text: 'invalid-path' }
  try {
    if (kind === 'folder') await mkdir(target)
    else await writeFile(target, '', { flag: 'wx' })
  } catch (error) {
    if (error?.code === 'EEXIST') return { kind: 'error', text: 'exists' }
    console.warn('[bpnd-ide] create failed:', error)
    return { kind: 'error', text: 'create-failed' }
  }
  return { kind: 'success', text: 'created' }
}

/**
 * Delete one file or folder inside the receiving Session's workspace. A symlink
 * is unlinked itself (never followed); a real directory is removed recursively.
 * @param ctx - host context carrying the Session store.
 * @param invocation - command invocation with the receiving Agent.
 * @param request - parsed JSON delete operation.
 * @returns the command result rendered by the dispatching UI.
 */
async function deleteEntry(ctx, invocation, request) {
  const workspace = await workspaceOf(ctx, invocation)
  if (workspace === undefined) return { kind: 'error', text: 'no-workspace' }
  const split = splitBoundary(workspace, typeof request?.path === 'string' ? request.path : '')
  if (split === undefined) return { kind: 'error', text: 'invalid-path' }
  const parts = relativePathParts(split.rel)
  if (parts === undefined) return { kind: 'error', text: 'invalid-path' }
  if (split.boundary.attached && !split.boundary.writable) {
    return { kind: 'error', text: 'read-only' }
  }
  const parentReal = await resolveParent(split.boundary.real, parts.dir)
  if (parentReal === undefined) return { kind: 'error', text: 'invalid-path' }
  if (!insidePath(parentReal, split.boundary.real)) return { kind: 'error', text: 'invalid-path' }
  const target = join(parentReal, parts.name)
  if (dirname(target) !== parentReal) return { kind: 'error', text: 'invalid-path' }
  try {
    const info = await lstat(target)
    if (info.isSymbolicLink() || !info.isDirectory()) await unlink(target)
    else await rm(target, { recursive: true })
  } catch (error) {
    if (error?.code === 'ENOENT') return { kind: 'error', text: 'not-found' }
    console.warn('[bpnd-ide] delete failed:', error)
    return { kind: 'error', text: 'delete-failed' }
  }
  return { kind: 'success', text: 'deleted' }
}

/**
 * Rename one file or folder inside the receiving Session's workspace.
 * @param ctx - host context carrying the Session store.
 * @param invocation - command invocation with the receiving Agent.
 * @param request - parsed JSON rename operation.
 * @returns the command result rendered by the dispatching UI.
 */
async function renameEntry(ctx, invocation, request) {
  const oldPath = typeof request?.path === 'string' ? request.path : ''
  const name = typeof request?.name === 'string' ? request.name : ''
  if (entryNameError(name) !== undefined) return { kind: 'error', text: 'invalid-name' }
  const workspace = await workspaceOf(ctx, invocation)
  if (workspace === undefined) return { kind: 'error', text: 'no-workspace' }
  const split = splitBoundary(workspace, oldPath)
  if (split === undefined) return { kind: 'error', text: 'invalid-path' }
  const parts = relativePathParts(split.rel)
  if (parts === undefined) return { kind: 'error', text: 'invalid-path' }
  if (split.boundary.attached && !split.boundary.writable) {
    return { kind: 'error', text: 'read-only' }
  }
  const parentReal = await resolveParent(split.boundary.real, parts.dir)
  if (parentReal === undefined) return { kind: 'error', text: 'invalid-path' }
  if (!insidePath(parentReal, split.boundary.real)) return { kind: 'error', text: 'invalid-path' }
  const source = join(parentReal, parts.name)
  if (dirname(source) !== parentReal) return { kind: 'error', text: 'invalid-path' }
  const destination = join(parentReal, name)
  if (dirname(destination) !== parentReal) return { kind: 'error', text: 'invalid-name' }
  try {
    await lstat(source)
  } catch (error) {
    return { kind: 'error', text: error?.code === 'ENOENT' ? 'not-found' : 'rename-failed' }
  }
  if (source === destination) return { kind: 'success', text: 'renamed' }
  // Windows paths compare case-insensitively; a case-only rename has no free
  // destination slot to check, so it skips the probe and renames in place.
  const caseOnly = process.platform === 'win32'
    && source.toLowerCase() === destination.toLowerCase()
    && source !== destination
  if (!caseOnly) {
    try {
      await lstat(destination)
      return { kind: 'error', text: 'exists' }
    } catch (error) {
      if (error?.code !== 'ENOENT') return { kind: 'error', text: 'rename-failed' }
    }
  }
  try {
    await rename(source, destination)
  } catch (error) {
    if (error?.code === 'EEXIST') return { kind: 'error', text: 'exists' }
    console.warn('[bpnd-ide] rename failed:', error)
    return { kind: 'error', text: 'rename-failed' }
  }
  return { kind: 'success', text: 'renamed' }
}

/**
 * Return the logical absolute path of one entry inside the workspace.
 * @param ctx - host context carrying the Session store.
 * @param invocation - command invocation with the receiving Agent.
 * @param request - parsed JSON path operation.
 * @returns the command result carrying the absolute path as its text.
 */
async function pathEntry(ctx, invocation, request) {
  const workspace = await workspaceOf(ctx, invocation)
  if (workspace === undefined) return { kind: 'error', text: 'no-workspace' }
  const split = splitBoundary(workspace, typeof request?.path === 'string' ? request.path : '')
  if (split === undefined) return { kind: 'error', text: 'invalid-path' }
  const parts = relativePathParts(split.rel)
  if (parts === undefined) return { kind: 'error', text: 'invalid-path' }
  const parentReal = await resolveParent(split.boundary.real, parts.dir)
  if (parentReal === undefined) return { kind: 'error', text: 'invalid-path' }
  if (!insidePath(parentReal, split.boundary.real)) return { kind: 'error', text: 'invalid-path' }
  const targetReal = join(parentReal, parts.name)
  try {
    await lstat(targetReal)
  } catch (error) {
    return { kind: 'error', text: error?.code === 'ENOENT' ? 'not-found' : 'path-failed' }
  }
  return { kind: 'success', text: join(split.boundary.base, parts.dir, parts.name) }
}

/** Reduce CRLF and lone CR to LF, the form the editor exchanges with the Host. */
function normalizeNewlines(text) {
  return text.replace(/\r\n?/gu, '\n')
}

/** The dominant line ending of a file, defaulting to LF for new content. */
function detectEol(text) {
  let crlf = 0
  let lf = 0
  let cr = 0
  for (let index = 0; index < text.length; index += 1) {
    if (text[index] !== '\r' && text[index] !== '\n') continue
    if (text[index] === '\r') {
      if (text[index + 1] === '\n') {
        crlf += 1
        index += 1
      } else {
        cr += 1
      }
    } else {
      lf += 1
    }
  }
  if (crlf === 0 && lf === 0 && cr === 0) return 'lf'
  if (crlf >= lf && crlf >= cr) return 'crlf'
  if (cr > lf) return 'cr'
  return 'lf'
}

/** Serialize editor text with the requested line ending. */
function applyEol(text, eol) {
  const lf = normalizeNewlines(text)
  if (eol === 'crlf') return lf.replace(/\n/gu, '\r\n')
  if (eol === 'cr') return lf.replace(/\n/gu, '\r')
  return lf
}

/**
 * Conflict fingerprint of one file version: two 32-bit hashes of its
 * LF-normalized text. The panel computes the same value in the browser, so a
 * save is refused when the file changed after it was loaded.
 */
function textFingerprint(text) {
  const value = normalizeNewlines(text)
  let left = 0x811c9dc5
  let right = 0x9e3779b9
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index)
    left = Math.imul(left ^ code, 0x01000193)
    right = Math.imul(right ^ (code + index), 0x85ebca6b)
  }
  return (left >>> 0).toString(16).padStart(8, '0') + (right >>> 0).toString(16).padStart(8, '0')
}

/** Decode a byte buffer with BOM detection; throws on invalid input. */
function decodeFile(buffer) {
  if (buffer.length >= 3 && buffer[0] === 0xef && buffer[1] === 0xbb && buffer[2] === 0xbf) {
    return { encoding: 'utf8', bom: true, text: new TextDecoder('utf-8', { fatal: true }).decode(buffer.subarray(3)) }
  }
  if (buffer.length >= 2 && buffer[0] === 0xff && buffer[1] === 0xfe) {
    return { encoding: 'utf16le', bom: true, text: new TextDecoder('utf-16le', { fatal: true }).decode(buffer.subarray(2)) }
  }
  if (buffer.length >= 2 && buffer[0] === 0xfe && buffer[1] === 0xff) {
    const body = Buffer.from(buffer.subarray(2))
    for (let index = 0; index + 1 < body.length; index += 2) {
      const byte = body[index]
      body[index] = body[index + 1]
      body[index + 1] = byte
    }
    return { encoding: 'utf16be', bom: true, text: new TextDecoder('utf-16le', { fatal: true }).decode(body) }
  }
  return { encoding: 'utf8', bom: false, text: new TextDecoder('utf-8', { fatal: true }).decode(buffer) }
}

/** Encode editor text back with the original encoding and BOM. */
function encodeFile(text, encoding, bom) {
  let body
  if (encoding === 'utf16le') {
    body = Buffer.from(text, 'utf16le')
  } else if (encoding === 'utf16be') {
    body = Buffer.from(text, 'utf16le')
    for (let index = 0; index + 1 < body.length; index += 2) {
      const byte = body[index]
      body[index] = body[index + 1]
      body[index + 1] = byte
    }
  } else {
    body = Buffer.from(text, 'utf8')
  }
  if (!bom) return body
  const prefix = encoding === 'utf8' ? [0xef, 0xbb, 0xbf] : (encoding === 'utf16le' ? [0xff, 0xfe] : [0xfe, 0xff])
  return Buffer.concat([Buffer.from(prefix), body])
}

/**
 * Resolve one workspace-relative file to its canonical path. Symlinks are
 * followed only when their target stays inside the workspace.
 * @returns `{ error }` or `{ target, info }` for a regular file.
 */
async function resolveFile(ctx, invocation, path) {
  const workspace = await workspaceOf(ctx, invocation)
  if (workspace === undefined) return { error: 'no-workspace' }
  const split = splitBoundary(workspace, path)
  if (split === undefined) return { error: 'invalid-path' }
  const parts = relativePathParts(split.rel)
  if (parts === undefined) return { error: 'invalid-path' }
  const parentReal = await resolveParent(split.boundary.real, parts.dir)
  if (parentReal === undefined) return { error: 'invalid-path' }
  if (!insidePath(parentReal, split.boundary.real)) return { error: 'invalid-path' }
  const target = join(parentReal, parts.name)
  if (dirname(target) !== parentReal) return { error: 'invalid-path' }
  let info
  try {
    info = await lstat(target)
  } catch (error) {
    return { error: error?.code === 'ENOENT' ? 'not-found' : 'read-failed' }
  }
  let actual = target
  if (info.isSymbolicLink()) {
    try {
      actual = await realpath(target)
    } catch {
      return { error: 'read-failed' }
    }
    if (!insidePath(actual, split.boundary.real)) return { error: 'invalid-path' }
    try {
      info = await stat(actual)
    } catch {
      return { error: 'not-found' }
    }
  }
  if (!info.isFile()) return { error: 'not-regular-file' }
  return { target: actual, info, boundary: split.boundary }
}

/**
 * Save editor text back to one file, preserving its BOM, encoding and line
 * endings. The save is refused when the file changed after it was read, unless
 * the caller explicitly forces the overwrite.
 * @param ctx - host context carrying the Session store.
 * @param invocation - command invocation with the receiving Agent.
 * @param request - parsed JSON write operation.
 * @returns the command result whose text is a JSON payload with the new hash.
 */
/** Parse one copy endpoint: a local path or an SSH profile path. */
function copyDescriptor(value) {
  if (value === null || typeof value !== 'object') return undefined
  if (value.kind === 'local') {
    if (typeof value.path !== 'string' || value.path.includes('\u0000')) return undefined
    return { kind: 'local', path: value.path }
  }
  if (value.kind === 'ssh') {
    if (typeof value.connectionId !== 'string' || !CONNECTION_ID_RE.test(value.connectionId)) return undefined
    if (typeof value.path !== 'string' || value.path === '' || value.path.includes('\u0000')) return undefined
    if (!isAbsolute(value.path)) return undefined
    return { kind: 'ssh', connectionId: value.connectionId, path: value.path }
  }
  return undefined
}

/** Resolve a local copy endpoint inside the workspace or an attached root. */
function localCopyPath(workspace, value, needWritable) {
  const split = splitBoundary(workspace, value)
  if (split === undefined) return undefined
  if (needWritable && split.boundary.writable !== true) return undefined
  return {
    path: split.rel === '' ? split.boundary.real : join(split.boundary.real, split.rel),
    writable: split.boundary.writable === true,
  }
}

/** Run one callback with a provider for a local folder or an SSH connection. */
async function withCopyProvider(descriptor, workspace, callback) {
  if (descriptor.kind === 'local') return callback(createLocalProvider())
  return withRemote(descriptor.connectionId, (remote) => callback(createSftpProvider(remote)))
}

/**
 * Copy endpoints may name an SSH profile only when that session is attached to
 * the receiving Session's project; a stale clipboard, drag payload or restored
 * dialog must not reach a foreign project's session. Returns the error code, or
 * undefined when the endpoint is allowed.
 */
async function copyEndpointError(descriptor, workspace) {
  if (descriptor.kind !== 'ssh') return undefined
  const connection = await getConnection(descriptor.connectionId)
  if (connection === undefined) return 'not-found'
  if (connection.attachments.length === 0) return 'not-attached'
  if (!isConnectionAttachedToWorkspace(connection, workspace.baseReal)) return 'attached-elsewhere'
  return undefined
}

/** Describe a copy source and its conflicts with the destination. */
async function copyScanAction(ctx, invocation, request) {
  const workspace = await workspaceOf(ctx, invocation)
  if (workspace === undefined) return { kind: 'error', text: 'no-workspace' }
  const source = copyDescriptor(request?.source)
  const target = copyDescriptor(request?.target)
  if (source === undefined) return { kind: 'error', text: 'invalid-source' }
  if (target === undefined) return { kind: 'error', text: 'invalid-target' }
  const sourceError = await copyEndpointError(source, workspace)
  if (sourceError !== undefined) return { kind: 'error', text: sourceError }
  const targetError = await copyEndpointError(target, workspace)
  if (targetError !== undefined) return { kind: 'error', text: targetError }

  const sourcePath = source.kind === 'local'
    ? localCopyPath(workspace, source.path, false)?.path
    : source.path
  if (sourcePath === undefined) return { kind: 'error', text: 'invalid-source' }
  let targetPath
  if (target.kind === 'local') {
    const resolved = localCopyPath(workspace, target.path, true)
    if (resolved === undefined || resolved.writable !== true) return { kind: 'error', text: 'read-only' }
    targetPath = resolved.path
  } else {
    targetPath = target.path
  }

  try {
    const result = await withCopyProvider(source, workspace, (sourceProvider) =>
      withCopyProvider(target, workspace, (targetProvider) =>
        scanCopy(sourceProvider, sourcePath, targetProvider, targetPath)))
    return { kind: 'success', text: JSON.stringify(result) }
  } catch (error) {
    return { kind: 'error', text: error?.code ?? 'copy-scan-failed' }
  }
}

/** Copy one file or folder from a previously scanned source. */
async function copyItemAction(ctx, invocation, request) {
  const workspace = await workspaceOf(ctx, invocation)
  if (workspace === undefined) return { kind: 'error', text: 'no-workspace' }
  const source = copyDescriptor(request?.source)
  const target = copyDescriptor(request?.target)
  if (source === undefined) return { kind: 'error', text: 'invalid-source' }
  if (target === undefined) return { kind: 'error', text: 'invalid-target' }
  const sourceError = await copyEndpointError(source, workspace)
  if (sourceError !== undefined) return { kind: 'error', text: sourceError }
  const targetError = await copyEndpointError(target, workspace)
  if (targetError !== undefined) return { kind: 'error', text: targetError }

  const rel = typeof request?.rel === 'string' ? request.rel : ''
  if (rel.includes('\\') || rel.includes('\u0000')
    || (rel !== '' && rel.split('/').some((part) => part === '' || part === '.' || part === '..'))) {
    return { kind: 'error', text: 'invalid-path' }
  }
  if (request?.kind !== 'file' && request?.kind !== 'dir') return { kind: 'error', text: 'invalid-kind' }

  const sourcePath = source.kind === 'local'
    ? localCopyPath(workspace, source.path, false)?.path
    : source.path
  if (sourcePath === undefined) return { kind: 'error', text: 'invalid-source' }
  let targetPath
  if (target.kind === 'local') {
    const resolved = localCopyPath(workspace, target.path, true)
    if (resolved === undefined || resolved.writable !== true) return { kind: 'error', text: 'read-only' }
    targetPath = resolved.path
  } else {
    targetPath = target.path
  }

  try {
    const result = await withCopyProvider(source, workspace, (sourceProvider) =>
      withCopyProvider(target, workspace, (targetProvider) =>
        copyItem(sourceProvider, targetProvider, sourcePath, targetPath, rel, request.kind, request.replaceAll === true)))
    return { kind: 'success', text: JSON.stringify(result) }
  } catch (error) {
    return { kind: 'error', text: error?.code ?? 'copy-failed' }
  }
}

async function writeEntry(ctx, invocation, request) {
  const content = typeof request?.content === 'string' ? request.content : undefined
  if (content === undefined) return { kind: 'error', text: 'invalid-request' }
  if (Buffer.byteLength(content, 'utf8') > EDIT_LIMIT * 2) return { kind: 'error', text: 'too-large' }
  const found = await resolveFile(ctx, invocation, typeof request?.path === 'string' ? request.path : '')
  if (found.error !== undefined) return { kind: 'error', text: found.error }
  if (found.boundary.attached && !found.boundary.writable) {
    return { kind: 'error', text: 'read-only' }
  }
  let buffer
  try {
    buffer = await readFile(found.target)
  } catch (error) {
    console.warn('[bpnd-ide] save read failed:', error)
    return { kind: 'error', text: 'write-failed' }
  }
  let decoded
  try {
    decoded = decodeFile(buffer)
  } catch {
    return { kind: 'error', text: 'not-text' }
  }
  const expected = typeof request?.expectedHash === 'string' ? request.expectedHash : ''
  if (request?.force !== true && textFingerprint(decoded.text) !== expected) {
    return { kind: 'error', text: 'conflict' }
  }
  const eol = detectEol(decoded.text)
  const bytes = encodeFile(applyEol(content, eol), decoded.encoding, decoded.bom)
  // Write beside the target and rename over it, so a crash never leaves a
  // half-written file. The temporary name is dot-prefixed and unique.
  const temporary = join(dirname(found.target), `.bpnd-${randomBytes(4).toString('hex')}.tmp`)
  try {
    await writeFile(temporary, bytes, { mode: found.info.mode })
    await rename(temporary, found.target)
  } catch (error) {
    try { await unlink(temporary) } catch { /* the temporary file may not exist */ }
    console.warn('[bpnd-ide] write failed:', error)
    return { kind: 'error', text: 'write-failed' }
  }
  return {
    kind: 'success',
    text: JSON.stringify({
      hash: textFingerprint(content),
      bytes: bytes.length,
      encoding: decoded.encoding,
      eol,
    }),
  }
}

/**
 * Move one file or folder into another folder inside the workspace.
 * @param ctx - host context carrying the Session store.
 * @param invocation - command invocation with the receiving Agent.
 * @param request - parsed JSON move operation.
 * @returns the command result rendered by the dispatching UI.
 */
async function moveEntry(ctx, invocation, request) {
  const path = typeof request?.path === 'string' ? request.path : ''
  const dir = typeof request?.dir === 'string' ? request.dir : ''
  const workspace = await workspaceOf(ctx, invocation)
  if (workspace === undefined) return { kind: 'error', text: 'no-workspace' }
  const sourceSplit = splitBoundary(workspace, path)
  const targetSplit = splitBoundary(workspace, dir)
  if (sourceSplit === undefined || targetSplit === undefined) {
    return { kind: 'error', text: 'invalid-path' }
  }
  if (relativeDirError(targetSplit.rel) !== undefined) return { kind: 'error', text: 'invalid-path' }
  if (!sameBoundary(sourceSplit.boundary, targetSplit.boundary)) {
    return { kind: 'error', text: 'cross-root' }
  }
  if (sourceSplit.boundary.attached && !sourceSplit.boundary.writable) {
    return { kind: 'error', text: 'read-only' }
  }
  const parts = relativePathParts(sourceSplit.rel)
  if (parts === undefined) return { kind: 'error', text: 'invalid-path' }
  const sourceParent = await resolveParent(sourceSplit.boundary.real, parts.dir)
  if (sourceParent === undefined || !insidePath(sourceParent, sourceSplit.boundary.real)) {
    return { kind: 'error', text: 'invalid-path' }
  }
  const source = join(sourceParent, parts.name)
  if (dirname(source) !== sourceParent) return { kind: 'error', text: 'invalid-path' }
  try {
    await lstat(source)
  } catch (error) {
    return { kind: 'error', text: error?.code === 'ENOENT' ? 'not-found' : 'move-failed' }
  }
  if (parts.dir === targetSplit.rel) return { kind: 'success', text: 'moved' }
  const targetParent = await resolveParent(targetSplit.boundary.real, targetSplit.rel)
  if (targetParent === undefined || !insidePath(targetParent, targetSplit.boundary.real)) {
    return { kind: 'error', text: 'invalid-path' }
  }
  // Refuse to move an entry into itself or below itself. The canonical source
  // also covers a symlinked folder, whose link path would otherwise look safe.
  let sourceCanonical
  try {
    sourceCanonical = await realpath(source)
  } catch {
    sourceCanonical = source
  }
  if (targetParent === sourceCanonical || targetParent.startsWith(`${sourceCanonical}${sep}`)) {
    return { kind: 'error', text: 'invalid-path' }
  }
  const destination = join(targetParent, parts.name)
  if (dirname(destination) !== targetParent) return { kind: 'error', text: 'invalid-path' }
  try {
    await lstat(destination)
    return { kind: 'error', text: 'exists' }
  } catch (error) {
    if (error?.code !== 'ENOENT') return { kind: 'error', text: 'move-failed' }
  }
  try {
    await rename(source, destination)
  } catch (error) {
    if (error?.code === 'EEXIST') return { kind: 'error', text: 'exists' }
    console.warn('[bpnd-ide] move failed:', error)
    return { kind: 'error', text: 'move-failed' }
  }
  return { kind: 'success', text: 'moved' }
}

/**
 * Copy one file, folder or symlink without following symlinks.
 * @param source - canonical source path.
 * @param destination - destination path that must not exist.
 * @param info - lstat result for the source.
 */
async function copyTree(source, destination, info) {
  if (info.isSymbolicLink()) {
    await symlink(await readlink(source), destination)
    return
  }
  if (info.isDirectory()) {
    await mkdir(destination)
    for (const name of await readdir(source)) {
      const child = join(source, name)
      await copyTree(child, join(destination, name), await lstat(child))
    }
    return
  }
  if (!info.isFile()) throw new Error('unsupported entry')
  await copyFile(source, destination, constants.COPYFILE_EXCL)
}

/** Remove one existing entry; symlinks are unlinked, directories recursively. */
async function removeEntry(target, info) {
  if (info.isSymbolicLink() || !info.isDirectory()) await unlink(target)
  else await rm(target, { recursive: true })
}

/** Trim a client-supplied localized "copy" label to a safe filename fragment. */
function sanitizeCopySuffix(value) {
  const cleaned = value.replace(/[\\/:*?"<>|\u0000-\u001f]/gu, '').trim().slice(0, 60)
  return cleaned === '' ? 'copy' : cleaned
}

/** Find a free " - <copy> N" (copy) or " (N)" (move) name for a collision. */
async function uniqueName(parent, name, mode, isDir, copySuffix) {
  const dot = isDir ? -1 : name.lastIndexOf('.')
  const stem = dot > 0 ? name.slice(0, dot) : name
  const ext = dot > 0 ? name.slice(dot) : ''
  for (let index = 1; index <= 1000; index += 1) {
    const candidate = mode === 'copy'
      ? `${stem} - ${copySuffix} ${index}${ext}`
      : `${stem} (${index + 1})${ext}`
    try {
      await lstat(join(parent, candidate))
    } catch (error) {
      if (error?.code === 'ENOENT') return candidate
      throw error
    }
  }
  return undefined
}

/**
 * Paste a copied or cut entry into a folder. The first attempt reports a
 * collision; the panel then retries with `onExists: 'rename'` or `'replace'`.
 * @param ctx - host context carrying the Session store.
 * @param invocation - command invocation with the receiving Agent.
 * @param request - parsed JSON paste operation.
 * @returns the command result; success text is the new workspace-relative path.
 */
async function pasteEntry(ctx, invocation, request) {
  const mode = request?.mode === 'cut' ? 'cut' : request?.mode === 'copy' ? 'copy' : undefined
  const path = typeof request?.path === 'string' ? request.path : ''
  const dir = typeof request?.dir === 'string' ? request.dir : ''
  const onExists = request?.onExists === 'replace' ? 'replace' : request?.onExists === 'rename' ? 'rename' : undefined
  const copySuffix = sanitizeCopySuffix(typeof request?.copySuffix === 'string' ? request.copySuffix : '')
  if (mode === undefined) return { kind: 'error', text: 'invalid-request' }
  const workspace = await workspaceOf(ctx, invocation)
  if (workspace === undefined) return { kind: 'error', text: 'no-workspace' }
  const sourceSplit = splitBoundary(workspace, path)
  const targetSplit = splitBoundary(workspace, dir)
  if (sourceSplit === undefined || targetSplit === undefined) {
    return { kind: 'error', text: 'invalid-path' }
  }
  if (relativeDirError(targetSplit.rel) !== undefined) return { kind: 'error', text: 'invalid-path' }
  if (!sameBoundary(sourceSplit.boundary, targetSplit.boundary)) {
    return { kind: 'error', text: 'cross-root' }
  }
  if (sourceSplit.boundary.attached && !sourceSplit.boundary.writable) {
    return { kind: 'error', text: 'read-only' }
  }
  const parts = relativePathParts(sourceSplit.rel)
  if (parts === undefined) return { kind: 'error', text: 'invalid-path' }
  const sourceParent = await resolveParent(sourceSplit.boundary.real, parts.dir)
  if (sourceParent === undefined || !insidePath(sourceParent, sourceSplit.boundary.real)) {
    return { kind: 'error', text: 'invalid-path' }
  }
  const source = join(sourceParent, parts.name)
  let sourceInfo
  try {
    sourceInfo = await lstat(source)
  } catch (error) {
    return { kind: 'error', text: error?.code === 'ENOENT' ? 'not-found' : 'paste-failed' }
  }
  if (parts.dir === targetSplit.rel) {
    if (mode === 'cut') return { kind: 'error', text: 'same-location' }
    // A copy into its own parent collides with the source; let the caller choose.
  }
  const targetParent = await resolveParent(targetSplit.boundary.real, targetSplit.rel)
  if (targetParent === undefined || !insidePath(targetParent, targetSplit.boundary.real)) {
    return { kind: 'error', text: 'invalid-path' }
  }
  let sourceCanonical
  try {
    sourceCanonical = await realpath(source)
  } catch {
    sourceCanonical = source
  }
  if (targetParent === sourceCanonical || targetParent.startsWith(`${sourceCanonical}${sep}`)) {
    return { kind: 'error', text: 'invalid-path' }
  }
  let name = parts.name
  let destination = join(targetParent, name)
  if (dirname(destination) !== targetParent) return { kind: 'error', text: 'invalid-path' }
  let destinationInfo
  try {
    destinationInfo = await lstat(destination)
  } catch (error) {
    if (error?.code !== 'ENOENT') return { kind: 'error', text: 'paste-failed' }
    destinationInfo = undefined
  }
  if (destinationInfo !== undefined) {
    if (onExists === 'replace') {
      if (source === destination) return { kind: 'error', text: 'exists' }
      let destinationCanonical
      try {
        destinationCanonical = await realpath(destination)
      } catch {
        destinationCanonical = destination
      }
      // Never delete a destination that contains the source.
      if (destinationCanonical === sourceCanonical || sourceCanonical.startsWith(`${destinationCanonical}${sep}`)) {
        return { kind: 'error', text: 'exists' }
      }
      try {
        await removeEntry(destination, destinationInfo)
      } catch (error) {
        console.warn('[bpnd-ide] replace failed:', error)
        return { kind: 'error', text: 'paste-failed' }
      }
    } else if (onExists === 'rename') {
      let candidate
      try {
        candidate = await uniqueName(targetParent, parts.name, mode, sourceInfo.isDirectory(), copySuffix)
      } catch (error) {
        console.warn('[bpnd-ide] free name search failed:', error)
        return { kind: 'error', text: 'paste-failed' }
      }
      if (candidate === undefined) return { kind: 'error', text: 'exists' }
      name = candidate
      destination = join(targetParent, name)
    } else {
      return { kind: 'error', text: 'exists' }
    }
  }
  try {
    if (mode === 'copy') await copyTree(source, destination, sourceInfo)
    else await rename(source, destination)
  } catch (error) {
    if (mode === 'copy') {
      try { await rm(destination, { recursive: true, force: true }) } catch { /* best effort */ }
    }
    if (error?.code === 'EXDEV') return { kind: 'error', text: 'cross-device' }
    console.warn('[bpnd-ide] paste failed:', error)
    return { kind: 'error', text: mode === 'copy' ? 'copy-failed' : 'move-failed' }
  }
  const relPath = targetSplit.rel === '' ? name : `${targetSplit.rel}/${name}`
  return {
    kind: 'success',
    text: targetSplit.boundary.attached ? join(targetSplit.boundary.base, relPath) : relPath,
  }
}

/**
 * Dispatch one MCP catalog or attachment action for the receiving Session.
 * @param invocation - command invocation carrying the receiving Agent id.
 * @param request - decoded panel action.
 * @returns a command result whose text is the JSON reply of the MCP controller.
 */
async function mcpAction(invocation, request) {
  if (mcpController === undefined) return { kind: 'error', text: 'mcp-unavailable' }
  const sessionId = typeof invocation?.agent?.id === 'string' ? invocation.agent.id : ''
  const reply = await mcpController.action(sessionId, request)
  return { kind: 'ok', text: JSON.stringify(reply) }
}

/**
 * Dispatch one JSON file action from the panel.
 * @param ctx - host context carrying the Session store.
 * @param invocation - command invocation with the receiving Agent and JSON input.
 * @returns the command result rendered by the dispatching UI.
 */
async function handleCommand(ctx, invocation) {
  let request
  try {
    request = JSON.parse(invocation.rawInput.trim())
  } catch {
    return { kind: 'error', text: 'invalid-request' }
  }
  if (request?.action === 'debug') return debugAction(request)
  if (request?.action === 'mcp') return mcpAction(invocation, request)
  if (request?.action === 'copy-scan') return copyScanAction(ctx, invocation, request)
  if (request?.action === 'copy-item') return copyItemAction(ctx, invocation, request)
  if (request?.action === 'roots') return rootsInfo(ctx, invocation)
  if (request?.action === 'ssh-binding') return sshBinding(ctx, invocation, request)
  if (request?.action === 'ui-state') return uiStateAction(ctx, invocation, request)
  if (request?.action === 'pick') return pickDirectory(ctx, invocation)
  if (request?.action === 'attach') return attachRoot(ctx, invocation, request)
  if (request?.action === 'roots-sync') return syncRoots(ctx, invocation, request)
  if (request?.action === 'list') return listDirectory(ctx, invocation, request)
  if (request?.action === 'delete') return deleteEntry(ctx, invocation, request)
  if (request?.action === 'rename') return renameEntry(ctx, invocation, request)
  if (request?.action === 'move') return moveEntry(ctx, invocation, request)
  if (request?.action === 'paste') return pasteEntry(ctx, invocation, request)
  if (request?.action === 'path') return pathEntry(ctx, invocation, request)
  if (request?.action === 'write') return writeEntry(ctx, invocation, request)
  return createEntry(ctx, invocation, request)
}


/**
 * User settings schema. Fields are volatile: the client writes them live
 * without restarting the plugin. Defaults apply until the user changes one.
 */
let schema
try {
  schema = (await import('@deepseek-ai/schemastery')).default
} catch (error) {
  console.warn('[bpnd-ide] settings schema unavailable; the panel will use browser storage', error)
}

/** Host-backed panel settings: the entry id is `bpnd-ide` in the profile. */
export const Config = schema === undefined ? undefined : schema.object({
  /** Panel zoom, 50%..200%, one decimal. */
  zoom: schema.number().min(0.5).max(2).default(1).volatile(),
  /** Workspace tree zoom, 50%..200%, one decimal. */
  treeZoom: schema.number().min(0.5).max(2).default(1).volatile(),
  /** Document content zoom, 50%..200%, one decimal. */
  contentZoom: schema.number().min(0.5).max(2).default(1).volatile(),
  /** Terminal text zoom, 50%..200%, one decimal. */
  terminalContentZoom: schema.number().min(0.5).max(2).default(1).volatile(),
  /** Agent command log text zoom, 50%..200%, one decimal. */
  agentContentZoom: schema.number().min(0.5).max(2).default(1).volatile(),
  /** Context and floating menu zoom, 50%..200%, one decimal. */
  menuZoom: schema.number().min(0.5).max(2).default(1).volatile(),
  /** Show dotfiles and dot-directories in the workspace tree. */
  showHidden: schema.boolean().default(false).volatile(),
  /** Icon theme of the workspace tree; the client validates the id. */
  iconTheme: schema.string().default('vscode').volatile(),
  /**
   * Opt-in diagnostic logging. Off by default; when enabled the Host writes
   * JSONL checkpoints to `~/.dsh/bpnd-ide/debug` with bounded rotation.
   */
  debug: schema.boolean().default(false).volatile(),
  /**
   * Version of the settings schema this config was written with. The client runs
   * ordered migrations from this value up to its own version, so a user who
   * skipped several releases is migrated in one pass.
   */
  schemaVersion: schema.number().default(0).volatile(),
  /**
   * Persisted panel workspace state as JSON: open documents, active tab and
   * their scroll positions, keyed by Session. The panel owns the shape.
   */
  state: schema.string().default('').volatile(),
  /**
   * Attached folders as JSON: `[{ id, alias, path, writable }]`. The panel keeps
   * the list; the host validates it and grants write access on every sync.
   */
  roots: schema.string().default('').volatile(),
})

/** Prompt text explaining the reference token grammar. */
const REFERENCE_SECTION = [
  'Tokens of the form `@path#L12-L20` name line ranges of that file.',
  'A `:c` suffix narrows that boundary to character c of the line (1-based, counting characters, inclusive);',
  'an omitted column means the start or the end of that line.',
  'The range always belongs to the file in the same token — never to another file or to the workspace.',
  'Read the file (or those lines), then use exactly those characters; do not assume the whole line is the target.',
  '`@"path with spaces"#L12:4-L14:2` quotes a path containing spaces.',
  'An SSH reference looks like `@ssh://<connectionId>/<path>` (the panel opens such documents as `ssh://…`): it names a file or folder inside an SSH session attached to this project, never a local path.',
  'The chat may show the same reference as a `dsh-resource://ssh/<connectionId>/<path>` address; both forms name the same remote file, and clicking the address opens it in BPND IDE.',
  'A bare `@ssh://<connectionId>` reference (no path after the slash) names the SSH connection itself, not a file: the user attached that server to the task.',
  'When such a connection reference is present, requests to install or configure something, check logs, or report system information apply to that server: run shell commands through the `bpnd_ssh` tool with `action: "exec"` and that connection id, and use its home (`~/`) for file actions unless a path is given.',
  'If a message names several connections, use the one the request refers to and ask when the target is ambiguous.',
  'Work with an SSH reference through the `bpnd_ssh` tool and its connection id: `list`, `read`, `hash`, `search`, `write`, `mkdir`, `rename`/`move`, `delete`, `copy`, `upload`, `download`, `exec`. Local file tools cannot see remote paths; only sessions attached to the project and connected in the panel exist for the agent.',
  'An attached-local-folder reference looks like `@ext/<alias>/<relative path>` (a trailing slash marks a folder; `@ext/<alias>/` is the attached root itself); it names a file or folder inside a local folder attached to this project, never a workspace-relative path. The BPND IDE root list gives every alias with its absolute path and read-only/read-write mode. Use local file tools with that absolute path, and read the referenced file or exact line range before acting. Never write, create, rename or delete under a read-only attached root; tell the user that the folder is read-only. A range `#L...` belongs to the file in the same token.',
  'A referenced range is exact file content, not a chat attachment only. When a message contains references and an edit verb, edit the target file on disk.',
  'Two references in a phrase such as "insert A instead of B", "replace B with A", "copy A to B" or Russian "вставь A вместо B", "замени B на A", "скопируй A в B" mean: A is the new exact text and B is the destination range. Read both ranges, replace B\'s characters with A\'s exact text, preserve the target encoding and line endings, and do not modify the source file unless asked.',
  'Default to a file edit, not typing into the chat composer or changing the sent message. Only use the chat draft when the user explicitly says "in the chat", "в чат" or "в сообщение".',
  'If the destination is missing or ambiguous, or a referenced range is only a partial word, ask where exactly to apply the edit instead of guessing.',
].join(' ')

/**
 * Contribute the reference section to every agent prompt and hide the
 * auto-generated settings form: the panel's own menu edits these settings.
 * @param ctx - host context owning the prompt registry and settings service.
 */
export function apply(ctx, config) {
  const stored = loadStoredRoots()
  rootsByWorkspace = new Map()
  pendingLegacyRoots = []
  if (stored === undefined) {
    // A profile from before the file store keeps one list in the settings form;
    // the first project that opens the panel claims it like an old roots.json.
    pendingLegacyRoots = parseRoots(config?.roots)
  } else {
    for (const [key, list] of Object.entries(stored.projects)) rootsByWorkspace.set(key, list)
    pendingLegacyRoots = stored.legacy
  }

  ctx.effect(() => {
    ctx.systemPrompt.section({
      name: 'bpnd-ide:references',
      order: 900,
      text: REFERENCE_SECTION,
    })
    ctx.systemPrompt.variable('bpnd_ide_roots', (context) => {
      const session = context?.session
      const cwd = typeof session?.header?.cwd === 'string' ? session.header.cwd : ''
      const list = rootsForWorkspacePath(cwd)
      const agentId = typeof session?.id === 'string'
        ? session.id
        : (typeof session?.header?.id === 'string' ? session.header.id : '')
      // The Session may have been cold when the panel first asked for its
      // roots. Its first assembled prompt is the moment its writable grants
      // can finally be registered against the now-live Session.
      if (session !== undefined && agentId !== '') {
        syncWritableGrants(ctx, { agent: { id: agentId } }, list, session)
      }
      return rootsPrompt(list)
    })
    ctx.systemPrompt.section({
      name: 'bpnd-ide:attached-roots',
      order: 901,
      text: '{{bpnd_ide_roots}}',
    })
  }, 'bpnd-ide: prompt sections')

  // Disabling, removing or reloading the plugin unloads this effect. SSH
  // clients belong to the Host process, so without this cleanup their sockets
  // would outlive the panel that shows them.
  ctx.effect(() => () => closeAllSshSessions(), 'bpnd-ide: close SSH sessions on unload')
  ctx.effect(() => {
    setDebugStatsProvider(sshDebugStats)
    return () => {
      setDebugStatsProvider(undefined)
      configureDebug(false)
    }
  }, 'bpnd-ide: opt-in debug logger')

  ctx.inject(['sandboxPolicy'], (child) => {
    sandboxPolicy = child.sandboxPolicy
    child.effect(() => () => {
      sandboxPolicy = undefined
      for (const grant of writableGrants.values()) {
        try { grant.dispose() } catch { /* the grant may already be gone */ }
      }
      writableGrants.clear()
    })
  })

  ctx.inject(['directoryPicker'], (child) => {
    directoryPicker = child.directoryPicker
    child.effect(() => () => { directoryPicker = undefined })
  })

  ctx.inject(['webServer'], (child) => {
    // Projects of panel SSH calls come from the calling session's cwd, exactly
    // like file actions, so a workspace path sent by the browser is never
    // trusted to pick another project.
    const sshHostHandler = createSshHost(bridgeToken, async (sessionId) => {
      const found = await workspaceOf(commandCtx ?? ctx, { agent: { id: sessionId } })
      return found?.baseReal ?? ''
    })
    child.effect(() => child.webServer.register({
      kind: 'exact',
      path: '/bpnd-ide',
      handler: bridgeHandler(() => commandCtx ?? ctx),
    }), 'bpnd-ide: silent UI bridge')
    child.effect(() => child.webServer.register({
      kind: 'prefix',
      path: '/bpnd-ide/ssh',
      handler: sshHostHandler,
    }), 'bpnd-ide: ssh bridge')
  })

  ctx.inject(['settings'], (child) => {
    child.effect(() => child.settings.configure({ auto: false }, ctx.fiber))
  })

  // The panel calls this command with a JSON payload for file actions, reads
  // and saves included. It is a normal slash command, so a user can also run it
  // by hand. It stays as the fallback for deployments without the HTTP bridge.
  let commandCtx
  ctx.inject(['commands', 'sessions'], (child) => {
    commandCtx = child
    child.effect(() => child.commands.register({
      name: CREATE_COMMAND,
      description: 'BPND IDE: workspace file actions (create, edit, move, delete)',
      recordInput: false,
      handler: (invocation) => handleCommand(child, invocation),
    }), 'bpnd-ide: create command')
  })

  // The model-facing entry point of the same SSH layer. It registers through
  // `ctx.tools`, so the Agent sees `bpnd_ssh` in its tool list and the tool
  // runs Host-side against sessions attached to the Session's workspace.
  ctx.inject(['tools', 'sessions'], (child) => {
    child.effect(() => child.tools.register(createSshTool(child)), 'bpnd-ide: agent ssh tool')
  })

  // MCP is deliberately per-chat: the catalog is profile-wide, but every
  // attached server is mounted on the receiving Agent's own scoped context.
  // Its tools, instructions and connection disappear with that chat.
  ctx.inject(['agents', 'tools', 'credentials'], (child) => {
    const controller = createMcpController(child)
    mcpController = controller
    child.effect(() => {
      const offCreated = child.on('agent/created', ({ agent }) => { controller.ensureAgent(agent) })
      const offDisposed = child.on('agent/disposed', ({ agent }) => { controller.forgetAgent(agent) })
      for (const agent of child.agents.list()) controller.ensureAgent(agent)
      return async () => {
        offCreated?.()
        offDisposed?.()
        if (mcpController === controller) mcpController = undefined
        await controller.dispose()
      }
    }, 'bpnd-ide: MCP catalog and per-chat attachments')
  })
}

/**
 * Command handlers exported for the local probe tests; not part of the plugin
 * contract and not read by the loader.
 */
export const __internals = {
  attachRoot,
  handleCommand,
  listDirectory,
  rootsInfo,
  syncRoots,
  sshBinding,
  uiState: uiStateAction,
  debugAction,
}
