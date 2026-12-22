/**
 * SSH host half of dsh-bpnd-ide.
 *
 * One connection profile = one SSH session. Profiles live in
 * `<DSH_HOME>\bpnd-ide\ssh`; per-profile private keys and the accepted host key
 * live beside `connections.json`. Passwords and passphrases are never stored.
 *
 * The client talks to this module through `POST /bpnd-ide/ssh` with the same
 * per-process token the IDE bridge uses; see `index.js`.
 */
import { createRequire } from 'node:module'
import { createHash, randomUUID } from 'node:crypto'
import { appendFile, chmod, lstat, mkdir, readFile, readdir, realpath, rm, stat, writeFile, rename } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { redactCommandText, redactOutputText } from './secret-redaction.js'
import { debugEnabled, debugError, debugLog } from './debug-log.js'

// Load ssh2 through the CommonJS loader rooted at this package: some DSH host
// setups (observed on Mint with DSH 0.3.0-rc.2) expose the CJS module to an
// ESM default import in a shape without Client, which surfaced as
// "Client is not a constructor" at connect time.
const requireFromHere = createRequire(import.meta.url)
const ssh2 = requireFromHere('ssh2')
const Client = ssh2 && typeof ssh2.Client === 'function' ? ssh2.Client : ssh2?.default?.Client
const utils = ssh2 && ssh2.utils !== undefined ? ssh2.utils : ssh2?.default?.utils
if (typeof Client !== 'function') {
  throw new Error('[bpnd-ide] ssh2 did not provide a Client constructor; check the plugin dependencies')
}

const DSH_HOME = process.env.DSH_HOME || join(homedir(), '.dsh')
const ROOT = join(DSH_HOME, 'bpnd-ide', 'ssh')
const CONNECTIONS = join(ROOT, 'connections.json')
const CONSENT = join(ROOT, 'consent.json')
const README = join(ROOT, 'README.txt')
const CONSENT_VERSION = 2
const CONSENT_PROFILE_LIMIT = 16
/** Version 2 stores an attachment list instead of one exclusive workspace. */
const CONNECTIONS_VERSION = 2
const OWN_PACKAGE = fileURLToPath(new URL('../package.json', import.meta.url))
const ID_RE = /^[A-Za-z0-9_-]{1,64}$/u
const MAX_BODY = 4 * 1024 * 1024
const LOOPBACK = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1'])
const README_TEXT = [
  'SSH connections of the BPND IDE plugin.',
  '',
  'This folder stores connection profiles and, for key authentication, a copy',
  'of each private key. Anyone who can read this folder can use those keys.',
  '',
  'The plugin does not delete this folder when the plugin itself is removed.',
  'To remove all access, delete every connection in BPND IDE (SSH sessions)',
  'or delete this whole folder.',
  '',
].join('\r\n')

/** id -> live connection record */
const records = new Map()
const terminals = new Map()
const TERMINAL_LIMIT = 1024 * 1024
const TERMINAL_MAX = 8

/** Every open or opening ssh2 Client; closed when the plugin unloads. */
const liveClients = new Set()

/**
 * Close every SSH client and forget the live records.
 *
 * The plugin calls this from its unload effect, so disabling, removing or
 * reloading the plugin terminates its SSH sessions instead of leaving the
 * sockets owned by a host process that no longer shows them.
 */
export function closeAllSshSessions() {
  cancelPendingSudo(undefined, 'cancelled', 'Плагин выгружен')
  for (const terminal of terminals.values()) {
    try { terminal.stream.close() } catch { /* already closed */ }
  }
  terminals.clear()
  for (const client of liveClients) {
    try { client.end() } catch { /* already closed */ }
  }
  liveClients.clear()
  for (const record of records.values()) {
    clearReconnect(record)
    record.manual = true
    record.client = undefined
    record.state = 'idle'
    record.message = ''
    record.reason = ''
  }
  records.clear()
}

function recordFor(id) {
  let record = records.get(id)
  if (record === undefined) {
    record = {
      id,
      client: undefined,
      state: 'idle',
      message: '',
      reason: '',
      fingerprint: '',
      pendingFingerprint: '',
      /** Authentication kind of the profile, for the reconnect decision. */
      auth: '',
      manual: false,
      attempts: 0,
      attemptId: 0,
      attemptClient: undefined,
      reconnectTimer: undefined,
    }
    records.set(id, record)
  }
  return record
}

function validId(id) {
  return typeof id === 'string' && ID_RE.test(id)
}

/** Compare connection titles case-insensitively and with collapsed spaces. */
function titleKey(value) {
  return String(value).normalize('NFC').trim().replace(/\s+/gu, ' ').toLowerCase()
}

function profileDir(id) {
  return join(ROOT, id)
}

function keyPath(id) {
  return join(profileDir(id), 'id_ed25519')
}

function pubPath(id) {
  return join(profileDir(id), 'id_ed25519.pub')
}

function hostKeyPath(id) {
  return join(profileDir(id), 'hostkey.txt')
}

function fingerprint(key) {
  return 'SHA256:' + createHash('sha256').update(key).digest('base64').replace(/=+$/u, '')
}

function friendlyError(error) {
  const message = error && typeof error.message === 'string' ? error.message : String(error)
  if (/no passphrase given|bad passphrase|integrity check failed|encrypted (?:openssh |ppk )?private key/i.test(message)) {
    return { code: 'passphrase', message: 'Неверная парольная фраза ключа' }
  }
  if (/authentication/i.test(message) || (error && error.level === 'client-authentication')) {
    return { code: 'auth', message: 'Неверный логин, пароль или ключ' }
  }
  if (/verification failed|host key/i.test(message)) {
    return { code: 'hostkey', message: 'Отпечаток сервера не подтверждён' }
  }
  if (/ECONNREFUSED/i.test(message)) {
    return { code: 'refused', message: 'Сервер отказал в подключении (порт закрыт?)' }
  }
  if (/ENOTFOUND|EAI_AGAIN/i.test(message)) {
    return { code: 'dns', message: 'Хост не найден' }
  }
  if (/ETIMEDOUT|timed out/i.test(message)) {
    return { code: 'timeout', message: 'Истекло время ожидания' }
  }
  return { code: 'unknown', message }
}

async function ensureRoot() {
  await mkdir(ROOT, { recursive: true, mode: 0o700 })
  try {
    const info = await stat(README)
    if (!info.isFile()) throw new Error('not a file')
  } catch {
    await writeFile(README, README_TEXT, { mode: 0o600 })
  }
}

async function readJson(path, fallback) {
  try {
    return JSON.parse(await readFile(path, 'utf8'))
  } catch {
    return fallback
  }
}

function sanitizeConnection(value) {
  if (value === null || typeof value !== 'object') return undefined
  const host = typeof value.host === 'string' ? value.host.trim() : ''
  const user = typeof value.user === 'string' ? value.user.trim() : ''
  if (host === '' || user === '') return undefined
  if (/\s/u.test(host)) return undefined
  const port = Number.isInteger(value.port) && value.port > 0 && value.port < 65536 ? value.port : 22
  const auth = value.auth === 'key' ? 'key' : 'password'
  const id = typeof value.id === 'string' && validId(value.id) ? value.id : ''
  if (id === '') return undefined
  return {
    id,
    title: typeof value.title === 'string' && value.title.trim() !== '' ? value.title.trim().slice(0, 120) : host,
    host: host.slice(0, 255),
    port,
    user: user.slice(0, 255),
    auth,
    encrypted: value.encrypted === true,
    attachments: sanitizeAttachments(value),
    createdAt: typeof value.createdAt === 'string' ? value.createdAt : '',
    updatedAt: typeof value.updatedAt === 'string' ? value.updatedAt : '',
  }
}

/**
 * One connection may belong to many workspaces. Version 1 stored one
 * `attachedWorkspace`; it is read as the first entry and disappears on the next
 * save. Only the host-managed profile list authorizes a project binding.
 */
function sanitizeAttachments(value) {
  const attachments = []
  const seen = new Set()
  const add = (workspace, attachedAt) => {
    if (typeof workspace !== 'string' || workspace.trim() === '') return
    const key = workspaceKey(workspace)
    if (key === '' || seen.has(key)) return
    seen.add(key)
    attachments.push({
      workspace,
      attachedAt: typeof attachedAt === 'string' ? attachedAt : '',
    })
  }
  if (Array.isArray(value?.attachments)) {
    for (const item of value.attachments) {
      if (item === null || typeof item !== 'object') continue
      add(item.workspace, item.attachedAt)
    }
  }
  add(value?.attachedWorkspace, value?.attachedAt)
  return attachments
}

async function loadConnections() {
  const doc = await readJson(CONNECTIONS, { version: CONNECTIONS_VERSION, connections: [] })
  const list = Array.isArray(doc?.connections) ? doc.connections : []
  return {
    version: CONNECTIONS_VERSION,
    connections: list.map(sanitizeConnection).filter(Boolean).slice(0, 200),
  }
}

async function saveConnections(doc) {
  await ensureRoot()
  const temporary = CONNECTIONS + '.' + randomUUID().slice(0, 8) + '.tmp'
  await writeFile(temporary, JSON.stringify({
    version: CONNECTIONS_VERSION,
    connections: Array.isArray(doc?.connections) ? doc.connections : [],
  }, null, 2) + '\n', 'utf8')
  await rename(temporary, CONNECTIONS)
}

/**
 * Serialize read-modify-write operations on connections.json inside this Host
 * process. Attaching the same connection from two workspaces at once must not
 * lose either workspace.
 */
let connectionsLock = Promise.resolve()
function withConnectionsLock(task) {
  const run = connectionsLock.then(task, task)
  connectionsLock = run.then(() => undefined, () => undefined)
  return run
}

/** The attachment record of one connection for a canonical workspace. */
function attachmentOf(connection, workspace) {
  if (connection === null || connection === undefined || typeof workspace !== 'string' || workspace === '') {
    return undefined
  }
  return connection.attachments.find((item) => sameWorkspace(item.workspace, workspace))
}

/** Whether this host-managed connection profile authorizes the workspace. */
export function isConnectionAttachedToWorkspace(connection, workspace) {
  return attachmentOf(connection, workspace) !== undefined
}

export function sameWorkspace(left, right) {
  const a = String(left).replace(/\\/gu, '/').replace(/\/+$/u, '')
  const b = String(right).replace(/\\/gu, '/').replace(/\/+$/u, '')
  return process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b
}

/**
 * Normalized key for per-project SSH state (command logs, terminals). Mirrors
 * `sameWorkspace`, so `A\b` and `a/b` land in one bucket on Windows.
 */
function workspaceKey(value) {
  if (typeof value !== 'string') return ''
  const text = value.replace(/\\/gu, '/').replace(/\/+$/u, '')
  if (text === '') return ''
  return process.platform === 'win32' ? text.toLowerCase() : text
}

/**
 * Canonical project path from a panel request; '' when the request carries no
 * project. The panel sends its Session cwd, which may be a symlink, while
 * bindings and log entries hold canonical paths; canonicalize the same way so
 * both sides compare equal.
 */
async function canonicalWorkspace(value) {
  if (typeof value !== 'string' || value.trim() === '') return ''
  const base = resolve(value)
  try {
    return await realpath(base)
  } catch {
    return base
  }
}

/**
 * Project gate for every connection-scoped action of the panel: the connection
 * must be attached to the requesting project right now. A connection may also
 * be attached to other projects; only this pair grants access. Returns the
 * canonical workspace on success, or a fail-closed error result.
 */
async function checkAttached(id, rawWorkspace) {
  const workspace = await canonicalWorkspace(rawWorkspace)
  if (workspace === '') {
    return { ok: false, code: 'workspace-required', message: 'Не указан проект' }
  }
  const connection = await getConnection(id)
  if (connection === undefined) {
    return { ok: false, code: 'not-found', message: 'SSH-подключение не найдено' }
  }
  if (connection.attachments.length === 0) {
    return { ok: false, code: 'not-attached', message: 'SSH-сессия не привязана к этому проекту' }
  }
  if (!isConnectionAttachedToWorkspace(connection, workspace)) {
    return { ok: false, code: 'attached-elsewhere', message: 'SSH-сессия привязана к другому проекту' }
  }
  return { ok: true, workspace }
}

/** Read one connection profile without exposing secrets. */
export async function getConnection(id) {
  if (!validId(id)) return undefined
  const doc = await loadConnections()
  return doc.connections.find((item) => item.id === id)
}

/** Attach one connection to a workspace without touching its other projects. */
export async function bindConnectionToWorkspace(id, workspace) {
  if (!validId(id)) return { ok: false, error: 'invalid' }
  const target = await canonicalWorkspace(workspace)
  if (target === '') return { ok: false, error: 'invalid' }
  return await withConnectionsLock(async () => {
    const doc = await loadConnections()
    const connection = doc.connections.find((item) => item.id === id)
    if (connection === undefined) return { ok: false, error: 'not-found' }
    const now = new Date().toISOString()
    const existing = attachmentOf(connection, target)
    const added = existing === undefined
    if (existing === undefined) connection.attachments.push({ workspace: target, attachedAt: now })
    else existing.attachedAt = now
    connection.updatedAt = now
    await saveConnections(doc)
    return { ok: true, added, attachedAt: now, connection }
  })
}

/** Release a connection from one workspace; other workspaces are left alone. */
export async function unbindConnectionFromWorkspace(id, workspace) {
  if (!validId(id)) return { ok: false, error: 'invalid' }
  const target = await canonicalWorkspace(workspace)
  if (target === '') return { ok: false, error: 'invalid' }
  debugLog('ssh.detach.begin', { connectionId: id, workspace: target })
  const removed = await withConnectionsLock(async () => {
    const lockAt = performance.now()
    const doc = await loadConnections()
    const connection = doc.connections.find((item) => item.id === id)
    if (connection === undefined) {
      debugLog('ssh.detach.noop', { connectionId: id, reason: 'not-found', lockWaitMs: Math.round(performance.now() - lockAt) })
      return false
    }
    const before = connection.attachments.length
    connection.attachments = connection.attachments.filter((item) => !sameWorkspace(item.workspace, target))
    if (connection.attachments.length === before) {
      debugLog('ssh.detach.noop', { connectionId: id, reason: 'not-attached-here', attachments: before })
      return false
    }
    connection.updatedAt = new Date().toISOString()
    debugLog('ssh.detach.persist.start', {
      connectionId: id, attachmentsBefore: before, attachmentsAfter: connection.attachments.length,
      lockWaitMs: Math.round(performance.now() - lockAt),
    })
    await saveConnections(doc)
    debugLog('ssh.detach.persist.end', { connectionId: id, updatedAt: connection.updatedAt })
    // Only this project's shells and sudo prompts leave. Other workspaces keep
    // using the same live SSH client and their own channels.
    const terminalsClosed = closeTerminalsOf(id, target)
    const sudoCancelled = cancelPendingSudo(id, 'not-attached', 'SSH-сессия откреплена от проекта', target)
    debugLog('ssh.detach.complete', {
      connectionId: id, attachmentsAfter: connection.attachments.length, terminalsClosed, sudoCancelled,
      terminalsRemaining: terminals.size, lockMs: Math.round(performance.now() - lockAt),
    })
    return true
  })
  debugLog('ssh.detach.return', { connectionId: id, removed, terminalCount: terminals.size })
  return { ok: true, removed }
}

/** Detach every connection from one workspace, leaving other projects alone. */
export async function unbindWorkspaceFromConnections(workspace) {
  const target = await canonicalWorkspace(workspace)
  if (target === '') return { ok: false, error: 'invalid' }
  debugLog('ssh.detach-all.begin', { workspace: target })
  const ids = await withConnectionsLock(async () => {
    const doc = await loadConnections()
    const changed = []
    const now = new Date().toISOString()
    for (const connection of doc.connections) {
      const before = connection.attachments.length
      connection.attachments = connection.attachments.filter((item) => !sameWorkspace(item.workspace, target))
      if (connection.attachments.length === before) continue
      connection.updatedAt = now
      changed.push(connection.id)
    }
    if (changed.length > 0) {
      await saveConnections(doc)
      let terminalsClosed = 0
      let sudoCancelled = 0
      for (const id of changed) {
        terminalsClosed += closeTerminalsOf(id, target)
        sudoCancelled += cancelPendingSudo(id, 'not-attached', 'SSH-сессия откреплена от проекта', target)
      }
      debugLog('ssh.detach-all.persist-complete', { connections: changed.length, terminalsClosed, sudoCancelled })
    }
    return changed
  })
  debugLog('ssh.detach-all.return', { connectionIds: ids.length })
  return { ok: true, connectionIds: ids }
}

async function hasKey(id) {
  try {
    return (await stat(keyPath(id))).isFile()
  } catch {
    return false
  }
}

async function readPublicKey(id) {
  try {
    return (await readFile(pubPath(id), 'utf8')).trim()
  } catch {
    return ''
  }
}

async function readHostKey(id) {
  try {
    return (await readFile(hostKeyPath(id), 'utf8')).trim()
  } catch {
    return ''
  }
}

async function writeKeyFiles(id, privateKey, publicKey) {
  await mkdir(profileDir(id), { recursive: true, mode: 0o700 })
  await writeFile(keyPath(id), privateKey, { mode: 0o600 })
  if (publicKey !== '') await writeFile(pubPath(id), publicKey + '\n', { mode: 0o600 })
  else await rm(pubPath(id), { force: true })
  try { await chmod(keyPath(id), 0o600) } catch { /* Windows ACL is inherited */ }
  try { await chmod(pubPath(id), 0o600) } catch { /* Windows ACL is inherited */ }
}

function publicKeyLine(parsed, comment) {
  try {
    const type = typeof parsed.type === 'string' ? parsed.type : ''
    const blob = parsed.getPublicSSH()
    if (type === '' || !Buffer.isBuffer(blob)) return ''
    return type + ' ' + blob.toString('base64') + (comment ? ' ' + comment : '')
  } catch {
    return ''
  }
}

/** Split one OpenSSH public key line into its key type, base64 blob and comment. */
function splitPublicKey(text) {
  const line = String(text ?? '').split(/\r?\n/u).map((item) => item.trim()).find((item) => item !== '') ?? ''
  const match = /^(\S+)\s+([A-Za-z0-9+/=]+)(?:\s+(.*))?$/u.exec(line)
  if (match === null || !/^(?:ssh-|ecdsa-|sk-)/u.test(match[1])) return undefined
  return {
    type: match[1],
    blob: match[2],
    comment: typeof match[3] === 'string' ? match[3] : '',
  }
}

/**
 * Whether authorized_keys already lists this key. Matching ignores options,
 * comments and line endings but compares the whole key type and blob, so other
 * keys in the file are never mistaken for ours.
 */
function authorizedKeysContains(content, pub) {
  const escape = (value) => String(value).replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')
  const pattern = new RegExp('(?:^|\\s)' + escape(pub.type) + '\\s+' + escape(pub.blob) + '(?=\\s|$)', 'u')
  return String(content).split(/\r?\n/u).some((line) => {
    const trimmed = line.trim()
    return trimmed !== '' && !trimmed.startsWith('#') && pattern.test(trimmed)
  })
}

/** Only the bytes to append for one key line; existing content is untouched. */
function authorizedKeyAddition(content, line) {
  const clean = String(line).replace(/[\r\n\u0000-\u001f]/gu, ' ').trim()
  if (clean === '') return ''
  if (content === '') return clean + '\n'
  if (content.endsWith('\n')) return clean + '\n'
  return '\n' + clean + '\n'
}

/** Append one key line without touching any existing line or key. */
function appendAuthorizedKey(content, line) {
  return content + authorizedKeyAddition(content, line)
}

/** The full authorized_keys line for our key, with a safe comment. */
function publicKeyEntry(pub, connection) {
  const fallback = connection.user + '@' + connection.host
  const comment = (pub.comment || fallback).replace(/[\r\n\u0000-\u001f]/gu, ' ').trim().slice(0, 120)
  return pub.type + ' ' + pub.blob + (comment === '' ? '' : ' ' + comment)
}

/**
 * Public key of a key-auth profile. Deriving it from the private key and the
 * passphrase typed for this connect is authoritative and also avoids installing
 * a stale .pub after an imported key was replaced. A saved .pub is the fallback
 * when the key is encrypted and no passphrase is at hand.
 */
async function connectionPublicKey(connection, passphrase) {
  let privateKey = ''
  try {
    privateKey = await readFile(keyPath(connection.id), 'utf8')
  } catch {
    privateKey = ''
  }
  if (privateKey !== '') {
    let parsed
    try {
      parsed = utils.parseKey(privateKey, passphrase === '' ? undefined : passphrase)
    } catch {
      parsed = undefined
    }
    if (parsed !== undefined && parsed !== null && !(parsed instanceof Error)) {
      const derived = splitPublicKey(publicKeyLine(parsed, ''))
      if (derived !== undefined) return derived
    }
  }
  return splitPublicKey(await readPublicKey(connection.id))
}

async function generateKey(id, connection, body) {
  const passphrase = typeof body.passphrase === 'string' ? body.passphrase : ''
  if (body.replace !== true && await hasKey(id)) {
    return { ok: false, error: 'key-exists', message: 'Ключ уже существует' }
  }
  const comment = connection.user + '@' + connection.host
  const options = { format: 'new', comment }
  if (passphrase !== '') {
    options.passphrase = passphrase
    options.cipher = 'aes256-ctr'
  }
  let pair
  try {
    pair = utils.generateKeyPairSync('ed25519', options)
  } catch (error) {
    return { ok: false, error: 'keygen-failed', message: String(error && error.message ? error.message : error) }
  }
  if (!pair || typeof pair.private !== 'string' || typeof pair.public !== 'string') {
    return { ok: false, error: 'keygen-failed', message: 'Не удалось сгенерировать ключ' }
  }
  await writeKeyFiles(id, pair.private + '\n', pair.public)
  return { ok: true, publicKey: pair.public, encrypted: passphrase !== '' }
}

async function importKey(id, connection, body) {
  const content = typeof body.content === 'string' ? body.content : ''
  if (content === '' || content.length > MAX_BODY) {
    return { ok: false, error: 'invalid', message: 'Пустой или слишком большой ключ' }
  }
  if (!/-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/u.test(content)) {
    return { ok: false, error: 'invalid', message: 'Это не похоже на приватный SSH-ключ' }
  }
  if (body.replace !== true && await hasKey(id)) {
    return { ok: false, error: 'key-exists', message: 'Ключ уже существует' }
  }
  const passphrase = typeof body.passphrase === 'string' ? body.passphrase : ''
  let publicKey = ''
  let encrypted = passphrase !== ''
  try {
    const parsed = utils.parseKey(content, passphrase === '' ? undefined : passphrase)
    if (parsed instanceof Error) {
      encrypted = true
    } else {
      publicKey = publicKeyLine(parsed, connection.user + '@' + connection.host)
    }
  } catch {
    encrypted = true
  }
  await writeKeyFiles(id, content.endsWith('\n') ? content : content + '\n', publicKey)
  return { ok: true, publicKey, encrypted }
}

async function publicConnection(connection, workspace = '') {
  const record = records.get(connection.id)
  const attachment = attachmentOf(connection, workspace)
  return {
    id: connection.id,
    title: connection.title,
    host: connection.host,
    port: connection.port,
    user: connection.user,
    auth: connection.auth,
    encrypted: connection.encrypted === true,
    hasKey: await hasKey(connection.id),
    publicKey: await readPublicKey(connection.id),
    attachedHere: attachment !== undefined,
    attachedCount: connection.attachments.length,
    attachedAt: attachment?.attachedAt ?? '',
    state: record ? record.state : 'idle',
    message: record ? record.message : '',
    reason: record ? record.reason : '',
  }
}

/**
 * One connection attempt: builds a client and resolves on ready or the first
 * failure. Used by a first connect and by every reconnect attempt.
 */
async function attemptSession(record, connection, credentials = {}, makeClient = () => new Client()) {
  const id = record.id
  record.auth = connection.auth
  record.attemptId = (Number.isInteger(record.attemptId) ? record.attemptId : 0) + 1
  const attemptId = record.attemptId
  const current = () => record.attemptId === attemptId && record.manual !== true
  const cancelled = () => ({
    ok: false,
    error: 'cancelled',
    reason: 'cancelled',
    message: 'Соединение отменено',
    attemptId,
  })
  let privateKey
  if (connection.auth === 'key') {
    try {
      privateKey = await readFile(keyPath(id), 'utf8')
    } catch {
      if (current()) {
        record.state = 'error'
        record.message = 'Ключ не выбран'
        record.reason = 'key-missing'
      }
      return { ok: false, error: 'key-missing', reason: 'key-missing', message: 'Сначала добавьте ключ к подключению', attemptId }
    }
  }

  const stored = await readHostKey(id)
  if (!current()) return cancelled()
  const client = makeClient()
  liveClients.add(client)
  record.attemptClient = client
  const password = typeof credentials.password === 'string' ? credentials.password : ''
  const passphrase = typeof credentials.passphrase === 'string' ? credentials.passphrase : ''
  const config = {
    host: connection.host,
    port: connection.port,
    username: connection.user,
    readyTimeout: 20000,
    keepaliveInterval: 15000,
    keepaliveCountMax: 3,
    tryKeyboard: connection.auth === 'password',
    hostVerifier: (key, verify) => {
      const value = fingerprint(key)
      record.fingerprint = value
      record.pendingFingerprint = value
      const accepted = stored !== '' && stored === value
      if (!accepted) record.state = 'hostkey'
      if (typeof verify === 'function') verify(accepted)
      return accepted
    },
  }
  if (connection.auth === 'key') {
    config.privateKey = privateKey
    if (passphrase !== '') config.passphrase = passphrase
  } else {
    config.password = password
  }

  return await new Promise((resolve) => {
    let settled = false
    const finish = (value) => {
      if (record.attemptClient === client) record.attemptClient = undefined
      if (settled) return
      settled = true
      resolve({ ...value, attemptId })
    }
    client.on('keyboard-interactive', (name, instructions, lang, prompts, finishPrompt) => {
      finishPrompt(prompts.map(() => password))
    })
    client.on('ready', () => {
      if (!current()) {
        try { client.end() } catch { /* already closed */ }
        finish(cancelled())
        return
      }
      record.client = client
      record.state = 'connected'
      record.message = ''
      record.reason = ''
      finish({ ok: true, state: 'connected' })
    })
    client.on('error', (error) => {
      // A failed attempt can emit another error while its socket is winding
      // down; only the established client's errors remain relevant after the
      // attempt promise has settled.
      if (settled && record.client !== client) return
      if (!current()) {
        try { client.end() } catch { /* already closed */ }
        finish(cancelled())
        return
      }
      if (record.state === 'hostkey') {
        record.message = 'hostkey'
        record.reason = 'hostkey'
        finish({
          ok: false,
          error: 'hostkey',
          reason: 'hostkey',
          needsHostKey: true,
          fingerprint: record.pendingFingerprint,
          storedFingerprint: stored,
        })
      } else {
        const friendly = friendlyError(error)
        record.state = 'error'
        record.reason = friendly.code
        record.message = friendly.message
        finish({ ok: false, error: 'connect-failed', reason: friendly.code, message: friendly.message })
      }
      try { client.end() } catch { /* already closed */ }
    })
    client.on('close', () => {
      liveClients.delete(client)
      if (record.attemptClient === client) record.attemptClient = undefined
      if (record.client === client) {
        cancelPendingSudo(record.id, 'not-connected', 'SSH-сессия закрыта')
        closeTerminalsOf(record.id)
        record.client = undefined
        if (record.manual) {
          record.state = 'idle'
          record.message = ''
          record.reason = ''
          return
        }
        if (record.auth === 'key') {
          scheduleReconnect(record)
          return
        }
        // A password session cannot reconnect without asking the user again.
        record.state = 'auth-required'
        record.reason = 'auth-required'
        record.message = 'Требуется повторный вход'
        return
      }
      // An attempt that closed before becoming a session (including a manual
      // disconnect) must still resolve its promise, but a cancelled attempt
      // must never surface as an error or schedule another reconnect.
      if (!settled) {
        if (current()) {
          record.state = 'error'
          record.reason = 'closed'
          record.message = 'Соединение закрыто'
          finish({ ok: false, error: 'connect-failed', reason: 'closed', message: 'Соединение закрыто' })
        } else {
          finish(cancelled())
        }
      }
    })
    try {
      client.connect(config)
    } catch (error) {
      liveClients.delete(client)
      if (record.attemptClient === client) record.attemptClient = undefined
      try { client.end() } catch { /* never opened */ }
      if (!current()) {
        finish(cancelled())
        return
      }
      const friendly = friendlyError(error)
      record.state = 'error'
      record.reason = friendly.code
      record.message = friendly.message
      finish({ ok: false, error: 'connect-failed', reason: friendly.code, message: friendly.message })
    }
  })
}

/** Cancel a pending reconnect timer. */
function clearReconnect(record) {
  if (record.reconnectTimer !== undefined) {
    clearTimeout(record.reconnectTimer)
    record.reconnectTimer = undefined
  }
}

/**
 * Retry an unexpectedly closed key session with a growing pause. Password
 * sessions never end up here: they wait for the user to enter the password.
 */
function scheduleReconnect(record) {
  if (record.auth !== 'key' || record.manual) return
  clearReconnect(record)
  if (record.attempts >= 5) {
    record.state = 'error'
    record.reason = 'reconnect-failed'
    record.message = 'Не удалось переподключиться'
    return
  }
  record.state = 'reconnecting'
  record.message = ''
  record.reason = ''
  const delay = Math.min(15000, 1000 * 2 ** record.attempts)
  record.attempts += 1
  record.reconnectTimer = setTimeout(async () => {
    record.reconnectTimer = undefined
    if (record.manual || record.auth !== 'key') return
    if (record.state !== 'reconnecting') return
    let connection
    try {
      const doc = await loadConnections()
      connection = doc.connections.find((item) => item.id === record.id)
    } catch {
      connection = undefined
    }
    if (record.manual || record.state !== 'reconnecting') return
    if (connection === undefined) {
      record.state = 'idle'
      return
    }
    let result
    try {
      result = await attemptSession(record, connection, {})
    } catch {
      // the next attempt reports the failure
      result = undefined
    }
    if (record.manual) return
    if (result !== undefined && result.attemptId !== record.attemptId) return
    if (record.state !== 'reconnecting' && record.state !== 'error') return
    if (result !== undefined && result.ok) {
      record.attempts = 0
      return
    }
    if (result !== undefined && result.reason === 'hostkey') {
      record.state = 'error'
      record.reason = 'hostkey'
      record.message = 'hostkey'
      return
    }
    scheduleReconnect(record)
  }, delay)
}

/** Save a successfully used login without overwriting concurrent attachments. */
async function persistLogin(id, login) {
  try {
    await withConnectionsLock(async () => {
      const latest = await loadConnections()
      const connection = latest.connections.find((item) => item.id === id)
      if (connection === undefined || connection.user === login) return
      connection.user = login
      connection.updatedAt = new Date().toISOString()
      await saveConnections(latest)
    })
  } catch (error) {
    console.warn('[bpnd-ide] could not save the SSH login', error)
  }
}

async function connect(id, body) {
  const doc = await loadConnections()
  const connection = doc.connections.find((item) => item.id === id)
  if (connection === undefined) {
    return { ok: false, error: 'not-found', message: 'Подключение не найдено' }
  }
  const requestedUser = typeof body.user === 'string' ? body.user.trim() : ''
  if (requestedUser !== '' && (requestedUser.length > 255 || /\s/u.test(requestedUser))) {
    return { ok: false, error: 'invalid', message: 'Некорректный пользователь' }
  }
  const login = requestedUser !== '' ? requestedUser : connection.user
  const record = recordFor(id)
  if (record.state === 'connecting' || record.state === 'reconnecting') {
    return { ok: false, error: 'busy', message: 'Подключение уже выполняется' }
  }
  if (record.client) return { ok: true, state: 'connected' }
  clearReconnect(record)
  const credentials = {
    password: typeof body.password === 'string' ? body.password : '',
    passphrase: typeof body.passphrase === 'string' ? body.passphrase : '',
  }
  record.manual = false
  record.attempts = 0
  record.state = 'connecting'
  record.message = ''
  record.reason = ''
  record.fingerprint = ''
  record.pendingFingerprint = ''
  const target = login === connection.user ? connection : { ...connection, user: login }
  const result = await attemptSession(record, target, credentials)
  if (result.ok) {
    record.attempts = 0
    // A successful login under another account becomes the profile's user, so
    // reconnect, key auth, the tree and the next prefill all agree with it.
    if (login !== connection.user) {
      connection.user = login
      connection.updatedAt = new Date().toISOString()
      await persistLogin(id, login)
    }
  }
  return result
}

/**
 * One password login used only to install our public key. It keeps the same
 * accepted server fingerprint and does not become the profile's live session:
 * after the key is in place, the normal key connect opens the real session.
 */
function connectWithPassword(connection, password) {
  return new Promise(async (resolve) => {
    let stored = ''
    try {
      stored = await readHostKey(connection.id)
    } catch {
      stored = ''
    }
    const client = new Client()
    liveClients.add(client)
    let settled = false
    let fingerprintValue = ''
    const finish = (value) => {
      if (settled) return
      settled = true
      resolve(value)
    }
    const config = {
      host: connection.host,
      port: connection.port,
      username: connection.user,
      readyTimeout: 20000,
      keepaliveInterval: 15000,
      keepaliveCountMax: 3,
      tryKeyboard: true,
      password,
      hostVerifier: (key, verify) => {
        const value = fingerprint(key)
        fingerprintValue = value
        const accepted = stored !== '' && stored === value
        if (typeof verify === 'function') verify(accepted)
        return accepted
      },
    }
    client.on('keyboard-interactive', (name, instructions, lang, prompts, finishPrompt) => {
      finishPrompt(prompts.map(() => password))
    })
    client.on('ready', () => finish({ ok: true, client }))
    client.on('error', (error) => {
      const friendly = friendlyError(error)
      finish({
        ok: false,
        error: friendly.code,
        reason: friendly.code,
        message: friendly.message,
        fingerprint: fingerprintValue,
        storedFingerprint: stored,
        needsHostKey: friendly.code === 'hostkey',
      })
      try { client.end() } catch { /* already closed */ }
    })
    client.on('close', () => {
      liveClients.delete(client)
      finish({ ok: false, error: 'closed', message: 'Соединение закрыто' })
    })
    try {
      client.connect(config)
    } catch (error) {
      liveClients.delete(client)
      const friendly = friendlyError(error)
      finish({ ok: false, error: friendly.code, reason: friendly.code, message: friendly.message })
      try { client.end() } catch { /* never opened */ }
    }
  })
}

const WINDOWS_BOOTSTRAP_INFO_COMMAND = 'powershell -NoProfile -NonInteractive -Command "[Console]::OutputEncoding=[System.Text.Encoding]::UTF8; [pscustomobject]@{admin=[bool]((whoami /groups | Out-String) -match \'S-1-5-32-544\'); programData=$env:ProgramData} | ConvertTo-Json -Compress"'

/** Read whether the Windows login is an administrator and where ProgramData lives. */
function parseWindowsBootstrapInfo(text) {
  let parsed
  try {
    parsed = JSON.parse(String(text).replace(/^\uFEFF/u, '').trim())
  } catch {
    return undefined
  }
  if (parsed === null || typeof parsed !== 'object') return undefined
  const programData = typeof parsed.programData === 'string'
    ? normalizeRemotePath(parsed.programData).replace(/\/+$/u, '')
    : ''
  return { admin: parsed.admin === true, programData }
}

async function windowsBootstrapInfo(client) {
  const result = await runRemoteCommand({ client }, WINDOWS_BOOTSTRAP_INFO_COMMAND, { timeoutMs: 10000 })
  if (!result.ok || (typeof result.code === 'number' && result.code !== 0)) return undefined
  return parseWindowsBootstrapInfo(result.stdout)
}

function windowsAdministratorsKeysFile(programData) {
  const base = normalizeRemotePath(programData).replace(/\/+$/u, '')
  return (base === '' ? 'C:/ProgramData' : base) + '/ssh/administrators_authorized_keys'
}

/** Windows OpenSSH accepts administrators' keys only with this restrictive ACL. */
async function setWindowsAdminKeyAcl(client, file) {
  const windowsPath = normalizeRemotePath(file).replace(/\//gu, '\\').replace(/'/gu, "''")
  const command = `powershell -NoProfile -NonInteractive -Command "icacls '${windowsPath}' /inheritance:r /grant '*S-1-5-32-544:F' /grant '*S-1-5-18:F'"`
  const result = await runRemoteCommand({ client }, command, { timeoutMs: 15000 })
  return result.ok === true && result.code === 0
}

/**
 * Add our public key to the remote `~/.ssh/authorized_keys` over SFTP.
 * Existing keys, comments and other lines stay byte-for-byte; an existing copy
 * of our key is detected and never duplicated. Permissions are tightened to
 * 700/600 when the server allows it (best effort on Windows and restricted
 * servers); the following key login verifies whether the server accepts it.
 * On Windows, members of Administrators are matched by sshd to
 * `%ProgramData%\ssh\administrators_authorized_keys` instead, so that file is
 * updated too (append-only) and given the required Administrators/SYSTEM ACL.
 */
async function ensureAuthorizedKey(client, connection, pub) {
  const sftp = await new Promise((resolve, reject) => {
    client.sftp((error, value) => {
      if (error) reject(error)
      else resolve(value)
    })
  })
  try {
    const rawHome = await sftpCall(sftp, 'realpath', '.')
    const home = stripDriveSlash(normalizeRemotePath(rawHome === '' ? '/' : rawHome))
    const dir = home.replace(/\/+$/u, '') + '/.ssh'
    const file = dir + '/authorized_keys'
    let dirInfo
    try {
      dirInfo = await sftpCall(sftp, 'stat', dir)
    } catch (error) {
      if (mapFsError(error) !== 'not-found') {
        return { ok: false, error: 'bootstrap-failed', message: 'Нет доступа к ~/.ssh: ' + mapFsError(error) }
      }
      await sftpCall(sftp, 'mkdir', dir, { mode: 0o700 })
    }
    if (dirInfo !== undefined && entryKind(dirInfo) !== 'folder') {
      return { ok: false, error: 'bootstrap-failed', message: '~/.ssh не является каталогом' }
    }
    let content = ''
    try {
      const data = await sftpCall(sftp, 'readFile', file)
      content = Buffer.isBuffer(data) ? data.toString('utf8') : String(data)
    } catch (error) {
      if (mapFsError(error) !== 'not-found') {
        return { ok: false, error: 'bootstrap-failed', message: 'Нет доступа к authorized_keys: ' + mapFsError(error) }
      }
    }
    const present = authorizedKeysContains(content, pub)
    if (!present) {
      const addition = authorizedKeyAddition(content, publicKeyEntry(pub, connection))
      // Append-only: the existing file (other clients, options, comments) is
      // never rewritten or truncated; a failed append leaves it intact.
      if (addition !== '') await sftpCall(sftp, 'appendFile', file, Buffer.from(addition, 'utf8'))
    }
    try { await sftpCall(sftp, 'chmod', dir, 0o700) } catch { /* Windows or restricted server */ }
    try { await sftpCall(sftp, 'chmod', file, 0o600) } catch { /* Windows or restricted server */ }
    const platform = homePlatform(home)
    let administrator
    if (platform === 'windows') {
      try {
        const info = await windowsBootstrapInfo(client)
        if (info !== undefined && info.admin === true) {
          const adminFile = windowsAdministratorsKeysFile(info.programData)
          const adminDir = adminFile.slice(0, adminFile.lastIndexOf('/'))
          let adminDirInfo
          try {
            adminDirInfo = await sftpCall(sftp, 'stat', adminDir)
          } catch {
            adminDirInfo = undefined
          }
          if (adminDirInfo !== undefined && entryKind(adminDirInfo) === 'folder') {
            let adminContent = ''
            let adminExists = true
            try {
              const data = await sftpCall(sftp, 'readFile', adminFile)
              adminContent = Buffer.isBuffer(data) ? data.toString('utf8') : String(data)
            } catch (error) {
              if (mapFsError(error) !== 'not-found') throw error
              adminExists = false
            }
            const adminPresent = authorizedKeysContains(adminContent, pub)
            if (!adminPresent) {
              const addition = authorizedKeyAddition(adminContent, publicKeyEntry(pub, connection))
              if (addition !== '') await sftpCall(sftp, 'appendFile', adminFile, Buffer.from(addition, 'utf8'))
            }
            const acl = await setWindowsAdminKeyAcl(client, adminFile)
            administrator = { added: !adminPresent, present: adminPresent, file: adminFile, existed: adminExists, acl }
          } else {
            administrator = { skipped: true, reason: 'administrators-authorized-keys-folder-missing' }
          }
        }
      } catch (error) {
        administrator = { error: error && error.message ? error.message : String(error) }
      }
    }
    return {
      ok: true,
      added: !present || administrator?.added === true,
      present: present || administrator?.present === true,
      file,
      platform,
      administrator,
    }
  } finally {
    try { sftp.end() } catch { /* already closed */ }
  }
}

/**
 * First key login for a profile whose key is not on the server yet: sign in
 * once with the account password, append the public key to authorized_keys
 * (keeping other keys), then open the normal key session. The key is only
 * added after the password login succeeded, and the final state is connected
 * only when the key login after the change really worked.
 */
async function bootstrapKey(id, body) {
  if (!validId(id)) return { ok: false, error: 'invalid', message: 'Некорректный id' }
  const doc = await loadConnections()
  const connection = doc.connections.find((item) => item.id === id)
  if (connection === undefined) return { ok: false, error: 'not-found', message: 'Подключение не найдено' }
  if (connection.auth !== 'key') return { ok: false, error: 'invalid', message: 'Подключение не использует ключ' }
  const requestedUser = typeof body.user === 'string' ? body.user.trim() : ''
  if (requestedUser !== '' && (requestedUser.length > 255 || /\s/u.test(requestedUser))) {
    return { ok: false, error: 'invalid', message: 'Некорректный пользователь' }
  }
  const login = requestedUser !== '' ? requestedUser : connection.user
  const record = recordFor(id)
  if (record.client !== undefined || record.state === 'connecting' || record.state === 'reconnecting') {
    return { ok: false, error: 'busy', message: 'Подключение уже выполняется' }
  }
  const password = typeof body.password === 'string' ? body.password : ''
  if (password === '') return { ok: false, error: 'password-required', message: 'Введите пароль' }
  const passphrase = typeof body.passphrase === 'string' ? body.passphrase : ''

  if (!(await hasKey(id))) return { ok: false, error: 'key-missing', message: 'Сначала добавьте ключ к подключению' }
  const pub = await connectionPublicKey(connection, passphrase)
  if (pub === undefined) {
    return { ok: false, error: 'passphrase', reason: 'passphrase', message: 'Неверная парольная фраза ключа' }
  }

  const loginConnection = login === connection.user ? connection : { ...connection, user: login }
  const passwordClient = await connectWithPassword(loginConnection, password)
  if (!passwordClient.ok) {
    return {
      ok: false,
      error: passwordClient.error === 'closed' ? 'bootstrap-failed' : passwordClient.error,
      reason: passwordClient.reason,
      message: passwordClient.message,
      needsHostKey: passwordClient.needsHostKey === true,
      fingerprint: passwordClient.fingerprint,
      storedFingerprint: passwordClient.storedFingerprint,
    }
  }

  let install
  try {
    install = await ensureAuthorizedKey(passwordClient.client, loginConnection, pub)
  } catch (error) {
    install = {
      ok: false,
      error: 'bootstrap-failed',
      message: error && error.message ? error.message : String(error),
    }
  } finally {
    try { passwordClient.client.end() } catch { /* already closed */ }
  }
  if (install.ok !== true) return install

  // The password login proved this account and the key now belongs to it.
  // Persist the chosen login before the key check, so even a still-rejected
  // key leaves the profile on the account where the key was installed.
  if (login !== connection.user) {
    connection.user = login
    connection.updatedAt = new Date().toISOString()
    await persistLogin(id, login)
  }

  // The real session must be a key login: this also verifies that the server
  // accepts the key after the change.
  const result = await connect(id, { passphrase, user: login })
  if (result && result.ok === true) {
    return {
      ok: true,
      state: 'connected',
      keyAdded: install.added === true,
      alreadyPresent: install.present === true,
      platform: install.platform,
    }
  }
  if (result && result.needsHostKey) {
    return {
      ok: false,
      error: 'hostkey',
      reason: 'hostkey',
      message: result.message || '',
      needsHostKey: true,
      fingerprint: result.fingerprint,
      storedFingerprint: result.storedFingerprint,
      keyAdded: install.added === true,
      alreadyPresent: install.present === true,
      platform: install.platform,
    }
  }
  const passphraseProblem = result && (result.reason === 'passphrase' || result.error === 'passphrase')
  return {
    ok: false,
    error: passphraseProblem ? 'passphrase' : install.present ? 'key-present-not-accepted' : 'key-not-accepted',
    reason: passphraseProblem ? 'passphrase' : undefined,
    message: result?.message || '',
    keyAdded: install.added === true,
    alreadyPresent: install.present === true,
    platform: install.platform,
  }
}

/** Close every channel of a connection, or only the channels of one project. */
function closeTerminalsOf(id, workspace) {
  let closed = 0
  for (const terminal of [...terminals.values()]) {
    if (terminal.connectionId !== id) continue
    if (workspace !== undefined && !terminalBelongsTo(terminal, workspace)) continue
    terminals.delete(terminal.id)
    try { terminal.stream.close() } catch { /* already closed */ }
    closed += 1
  }
  return closed
}

async function disconnect(id) {
  closeTerminalsOf(id)
  const record = recordFor(id)
  record.manual = true
  // Invalidate any in-flight attempt before ending its client: its error or
  // ready event must not revive the session after the user disconnected.
  record.attemptId = (Number.isInteger(record.attemptId) ? record.attemptId : 0) + 1
  clearReconnect(record)
  record.attempts = 0
  const clients = new Set()
  if (record.client) clients.add(record.client)
  if (record.attemptClient) clients.add(record.attemptClient)
  record.client = undefined
  record.attemptClient = undefined
  for (const client of clients) {
    try { client.end() } catch { /* already closed */ }
  }
  cancelPendingSudo(id, 'not-connected', 'SSH-сессия закрыта')
  record.state = 'idle'
  record.message = ''
  record.reason = ''
  return { ok: true, state: 'idle' }
}

function openSftp(record) {
  return new Promise((resolve, reject) => {
    if (!record.client) {
      reject(Object.assign(new Error('not connected'), { code: 'not-connected' }))
      return
    }
    record.client.sftp((error, sftp) => {
      if (error) reject(error)
      else resolve(sftp)
    })
  })
}

function sftpCall(sftp, method, ...args) {
  return new Promise((resolve, reject) => {
    sftp[method](...args, (error, value) => {
      if (error) reject(error)
      else resolve(value)
    })
  })
}

function entryKind(attrs) {
  if (attrs && typeof attrs.isDirectory === 'function' && attrs.isDirectory()) return 'folder'
  if (attrs && typeof attrs.isSymbolicLink === 'function' && attrs.isSymbolicLink()) return 'symlink'
  const mode = attrs && typeof attrs.mode === 'number' ? attrs.mode : 0
  const kind = mode & 0o170000
  if (kind === 0o040000) return 'folder'
  if (kind === 0o120000) return 'symlink'
  return 'file'
}

function mapFsError(error) {
  const message = error && typeof error.message === 'string' ? error.message : String(error)
  if (error && error.code === 2) return 'not-found'
  if (/no such file/i.test(message)) return 'not-found'
  if (error && error.code === 3) return 'permission-denied'
  if (/permission denied/i.test(message)) return 'permission-denied'
  if (error && error.code === 4) return 'failed'
  if (/already exists/i.test(message)) return 'exists'
  if (/not connected/i.test(message)) return 'not-connected'
  return 'failed'
}

function normalizeRemotePath(value) {
  return String(value).replace(/\\/gu, '/')
}

function stripDriveSlash(value) {
  return /^\/[A-Za-z]:\//u.test(value) ? value.slice(1) : value
}

function homePlatform(home) {
  return /^[A-Za-z]:\//u.test(home) ? 'windows' : 'posix'
}

function resolveRemotePath(home, platform, value) {
  let path = normalizeRemotePath(value === undefined || value === null ? '' : value)
  if (platform === 'windows') path = stripDriveSlash(path)
  if (path === '') return home
  if (path.startsWith('/') || /^[A-Za-z]:\//u.test(path)) {
    if (path === '/' || /^[A-Za-z]:\/$/u.test(path)) return path
    return path.replace(/\/+$/u, '')
  }
  return home.replace(/\/+$/u, '') + '/' + path.replace(/^\.?\//u, '')
}

async function remoteHome(record, sftp) {
  if (typeof record.home === 'string' && record.home !== '') return record.home
  const value = await sftpCall(sftp, 'realpath', '.')
  const home = stripDriveSlash(normalizeRemotePath(value !== '' ? value : '/'))
  record.home = home
  return home
}

const WINDOWS_DRIVES_COMMAND = 'powershell -NoProfile -Command "[Console]::OutputEncoding=[System.Text.Encoding]::UTF8; Get-CimInstance Win32_LogicalDisk | Select-Object DeviceID,DriveType,FileSystem,Size | Sort-Object DeviceID | ConvertTo-Json -Compress"'

/** Keep fixed local disks and mounted removable/optical media; hide network and empty media. */
function parseWindowsDriveList(text) {
  let parsed
  try {
    parsed = JSON.parse(String(text))
  } catch {
    return []
  }
  const rows = Array.isArray(parsed) ? parsed : (parsed === null || parsed === undefined ? [] : [parsed])
  const drives = new Set()
  for (const row of rows) {
    if (row === null || typeof row !== 'object') continue
    const device = typeof row.DeviceID === 'string' ? row.DeviceID.trim().toUpperCase() : ''
    if (!/^[A-Z]:$/u.test(device)) continue
    const type = Number(row.DriveType)
    const fileSystem = typeof row.FileSystem === 'string' ? row.FileSystem.trim() : ''
    const size = Number(row.Size)
    const mounted = fileSystem !== '' && Number.isFinite(size) && size > 0
    if (type !== 3 && !((type === 2 || type === 5) && mounted)) continue
    drives.add(`${device}/`)
  }
  return [...drives].sort()
}

async function windowsDriveList(record) {
  const result = await runRemoteCommand(record, WINDOWS_DRIVES_COMMAND, { timeoutMs: 10000 })
  if (!result.ok || (typeof result.code === 'number' && result.code !== 0)) return []
  return parseWindowsDriveList(result.stdout)
}

/** Dominant line ending of one remote text file. */
function detectEol(text) {
  let crlf = 0
  let lf = 0
  let cr = 0
  for (let index = 0; index < text.length; index += 1) {
    if (text[index] !== '\r' && text[index] !== '\n') continue
    if (text[index] === '\r') {
      if (text[index + 1] === '\n') { crlf += 1; index += 1 } else cr += 1
    } else lf += 1
  }
  if (crlf === 0 && lf === 0 && cr === 0) return 'lf'
  if (crlf >= lf && crlf >= cr) return 'crlf'
  if (cr > lf) return 'cr'
  return 'lf'
}

function normalizeNewlines(text) {
  return String(text).replace(/\r\n?/gu, '\n')
}

function applyEol(text, eol) {
  const value = normalizeNewlines(text)
  if (eol === 'crlf') return value.replace(/\n/gu, '\r\n')
  if (eol === 'cr') return value.replace(/\n/gu, '\r')
  return value
}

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

function decodeRemoteFile(buffer) {
  try {
    if (buffer.length >= 3 && buffer[0] === 0xef && buffer[1] === 0xbb && buffer[2] === 0xbf) {
      return { encoding: 'utf8', bom: true, text: new TextDecoder('utf-8', { fatal: true }).decode(buffer.subarray(3)) }
    }
    if (buffer.length >= 2 && buffer[0] === 0xff && buffer[1] === 0xfe) {
      return { encoding: 'utf16le', bom: true, text: new TextDecoder('utf-16le', { fatal: true }).decode(buffer.subarray(2)) }
    }
    if (buffer.length >= 2 && buffer[0] === 0xfe && buffer[1] === 0xff) {
      const body = Buffer.from(buffer.subarray(2))
      body.swap16()
      return { encoding: 'utf16be', bom: true, text: new TextDecoder('utf-16le', { fatal: true }).decode(body) }
    }
    return { encoding: 'utf8', bom: false, text: new TextDecoder('utf-8', { fatal: true }).decode(buffer) }
  } catch {
    return undefined
  }
}

function encodeRemoteFile(text, encoding, bom) {
  let body
  if (encoding === 'utf16le') body = Buffer.from(text, 'utf16le')
  else if (encoding === 'utf16be') {
    body = Buffer.from(text, 'utf16le')
    body.swap16()
  } else body = Buffer.from(text, 'utf8')
  if (!bom) return body
  const prefix = encoding === 'utf8' ? [0xef, 0xbb, 0xbf] : (encoding === 'utf16le' ? [0xff, 0xfe] : [0xfe, 0xff])
  return Buffer.concat([Buffer.from(prefix), body])
}

/**
 * Open one SFTP channel for a connected profile, run `fn` with the channel and
 * close it afterwards. Used by the copy engine for local↔SSH transfers.
 */
export async function withRemote(id, fn) {
  if (!validId(id)) throw Object.assign(new Error('invalid connection'), { code: 'invalid' })
  const record = records.get(id)
  if (!record || !record.client) throw Object.assign(new Error('not connected'), { code: 'not-connected' })
  const sftp = await openSftp(record)
  try {
    const home = await remoteHome(record, sftp)
    const platform = homePlatform(home)
    return await fn({ sftp, home, platform })
  } finally {
    try { sftp.end() } catch { /* already closed */ }
  }
}

function joinRemotePath(dir, name) {
  return `${String(dir).replace(/\/+$/u, '')}/${name}`
}

async function removeRemotePath(sftp, path) {
  const attrs = await sftpCall(sftp, 'lstat', path)
  if (entryKind(attrs) === 'folder') {
    const entries = await sftpCall(sftp, 'readdir', path)
    for (const entry of entries) {
      await removeRemotePath(sftp, joinRemotePath(path, entry.filename))
    }
    await sftpCall(sftp, 'rmdir', path)
    return
  }
  await sftpCall(sftp, 'unlink', path)
}

export async function fsAction(id, payload) {
  const record = records.get(id)
  if (!record || !record.client) {
    return { ok: false, code: 'not-connected', message: 'Нет активного SSH-соединения' }
  }
  let sftp
  try {
    sftp = await openSftp(record)
    const home = await remoteHome(record, sftp)
    const platform = homePlatform(home)
    const sub = typeof payload.sub === 'string' ? payload.sub : ''

    if (sub === 'home') {
      return { ok: true, text: JSON.stringify({ home, platform }) }
    }

    if (sub === 'drives') {
      const drives = platform === 'windows' ? await windowsDriveList(record) : []
      return { ok: true, text: JSON.stringify({ platform, drives }) }
    }

    if (sub === 'list') {
      const path = resolveRemotePath(home, platform, payload.path)
      const entries = await sftpCall(sftp, 'readdir', path)
      const value = entries.map((entry) => ({
        name: entry.filename,
        kind: entryKind(entry.attrs),
        size: entry.attrs && typeof entry.attrs.size === 'number' ? entry.attrs.size : 0,
        mtime: entry.attrs && typeof entry.attrs.mtime === 'number' ? entry.attrs.mtime * 1000 : 0,
      }))
      // Match the local tree: folders first, then natural case-insensitive names.
      value.sort((left, right) => {
        const leftDir = left.kind === 'folder'
        const rightDir = right.kind === 'folder'
        if (leftDir !== rightDir) return leftDir ? -1 : 1
        return left.name.localeCompare(right.name, undefined, { numeric: true, sensitivity: 'base' })
      })
      return { ok: true, text: JSON.stringify({ home, platform, path, entries: value }) }
    }

    if (sub === 'stat') {
      const path = resolveRemotePath(home, platform, payload.path)
      const info = await sftpCall(sftp, 'lstat', path)
      return {
        ok: true,
        text: JSON.stringify({
          home,
          platform,
          path,
          kind: entryKind(info),
          size: info && typeof info.size === 'number' ? info.size : 0,
          mtime: info && typeof info.mtime === 'number' ? info.mtime * 1000 : 0,
        }),
      }
    }

    if (sub === 'read') {
      const path = resolveRemotePath(home, platform, payload.path)
      const info = await sftpCall(sftp, 'stat', path)
      const offset = Math.max(0, Number(payload.offset) || 0)
      const length = Math.min(4 * 1024 * 1024, Math.max(1, Number(payload.length) || 1024 * 1024))
      const handle = await sftpCall(sftp, 'open', path, 'r')
      const buffer = Buffer.alloc(length)
      let read = 0
      try {
        read = await new Promise((resolve, reject) => {
          sftp.read(handle, buffer, 0, length, offset, (error, bytesRead) => {
            if (error) reject(error)
            else resolve(bytesRead)
          })
        })
      } finally {
        try { await sftpCall(sftp, 'close', handle) } catch { /* already closed */ }
      }
      return {
        ok: true,
        text: JSON.stringify({
          data: buffer.subarray(0, read).toString('base64'),
          bytes: info.size,
          eof: offset + read >= info.size,
        }),
      }
    }

    if (sub === 'write') {
      const path = resolveRemotePath(home, platform, payload.path)
      const content = typeof payload.content === 'string' ? payload.content : ''
      let existing
      try {
        existing = await sftpCall(sftp, 'readFile', path)
      } catch {
        existing = undefined
      }
      const decoded = existing === undefined ? undefined : decodeRemoteFile(existing)
      if (payload.force !== true && payload.expectedHash !== undefined) {
        const expected = typeof payload.expectedHash === 'string' ? payload.expectedHash : ''
        if (existing === undefined) {
          if (expected !== '') return { ok: false, code: 'conflict' }
        } else if (decoded === undefined) {
          return { ok: false, code: 'not-text' }
        } else if (textFingerprint(decoded.text) !== expected) {
          return { ok: false, code: 'conflict' }
        }
      }
      const eol = decoded ? detectEol(decoded.text) : 'lf'
      const bytes = encodeRemoteFile(applyEol(content, eol), decoded?.encoding ?? 'utf8', decoded?.bom === true)
      await sftpCall(sftp, 'writeFile', path, bytes)
      return {
        ok: true,
        text: JSON.stringify({
          hash: textFingerprint(content),
          bytes: bytes.length,
          encoding: decoded?.encoding ?? 'utf8',
          eol,
        }),
      }
    }

    if (sub === 'create') {
      const path = resolveRemotePath(home, platform, payload.path)
      try {
        await sftpCall(sftp, 'lstat', path)
        return { ok: false, code: 'exists' }
      } catch (error) {
        if (error?.code !== 2) return { ok: false, code: 'create-failed' }
      }
      await sftpCall(sftp, 'writeFile', path, Buffer.alloc(0))
      return { ok: true, text: JSON.stringify({ path }) }
    }

    if (sub === 'mkdir') {
      const path = resolveRemotePath(home, platform, payload.path)
      try {
        await sftpCall(sftp, 'lstat', path)
        return { ok: false, code: 'exists' }
      } catch (error) {
        if (error?.code !== 2) return { ok: false, code: 'create-failed' }
      }
      await sftpCall(sftp, 'mkdir', path)
      return { ok: true, text: JSON.stringify({ path }) }
    }

    if (sub === 'rename') {
      const from = resolveRemotePath(home, platform, payload.from)
      const to = resolveRemotePath(home, platform, payload.to)
      try {
        await sftpCall(sftp, 'lstat', to)
        return { ok: false, code: 'exists' }
      } catch (error) {
        if (error?.code !== 2) return { ok: false, code: 'rename-failed' }
      }
      await sftpCall(sftp, 'rename', from, to)
      return { ok: true, text: JSON.stringify({ path: to }) }
    }

    if (sub === 'delete') {
      const path = resolveRemotePath(home, platform, payload.path)
      if (path === home || path === '/' || /^[A-Za-z]:\/$/u.test(path)) {
        return { ok: false, code: 'protected' }
      }
      await removeRemotePath(sftp, path)
      return { ok: true, text: JSON.stringify({ path }) }
    }

    return { ok: false, code: 'unavailable', message: 'Операция не поддержана' }
  } catch (error) {
    return { ok: false, code: mapFsError(error), message: error && error.message ? error.message : String(error) }
  } finally {
    if (sftp) {
      try { sftp.end() } catch { /* already closed */ }
    }
  }
}

async function acceptHostKey(id, value, replace) {
  if (typeof value !== 'string' || !/^SHA256:[A-Za-z0-9+/]+$/u.test(value)) {
    return { ok: false, error: 'invalid', message: 'Некорректный отпечаток' }
  }
  const stored = await readHostKey(id)
  if (stored !== '' && stored !== value && replace !== true) {
    return { ok: false, error: 'hostkey-mismatch', message: 'Сохранённый отпечаток отличается' }
  }
  await mkdir(profileDir(id), { recursive: true, mode: 0o700 })
  await writeFile(hostKeyPath(id), value + '\n', { mode: 0o600 })
  const record = recordFor(id)
  record.state = 'idle'
  record.message = ''
  record.reason = ''
  return { ok: true }
}

/** Our package name/version, read from the installed copy of the plugin. */
async function ownPackage() {
  try {
    const pkg = JSON.parse(await readFile(OWN_PACKAGE, 'utf8'))
    return {
      name: typeof pkg.name === 'string' && pkg.name !== '' ? pkg.name : 'dsh-bpnd-ide',
      version: typeof pkg.version === 'string' ? pkg.version : '',
    }
  } catch {
    return { name: 'dsh-bpnd-ide', version: '' }
  }
}

/**
 * Profile that loaded this plugin: the Host environment wins; otherwise walk up
 * from the installed package (pnpm keeps it under <profile>/node_modules) and
 * fall back to the default profile path.
 */
async function resolveProfileDir() {
  const override = process.env.DSH_PROFILE_DIR
  if (typeof override === 'string' && override !== '') return resolve(override)
  let dir = dirname(fileURLToPath(import.meta.url))
  for (let depth = 0; depth < 8; depth += 1) {
    try {
      const pkg = JSON.parse(await readFile(join(dir, 'package.json'), 'utf8'))
      if (typeof pkg.name === 'string' && pkg.name.startsWith('dsh-profile-')) return resolve(dir)
      if (pkg.dsh !== null && typeof pkg.dsh === 'object' && pkg.dsh.profile !== undefined) return resolve(dir)
    } catch { /* not a profile package */ }
    const parent = dirname(dir)
    if (parent === dir) break
    dir = parent
  }
  const profile = process.env.DSH_PROFILE ?? 'desktop'
  return resolve(join(DSH_HOME, 'profiles', profile))
}

/** Match a package name in a pnpm log without matching a longer name. */
function packageMentioned(text, name) {
  if (name === '') return false
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')
  return new RegExp(`(?<![A-Za-z0-9_-])${escaped}(?![A-Za-z0-9_-])`, 'u').test(text)
}

/**
 * Latest plugin-manager operation (install, reinstall, update) whose pnpm log
 * mentions our package. A normal DSH restart adds no operation.
 */
async function latestInstallOperation(profileDir, packageName) {
  const logRoot = join(profileDir, '.plugin-manager', 'logs')
  let entries
  try {
    entries = await readdir(logRoot, { withFileTypes: true })
  } catch {
    return ''
  }
  let bestKey = ''
  let bestTime = -1
  for (const entry of entries) {
    if (!entry.isDirectory() || !entry.name.startsWith('operation-')) continue
    const dir = join(logRoot, entry.name)
    let files
    try {
      files = await readdir(dir, { withFileTypes: true })
    } catch {
      continue
    }
    for (const file of files) {
      if (!file.isFile() || !file.name.endsWith('.log')) continue
      const path = join(dir, file.name)
      let text
      try {
        text = await readFile(path, 'utf8')
      } catch {
        continue
      }
      if (!packageMentioned(text, packageName)) continue
      let time = 0
      try {
        time = (await stat(path)).mtimeMs
      } catch { /* keep zero */ }
      if (time > bestTime) {
        bestTime = time
        bestKey = `${entry.name}:${Math.round(time)}`
      }
      break
    }
  }
  return bestKey
}

/**
 * The profile's node_modules entry for our package (symlink/junction or
 * directory). A reinstall or update recreates it, changing this signature;
 * other plugins and ordinary restarts leave it alone.
 */
async function packageEntrySignature(profileDir, packageName) {
  const entry = join(profileDir, 'node_modules', packageName)
  try {
    const info = await lstat(entry)
    let target = ''
    if (info.isSymbolicLink()) {
      try {
        target = await realpath(entry)
      } catch { /* dangling link */ }
    }
    return [Math.round(info.ctimeMs), Math.round(info.mtimeMs), info.ino, target].join(':')
  } catch {
    return ''
  }
}

/** Fallback when no plugin-manager log or package entry is available. */
async function profileStamp(profileDir) {
  const parts = []
  for (const name of ['package.json', 'pnpm-lock.yaml']) {
    try {
      parts.push(`${name}:${Math.round((await stat(join(profileDir, name))).mtimeMs)}`)
    } catch { /* absent */ }
  }
  return parts.join('|')
}

async function computeInstallIdentity() {
  const pkg = await ownPackage()
  const profileDir = await resolveProfileDir()
  const operation = await latestInstallOperation(profileDir, pkg.name)
  const entry = await packageEntrySignature(profileDir, pkg.name)
  const stamp = operation === '' && entry === '' ? await profileStamp(profileDir) : ''
  const installId = createHash('sha256')
    .update(JSON.stringify({ name: pkg.name, version: pkg.version, operation, entry, stamp }))
    .digest('hex')
  return { profileDir, installId, version: pkg.version, operation, entry, stamp }
}

let installIdentityCache

async function currentInstallIdentity() {
  if (installIdentityCache === undefined) installIdentityCache = await computeInstallIdentity()
  return installIdentityCache
}

function resetInstallIdentityCache() {
  installIdentityCache = undefined
}

/**
 * Consent is per profile and per installation: reinstall/update changes the
 * identity (new operation log, recreated package entry, or new version), so the
 * warning shows again while old connections and keys stay untouched.
 */
function consentSatisfied(doc, identity) {
  if (!doc || doc.version !== CONSENT_VERSION) return false
  const profiles = doc.profiles
  if (profiles === null || typeof profiles !== 'object') return false
  const record = profiles[identity.profileDir]
  return record !== null && typeof record === 'object'
    && record.installId === identity.installId
    && typeof record.acceptedAt === 'string'
}

async function readConsent() {
  const identity = await currentInstallIdentity()
  const doc = await readJson(CONSENT, undefined)
  const accepted = consentSatisfied(doc, identity)
  return {
    version: CONSENT_VERSION,
    required: !accepted,
    acceptedAt: accepted ? doc.profiles[identity.profileDir].acceptedAt : '',
  }
}

async function acceptConsent() {
  await ensureRoot()
  const identity = await currentInstallIdentity()
  const doc = await readJson(CONSENT, undefined)
  const previous = doc && doc.version === CONSENT_VERSION
    && doc.profiles !== null && typeof doc.profiles === 'object' ? doc.profiles : {}
  const profiles = { ...previous, [identity.profileDir]: { installId: identity.installId, acceptedAt: new Date().toISOString() } }
  const kept = Object.entries(profiles)
    .filter(([, record]) => record !== null && typeof record === 'object' && typeof record.installId === 'string')
    .sort((left, right) => String(right[1].acceptedAt ?? '').localeCompare(String(left[1].acceptedAt ?? '')))
    .slice(0, CONSENT_PROFILE_LIMIT)
  await writeFile(CONSENT, JSON.stringify({
    version: CONSENT_VERSION,
    profiles: Object.fromEntries(kept),
  }, null, 2) + '\n', 'utf8')
  return { ok: true, version: CONSENT_VERSION }
}

/**
 * Connection profiles for a request. Without a `workspace` field the global
 * SSH sessions block gets every profile (it manages connections, not project
 * tabs). A project-scoped request receives the same profiles plus `attachedHere`
 * for its own attachments: the attach dialog must still offer a connected
 * profile that already belongs to another project.
 */
async function list(body) {
  await ensureRoot()
  const doc = await loadConnections()
  const scoped = body !== null && typeof body === 'object'
    && Object.prototype.hasOwnProperty.call(body, 'workspace')
  const workspace = scoped ? await canonicalWorkspace(body.workspace) : ''
  const connections = []
  for (const connection of doc.connections) {
    connections.push(await publicConnection(connection, scoped ? workspace : ''))
  }
  return { ok: true, connections, consent: await readConsent() }
}

/**
 * Every stored profile with its live state, without secrets.
 * The agent tool narrows this to the sessions a project has attached.
 */
export async function listConnections() {
  const doc = await loadConnections()
  const connections = []
  for (const connection of doc.connections) connections.push(await publicConnection(connection))
  return connections
}

/** Live public profiles attached to one workspace, without exposing other paths. */
export async function listWorkspaceConnections(workspace) {
  const target = await canonicalWorkspace(workspace)
  if (target === '') return []
  const doc = await loadConnections()
  const connections = []
  for (const connection of doc.connections) {
    if (!isConnectionAttachedToWorkspace(connection, target)) continue
    connections.push(await publicConnection(connection, target))
  }
  return connections
}

async function create(body) {
  return await withConnectionsLock(() => createLocked(body))
}

async function createLocked(body) {
  const host = typeof body.host === 'string' ? body.host.trim() : ''
  const user = typeof body.user === 'string' ? body.user.trim() : ''
  if (host === '' || user === '') return { ok: false, error: 'invalid', message: 'Укажите хост и пользователя' }
  if (host.length > 255 || user.length > 255 || /\s/u.test(host)) {
    return { ok: false, error: 'invalid', message: 'Некорректный хост или пользователь' }
  }
  const port = Number.isInteger(body.port) && body.port > 0 && body.port < 65536 ? body.port : 22
  const auth = body.auth === 'key' ? 'key' : 'password'
  const id = randomUUID()
  const now = new Date().toISOString()
  const connection = sanitizeConnection({
    id,
    title: typeof body.title === 'string' ? body.title : host,
    host,
    port,
    user,
    auth,
    createdAt: now,
    updatedAt: now,
  })
  if (connection === undefined) return { ok: false, error: 'invalid', message: 'Некорректные данные подключения' }

  const doc = await loadConnections()
  const key = titleKey(connection.title)
  if (doc.connections.some((item) => titleKey(item.title) === key)) {
    return { ok: false, error: 'duplicate-title', message: 'Подключение с таким названием уже существует' }
  }

  if (auth === 'key' && body.key && typeof body.key === 'object') {
    const mode = body.key.mode === 'import' ? 'import' : 'generate'
    const result = mode === 'import'
      ? await importKey(id, connection, body.key)
      : await generateKey(id, connection, body.key)
    if (!result.ok) {
      try { await rm(profileDir(id), { recursive: true, force: true }) } catch { /* nothing to remove */ }
      return result
    }
    connection.encrypted = result.encrypted === true
  }

  doc.connections.push(connection)
  await saveConnections(doc)
  return { ok: true, connection: await publicConnection(connection) }
}

/**
 * Change an existing profile. Only an inactive connection can be edited;
 * a live one owns channels (terminals, SFTP) that would silently point at the
 * old endpoint after the profile changed. A changed host or port drops the
 * accepted server fingerprint, so the next connect confirms the new server.
 */
async function update(body) {
  return await withConnectionsLock(() => updateLocked(body))
}

async function updateLocked(body) {
  const id = typeof body.id === 'string' ? body.id : ''
  if (!validId(id)) return { ok: false, error: 'invalid', message: 'Некорректный id' }
  const doc = await loadConnections()
  const index = doc.connections.findIndex((item) => item.id === id)
  if (index < 0) return { ok: false, error: 'not-found', message: 'Подключение не найдено' }
  const current = doc.connections[index]
  const record = records.get(id)
  if (record && (record.client !== undefined
    || record.state === 'connected' || record.state === 'connecting' || record.state === 'reconnecting')) {
    return { ok: false, error: 'active', message: 'Сначала отключите активное подключение' }
  }

  const host = typeof body.host === 'string' ? body.host.trim() : ''
  const user = typeof body.user === 'string' ? body.user.trim() : ''
  if (host === '' || user === '') return { ok: false, error: 'invalid', message: 'Укажите хост и пользователя' }
  if (host.length > 255 || user.length > 255 || /\s/u.test(host)) {
    return { ok: false, error: 'invalid', message: 'Некорректный хост или пользователь' }
  }
  const port = Number.isInteger(body.port) && body.port > 0 && body.port < 65536 ? body.port : 22
  const auth = body.auth === 'key' ? 'key' : 'password'
  const now = new Date().toISOString()
  const next = sanitizeConnection({
    ...current,
    title: typeof body.title === 'string' ? body.title : host,
    host,
    port,
    user,
    auth,
    updatedAt: now,
  })
  if (next === undefined) return { ok: false, error: 'invalid', message: 'Некорректные данные подключения' }

  const title = titleKey(next.title)
  if (doc.connections.some((item, i) => i !== index && titleKey(item.title) === title)) {
    return { ok: false, error: 'duplicate-title', message: 'Подключение с таким названием уже существует' }
  }

  if (auth === 'key') {
    const requested = body.key && typeof body.key === 'object' ? body.key.mode : undefined
    const mode = requested === 'generate' || requested === 'import' ? requested : 'keep'
    if (mode === 'keep') {
      if (!(await hasKey(id))) {
        return { ok: false, error: 'key-missing', message: 'Сначала добавьте ключ к подключению' }
      }
    } else {
      const result = mode === 'import'
        ? await importKey(id, next, { ...body.key, replace: true })
        : await generateKey(id, next, {
          passphrase: typeof body.key.passphrase === 'string' ? body.key.passphrase : '',
          replace: true,
        })
      if (!result.ok) return result
      next.encrypted = result.encrypted === true
    }
  }

  if (next.host !== current.host || next.port !== current.port) {
    try { await rm(hostKeyPath(id), { force: true }) } catch { /* no fingerprint stored */ }
  }
  doc.connections[index] = next
  await saveConnections(doc)

  if (record !== undefined) {
    clearReconnect(record)
    record.auth = next.auth
    record.state = 'idle'
    record.message = ''
    record.reason = ''
    record.pendingFingerprint = undefined
    record.attempts = 0
  }
  return { ok: true, connection: await publicConnection(next) }
}

async function removeConnection(id, confirm) {
  return await withConnectionsLock(() => removeConnectionLocked(id, confirm))
}

async function removeConnectionLocked(id, confirm) {
  if (confirm !== true) return { ok: false, error: 'confirm-required', message: 'Нужно подтверждение удаления' }
  const doc = await loadConnections()
  const index = doc.connections.findIndex((item) => item.id === id)
  if (index < 0) return { ok: false, error: 'not-found', message: 'Подключение не найдено' }
  const record = recordFor(id)
  if (record.client) {
    try { record.client.end() } catch { /* already closed */ }
  }
  records.delete(id)
  await rm(profileDir(id), { recursive: true, force: true })
  doc.connections.splice(index, 1)
  await saveConnections(doc)
  return { ok: true }
}

function send(res, status, payload) {
  const body = JSON.stringify(payload)
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
  })
  res.end(body)
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = []
    let size = 0
    req.on('data', (chunk) => {
      size += chunk.length
      if (size > MAX_BODY) {
        reject(new Error('body-too-large'))
        req.destroy()
        return
      }
      chunks.push(chunk)
    })
    req.on('end', () => {
      try {
        const text = Buffer.concat(chunks).toString('utf8')
        resolve(text === '' ? {} : JSON.parse(text))
      } catch (error) {
        reject(error)
      }
    })
    req.on('error', reject)
  })
}

function sameOrigin(req) {
  const origin = req.headers.origin
  if (origin === undefined) return true
  try {
    return new URL(origin).host === req.headers.host
  } catch {
    return false
  }
}

function appendTerminal(terminal, chunk) {
  const data = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk))
  if (data.length === 0) return
  terminal.seq += 1
  terminal.chunks.push({ seq: terminal.seq, data: data.toString('base64') })
  terminal.bytes += data.length
  while (terminal.bytes > TERMINAL_LIMIT && terminal.chunks.length > 1) {
    const old = terminal.chunks.shift()
    terminal.bytes -= Buffer.byteLength(old.data, 'base64')
    terminal.base = old.seq
  }
}

async function openTerminal(id, cols, rows, workspace) {
  const record = records.get(id)
  if (!record || !record.client) throw Object.assign(new Error('not connected'), { code: 'not-connected' })
  const count = [...terminals.values()].filter((item) => item.connectionId === id && !item.closed).length
  if (count >= TERMINAL_MAX) throw Object.assign(new Error('too many terminals'), { code: 'too-many-terminals' })
  const width = Math.min(500, Math.max(20, Number(cols) || 80))
  const height = Math.min(200, Math.max(5, Number(rows) || 24))
  return await new Promise((resolve, reject) => {
    record.client.shell({ term: 'xterm-256color', cols: width, rows: height }, (error, stream) => {
      if (error) {
        reject(Object.assign(new Error('shell failed'), { code: 'shell-failed' }))
        return
      }
      const terminal = {
        id: randomUUID(),
        connectionId: id,
        workspace,
        stream,
        chunks: [],
        seq: 0,
        base: 0,
        bytes: 0,
        closed: false,
      }
      stream.on('data', (data) => appendTerminal(terminal, data))
      stream.stderr?.on('data', (data) => appendTerminal(terminal, data))
      stream.on('close', () => {
        terminal.closed = true
        appendTerminal(terminal, Buffer.from('\r\n[ssh] session closed\r\n'))
      })
      stream.on('error', () => {
        terminal.closed = true
      })
      terminals.set(terminal.id, terminal)
      resolve(terminal)
    })
  })
}

/** A shell channel belongs to the project it was opened for. */
function terminalBelongsTo(terminal, workspace) {
  return typeof workspace === 'string' && workspace !== ''
    && typeof terminal.workspace === 'string' && terminal.workspace !== ''
    && sameWorkspace(terminal.workspace, workspace)
}

function readTerminal(terminalId, cursor, workspace) {
  const terminal = terminals.get(terminalId)
  if (terminal === undefined) return { ok: false, code: 'not-found' }
  if (!terminalBelongsTo(terminal, workspace)) return { ok: false, code: 'not-attached' }
  const after = Number.isFinite(Number(cursor)) ? Math.max(0, Number(cursor)) : 0
  const reset = after < terminal.base
  const chunks = reset ? terminal.chunks : terminal.chunks.filter((item) => item.seq > after)
  return {
    ok: true,
    text: JSON.stringify({ cursor: terminal.seq, chunks, closed: terminal.closed, reset }),
  }
}

function writeTerminal(terminalId, data, workspace) {
  const terminal = terminals.get(terminalId)
  if (terminal === undefined) return { ok: false, code: 'not-found' }
  if (!terminalBelongsTo(terminal, workspace)) return { ok: false, code: 'not-attached' }
  if (terminal.closed) return { ok: false, code: 'closed' }
  const bytes = Buffer.from(typeof data === 'string' ? data : '', 'base64')
  if (bytes.length > 0) terminal.stream.write(bytes)
  return { ok: true, text: JSON.stringify({ ok: true }) }
}

function resizeTerminal(terminalId, cols, rows, workspace) {
  const terminal = terminals.get(terminalId)
  if (terminal === undefined) return { ok: false, code: 'not-found' }
  if (!terminalBelongsTo(terminal, workspace)) return { ok: false, code: 'not-attached' }
  const width = Math.min(500, Math.max(20, Number(cols) || 80))
  const height = Math.min(200, Math.max(5, Number(rows) || 24))
  try { terminal.stream.setWindow(height, width, 0, 0) } catch { /* channel may be closed */ }
  return { ok: true, text: JSON.stringify({ ok: true }) }
}

function closeTerminal(terminalId, workspace) {
  const terminal = terminals.get(terminalId)
  if (terminal === undefined) return { ok: true, text: JSON.stringify({ ok: true }) }
  if (!terminalBelongsTo(terminal, workspace)) {
    return { ok: false, code: 'not-attached', message: 'Терминал относится к другому проекту' }
  }
  terminals.delete(terminalId)
  // Closing the tab must end the remote shell, not just the data stream:
  // `end()` only sends EOF, and a PTY-backed shell keeps running after it, so
  // its `pts` stays behind on the server. `close()` sends CHANNEL_CLOSE and
  // sshd then tears the session down.
  try { terminal.stream.close() } catch { /* already closed */ }
  return { ok: true, text: JSON.stringify({ ok: true }) }
}

const EXEC_LOG_LIMIT = 200
const EXEC_OUTPUT_LIMIT = 256 * 1024
const EXEC_TIMEOUT_DEFAULT = 60000
const EXEC_TIMEOUT_MAX = 115000
const SUDO_WAIT_MS = 180000
/** Per-project command logs: normalized workspace key → entries (newest last). */
const execLogs = new Map()
/** Commands waiting for the user to type the sudo password in the panel. */
const pendingSudo = new Map()
let execSeq = 0

function recordExec(entry) {
  const key = workspaceKey(entry.workspace)
  if (key === '') return
  const log = execLogs.get(key) ?? []
  log.push(entry)
  while (log.length > EXEC_LOG_LIMIT) log.shift()
  execLogs.set(key, log)
}

/**
 * Recent agent commands of one project; `sinceId` returns newer entries. The
 * workspace is the one recorded when the command ran: a command never moves to
 * another project, even if its SSH session is later re-attached elsewhere.
 */
export function execLogSnapshot(sinceId, workspace) {
  const log = execLogs.get(workspaceKey(workspace))
  if (log === undefined) return []
  if (typeof sinceId !== 'string' || sinceId === '') return log.slice()
  const index = log.findIndex((entry) => entry.id === sinceId)
  return index < 0 ? log.slice() : log.slice(index + 1)
}

const AGENT_LOG_DIR = '.dsh-bpnd-agent-logs'
const AGENT_LOG_STATE = 'agent-log.json'

/** Per-workspace logging state: enabled flag and stable connection folder names. */
const agentLogState = { cache: undefined, load: undefined, lock: Promise.resolve() }

function withAgentLogLock(task) {
  const run = agentLogState.lock.then(task, task)
  agentLogState.lock = run.then(() => undefined, () => undefined)
  return run
}

async function agentLogStatePath() {
  return join(await resolveProfileDir(), 'bpnd-ide', AGENT_LOG_STATE)
}

async function loadAgentLogState() {
  if (agentLogState.cache !== undefined) return agentLogState.cache
  if (agentLogState.load !== undefined) return await agentLogState.load
  agentLogState.load = (async () => {
    let raw
    try {
      raw = JSON.parse(await readFile(await agentLogStatePath(), 'utf8'))
    } catch {
      raw = undefined
    }
    const state = { workspaces: {}, noticeSeen: false }
    if (raw !== null && typeof raw === 'object' && raw.noticeSeen === true) state.noticeSeen = true
    if (raw !== null && typeof raw === 'object' && raw.workspaces !== null
      && typeof raw.workspaces === 'object' && !Array.isArray(raw.workspaces)) {
      for (const [key, value] of Object.entries(raw.workspaces)) {
        if (value === null || typeof value !== 'object' || Array.isArray(value)) continue
        const folders = {}
        if (value.folders !== null && typeof value.folders === 'object' && !Array.isArray(value.folders)) {
          for (const [id, folder] of Object.entries(value.folders)) {
            if (typeof id === 'string' && typeof folder === 'string' && folder !== '') folders[id] = folder
          }
        }
        state.workspaces[key] = { enabled: value.enabled === true, safe: value.safe !== false, folders }
      }
    }
    agentLogState.cache = state
    return state
  })()
  return await agentLogState.load
}

async function saveAgentLogState() {
  const state = await loadAgentLogState()
  const file = await agentLogStatePath()
  const temporary = `${file}.${randomUUID().slice(0, 8)}.tmp`
  try {
    await mkdir(dirname(file), { recursive: true })
    await writeFile(temporary, JSON.stringify(state, null, 2), 'utf8')
    await rename(temporary, file)
  } catch (error) {
    try { await rm(temporary, { force: true }) } catch { /* never created */ }
    throw error
  }
}

function ensureAgentLogWorkspace(state, key) {
  let entry = state.workspaces[key]
  if (entry === null || typeof entry !== 'object' || Array.isArray(entry)) {
    entry = { enabled: true, safe: true, folders: {} }
    state.workspaces[key] = entry
  }
  if (typeof entry.safe !== 'boolean') entry.safe = true
  if (entry.folders === null || typeof entry.folders !== 'object' || Array.isArray(entry.folders)) {
    entry.folders = {}
  }
  return entry
}

/** Missing per-project state means the new default: logging is on. */
function agentLogEnabledFor(state, key) {
  const entry = state.workspaces[key]
  return entry === undefined || entry.enabled !== false
}

/** Missing per-project state means the new default: secret masking is on. */
function agentLogSafeFor(state, key) {
  const entry = state.workspaces[key]
  return entry === undefined || entry.safe !== false
}

/** One safe directory component for the hidden agent-log tree. */
function agentLogSegment(value, fallback) {
  let text = String(value ?? '')
    .replace(/[<>:"/\\|?*\u0000-\u001f]/gu, '_')
    .replace(/\s+/gu, ' ')
    .trim()
    .replace(/[. ]+$/gu, '')
  if (text === '') text = fallback
  if (/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/iu.test(text)) text = `_${text}`
  const chars = Array.from(text)
  if (chars.length > 60) text = chars.slice(0, 60).join('').replace(/[. ]+$/gu, '') || fallback
  return text
}

async function agentLogFolder(state, workspace, connection) {
  const key = workspaceKey(workspace)
  const entry = ensureAgentLogWorkspace(state, key)
  const id = connection.id
  const known = entry.folders[id]
  if (typeof known === 'string' && known !== '') return known
  const title = agentLogSegment(connection.title || connection.host || id, 'session')
  const user = agentLogSegment(connection.user || 'user', 'user')
  const host = agentLogSegment(connection.host || 'host', 'host')
  const base = `${title}_${user}@${host}`
  const used = new Set(Object.entries(entry.folders)
    .filter(([other]) => other !== id)
    .map(([, value]) => value.toLowerCase()))
  const name = used.has(base.toLowerCase()) ? `${base}_${id.slice(0, 8)}` : base
  entry.folders[id] = name
  await saveAgentLogState()
  return name
}

function agentLogLocalStamp(iso) {
  let date = new Date(iso)
  if (Number.isNaN(date.getTime())) date = new Date()
  const pad = (value) => String(value).padStart(2, '0')
  return {
    date: `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`,
    time: `${pad(date.getHours())}-${pad(date.getMinutes())}-${pad(date.getSeconds())}`,
  }
}

/** Local date/time with the machine's UTC offset, for the command block header. */
function agentLogLocalDateTime(iso) {
  let date = new Date(iso)
  if (Number.isNaN(date.getTime())) date = new Date()
  const pad = (value) => String(value).padStart(2, '0')
  const offset = -date.getTimezoneOffset()
  const sign = offset >= 0 ? '+' : '-'
  const absolute = Math.abs(offset)
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} `
    + `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())} `
    + `${sign}${pad(Math.floor(absolute / 60))}:${pad(absolute % 60)}`
}

function formatAgentLogEntry(entry, connection) {
  const command = `${entry.sudo === true ? 'sudo ' : ''}${entry.command}`
  const title = connection?.title ?? entry.connectionId
  const endpoint = `${connection?.user ?? ''}@${connection?.host ?? ''}`
  const duration = Math.max(0, Date.parse(entry.finishedAt) - Date.parse(entry.startedAt))
  const lines = [
    `[${agentLogLocalDateTime(entry.startedAt)}] $ ${command}`,
    `connection: ${title}`,
    `user: ${endpoint}`,
    `started: ${entry.startedAt}`,
    `finished: ${entry.finishedAt}`,
    `exit: ${entry.code === null || entry.code === undefined ? 'null' : entry.code}`,
    `duration_ms: ${Number.isFinite(duration) ? duration : 0}`,
  ]
  if (entry.error !== undefined) lines.push(`error: ${entry.error}`)
  if (typeof entry.message === 'string' && entry.message !== '') lines.push(`message: ${entry.message}`)
  lines.push(`truncated: ${entry.truncated === true}`)
  lines.push('stdout:')
  lines.push(entry.stdout ?? '')
  lines.push('stderr:')
  lines.push(entry.stderr ?? '')
  lines.push('---')
  return lines.join('\n') + '\n'
}

async function writeAgentLogEntryLocked(state, workspace, entry) {
  const connection = await getConnection(entry.connectionId)
  const identity = connection ?? {
    id: entry.connectionId,
    title: entry.connectionId,
    user: '',
    host: '',
  }
  const folder = await agentLogFolder(state, workspace, identity)
  const directory = join(workspace, AGENT_LOG_DIR, folder)
  const stamp = agentLogLocalStamp(entry.finishedAt)
  await mkdir(directory, { recursive: true })
  let files = []
  try {
    files = await readdir(directory, { withFileTypes: true })
  } catch {
    files = []
  }
  const names = files
    .filter((item) => item.isFile() && item.name.startsWith(`${stamp.date}_`) && item.name.endsWith('.log'))
    .map((item) => item.name)
    .sort()
  const file = join(directory, names.length > 0 ? names[names.length - 1] : `${stamp.date}_${stamp.time}.log`)
  let written = entry
  if (agentLogSafeFor(state, workspaceKey(workspace))) {
    written = {
      ...entry,
      command: redactCommandText(entry.command),
      stdout: redactOutputText(entry.stdout ?? ''),
      stderr: redactOutputText(entry.stderr ?? ''),
      message: typeof entry.message === 'string' ? redactOutputText(entry.message) : entry.message,
    }
  }
  await appendFile(file, formatAgentLogEntry(written, identity), 'utf8')
}

async function logAgentEntry(entry) {
  try {
    if (entry === null || typeof entry !== 'object' || entry.logged === true) return false
    const key = workspaceKey(entry.workspace)
    if (key === '') return false
    return await withAgentLogLock(async () => {
      const state = await loadAgentLogState()
      if (!agentLogEnabledFor(state, key) || entry.logged === true) return false
      await writeAgentLogEntryLocked(state, entry.workspace, entry)
      entry.logged = true
      return true
    })
  } catch (error) {
    console.warn('[bpnd-ide] agent log write failed:', error)
    return false
  }
}

async function importAgentLogIdsLocked(state, workspace, ids) {
  const key = workspaceKey(workspace)
  const log = execLogs.get(key) ?? []
  const byId = new Map()
  for (const entry of log) {
    if (entry !== null && typeof entry === 'object' && typeof entry.id === 'string') byId.set(entry.id, entry)
  }
  const written = []
  const failed = []
  const skipped = []
  for (const id of ids) {
    const entry = byId.get(id)
    if (entry === undefined || entry.logged === true || entry.running === true || entry.awaitingPassword === true) {
      skipped.push(id)
      continue
    }
    try {
      await writeAgentLogEntryLocked(state, workspace, entry)
      entry.logged = true
      written.push(id)
    } catch (error) {
      console.warn('[bpnd-ide] agent log import failed:', error)
      failed.push(id)
    }
  }
  return { written, failed, skipped }
}

async function agentLogAction(body) {
  const workspace = await canonicalWorkspace(body?.workspace)
  if (workspace === '') {
    return { ok: false, code: 'workspace-required', message: 'Не указан проект' }
  }
  const key = workspaceKey(workspace)
  const op = typeof body?.op === 'string' ? body.op : ''
  if (op === 'get') {
    const state = await loadAgentLogState()
    return {
      ok: true,
      text: JSON.stringify({
        ok: true,
        enabled: agentLogEnabledFor(state, key),
        safe: agentLogSafeFor(state, key),
        notice: state.noticeSeen !== true,
      }),
    }
  }
  if (op === 'set') {
    if (typeof body.enabled !== 'boolean') {
      return { ok: false, code: 'invalid-request', message: 'Некорректный запрос' }
    }
    return await withAgentLogLock(async () => {
      const state = await loadAgentLogState()
      if (body.enabled === true) {
        const log = execLogs.get(key) ?? []
        if (log.some((entry) => entry !== null && typeof entry === 'object' && entry.running === true)) {
          return { ok: false, code: 'busy', message: 'Идёт выполнение команды' }
        }
      }
      const entry = ensureAgentLogWorkspace(state, key)
      entry.enabled = body.enabled
      await saveAgentLogState()
      return {
        ok: true,
        text: JSON.stringify({ ok: true, enabled: entry.enabled }),
      }
    })
  }
  if (op === 'set-safe') {
    if (typeof body.safe !== 'boolean') {
      return { ok: false, code: 'invalid-request', message: 'Некорректный запрос' }
    }
    return await withAgentLogLock(async () => {
      const state = await loadAgentLogState()
      const log = execLogs.get(key) ?? []
      if (log.some((entry) => entry !== null && typeof entry === 'object' && entry.running === true)) {
        return { ok: false, code: 'busy', message: 'Идёт выполнение команды' }
      }
      const entry = ensureAgentLogWorkspace(state, key)
      entry.safe = body.safe
      await saveAgentLogState()
      return {
        ok: true,
        text: JSON.stringify({ ok: true, safe: entry.safe }),
      }
    })
  }
  if (op === 'import') {
    const ids = Array.isArray(body.ids)
      ? body.ids.filter((id) => typeof id === 'string' && id !== '')
      : []
    return await withAgentLogLock(async () => {
      const state = await loadAgentLogState()
      if (!agentLogEnabledFor(state, key)) {
        return { ok: false, code: 'not-enabled', message: 'Логирование выключено' }
      }
      const result = await importAgentLogIdsLocked(state, workspace, ids)
      return { ok: true, text: JSON.stringify({ ok: true, ...result }) }
    })
  }
  if (op === 'notice') {
    return await withAgentLogLock(async () => {
      const state = await loadAgentLogState()
      state.noticeSeen = true
      await saveAgentLogState()
      return { ok: true, text: JSON.stringify({ ok: true, notice: false }) }
    })
  }
  return { ok: false, code: 'invalid-request', message: 'Неизвестная операция' }
}

/** Connection ids currently attached to one canonical workspace. */
export async function attachedConnectionIds(workspace) {
  const target = await canonicalWorkspace(workspace)
  if (target === '') return new Set()
  const doc = await loadConnections()
  return new Set(doc.connections
    .filter((connection) => isConnectionAttachedToWorkspace(connection, target))
    .map((connection) => connection.id))
}

function shellQuote(value) {
  return `'${String(value).replace(/'/g, `'\\''`)}'`
}

/** Run one command on the record's connection; no log, no sudo handling. */
function runRemoteCommand(record, command, options = {}) {
  return new Promise((resolve) => {
    let settled = false
    let stream
    let timer
    const out = []
    const err = []
    let bytes = 0
    let truncated = false
    const timeoutMs = Math.min(EXEC_TIMEOUT_MAX, Math.max(1000, Number(options.timeoutMs) || EXEC_TIMEOUT_DEFAULT))
    const finish = (code) => {
      if (settled) return
      settled = true
      if (timer !== undefined) clearTimeout(timer)
      resolve({
        ok: true,
        code: typeof code === 'number' ? code : null,
        stdout: Buffer.concat(out).toString('utf8'),
        stderr: Buffer.concat(err).toString('utf8'),
        truncated,
      })
    }
    const failExec = (code, message) => {
      if (settled) return
      settled = true
      if (timer !== undefined) clearTimeout(timer)
      resolve({ ok: false, code, message })
    }
    const append = (target, chunk) => {
      if (truncated) return
      const data = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk))
      const room = EXEC_OUTPUT_LIMIT - bytes
      if (data.length > room) {
        if (room > 0) {
          target.push(data.subarray(0, room))
          bytes += room
        }
        truncated = true
        try { stream?.close() } catch { /* already closed */ }
        return
      }
      target.push(data)
      bytes += data.length
    }
    try {
      record.client.exec(command, (error, channel) => {
        if (error) {
          failExec('exec-failed', String(error.message ?? error))
          return
        }
        stream = channel
        channel.on('data', (chunk) => append(out, chunk))
        channel.stderr.on('data', (chunk) => append(err, chunk))
        channel.on('close', (code) => finish(code))
        channel.on('error', (error) => failExec('exec-failed', String(error.message ?? error)))
        if (options.stdin !== undefined) {
          try {
            channel.write(options.stdin)
            channel.end()
          } catch { /* the channel closed before the password was sent */ }
        }
      })
      timer = setTimeout(() => {
        try { stream?.close() } catch { /* already closed */ }
        failExec('timeout', `Команда не завершилась за ${timeoutMs} мс`)
      }, timeoutMs)
    } catch (error) {
      failExec('exec-failed', String(error.message ?? error))
    }
  })
}

function applyExecResult(entry, result) {
  entry.running = false
  entry.finishedAt = new Date().toISOString()
  entry.code = result.code ?? null
  entry.stdout = result.stdout ?? ''
  entry.stderr = result.stderr ?? ''
  entry.truncated = result.truncated === true
}

function execResultResponse(entry) {
  return {
    ok: true,
    text: JSON.stringify({
      id: entry.id,
      command: entry.command,
      exitCode: entry.code,
      stdout: entry.stdout,
      stderr: entry.stderr,
      truncated: entry.truncated,
      durationMs: Date.parse(entry.finishedAt) - Date.parse(entry.startedAt),
    }),
  }
}

function failEntry(entry, code, message) {
  entry.running = false
  entry.awaitingPassword = false
  entry.finishedAt = new Date().toISOString()
  entry.error = code
  if (message !== undefined) entry.message = message
}

/** Run a command and finish the given log entry. */
async function runEntry(entry, record, command, timeoutMs) {
  const result = await runRemoteCommand(record, command, { timeoutMs })
  if (!result.ok) {
    failEntry(entry, result.code ?? 'exec-failed', result.message)
    await logAgentEntry(entry)
    return { ok: false, code: result.code ?? 'exec-failed', message: result.message }
  }
  applyExecResult(entry, result)
  await logAgentEntry(entry)
  return execResultResponse(entry)
}

function armSudoTimeout(entryId, pending) {
  pending.timer = setTimeout(() => {
      pendingSudo.delete(entryId)
      failEntry(pending.entry, 'sudo-password-timeout', 'Пароль sudo не введён')
      void logAgentEntry(pending.entry)
      pending.resolve({ ok: false, code: 'sudo-password-timeout', message: 'Пароль sudo не введён' })
  }, SUDO_WAIT_MS)
}

/**
 * Run one command in a connected session and capture its output. Every call is
 * kept in the in-memory log the BPND panel shows. With `sudo: true` the command
 * runs as root: the panel asks the user for the password, the host passes it to
 * `sudo -S` through stdin and never stores or logs it.
 */
export async function execAction(id, payload) {
  if (!validId(id)) return { ok: false, code: 'invalid', message: 'Некорректный id' }
  const access = await checkAttached(id, payload?.workspace)
  if (!access.ok) return access
  const record = records.get(id)
  if (!record || !record.client) {
    return { ok: false, code: 'not-connected', message: 'Нет активного SSH-соединения' }
  }
  const command = typeof payload?.command === 'string' ? payload.command : ''
  if (command.trim() === '') return { ok: false, code: 'invalid-command', message: 'Пустая команда' }
  const timeoutMs = Math.min(EXEC_TIMEOUT_MAX, Math.max(1000, Number(payload?.timeoutMs) || EXEC_TIMEOUT_DEFAULT))
  const sudo = payload?.sudo === true
  const entry = {
    id: `exec-${++execSeq}`,
    connectionId: id,
    workspace: access.workspace,
    command,
    sudo,
    startedAt: new Date().toISOString(),
    finishedAt: '',
    code: null,
    stdout: '',
    stderr: '',
    truncated: false,
    running: true,
    awaitingPassword: false,
    timeoutMs,
    logged: false,
  }
  recordExec(entry)
  if (!sudo) return await runEntry(entry, record, command, timeoutMs)
  // A cached sudo ticket needs no password; otherwise the panel asks for it.
  const probe = await runRemoteCommand(record, 'sudo -n true', { timeoutMs: 15000 })
  if (probe.ok && probe.code === 0) {
    return await runEntry(entry, record, `sudo -n /bin/bash -c ${shellQuote(command)}`, timeoutMs)
  }
  return await new Promise((resolve) => {
    const pending = { entry, record, resolve, timer: undefined, timeoutMs }
    pendingSudo.set(entry.id, pending)
    entry.awaitingPassword = true
    armSudoTimeout(entry.id, pending)
  })
}

/**
 * The panel submits the sudo password for one waiting command. The password is
 * used once here, sent to sudo over stdin, and never kept in the log or state.
 */
export async function submitSudoPassword(entryId, password, workspace) {
  const pending = typeof entryId === 'string' ? pendingSudo.get(entryId) : undefined
  if (pending === undefined) {
    return { ok: false, code: 'not-found', message: 'Запрос пароля уже не актуален' }
  }
  const access = await checkAttached(pending.entry.connectionId, workspace)
  if (!access.ok) return access
  if (!sameWorkspace(pending.entry.workspace, access.workspace)) {
    return { ok: false, code: 'not-attached', message: 'Команда относится к другому проекту' }
  }
  const text = typeof password === 'string' ? password : ''
  if (text === '') return { ok: false, code: 'empty-password', message: 'Пароль не введён' }
  const { entry, record, resolve, timer, timeoutMs } = pending
  clearTimeout(timer)
  const wrapped = `LC_ALL=C sudo -S -p '' /bin/bash -c ${shellQuote(entry.command)}`
  const result = await runRemoteCommand(record, wrapped, { timeoutMs, stdin: `${text}\n` })
  if (!result.ok) {
    clearTimeout(pending.timer)
    pendingSudo.delete(entryId)
    failEntry(entry, result.code ?? 'exec-failed', result.message)
    await logAgentEntry(entry)
    resolve({ ok: false, code: result.code ?? 'exec-failed', message: result.message })
    return { ok: false, code: result.code ?? 'exec-failed', message: result.message }
  }
  // sudo writes "Sorry, try again." on a wrong password and runs nothing.
  if (/Sorry, try again|incorrect password attempts|no password was provided/iu.test(result.stderr ?? '')) {
    armSudoTimeout(entryId, pending)
    return { ok: false, code: 'wrong-password', message: 'Неверный пароль sudo' }
  }
  clearTimeout(pending.timer)
  pendingSudo.delete(entryId)
  entry.awaitingPassword = false
  applyExecResult(entry, result)
  await logAgentEntry(entry)
  resolve(execResultResponse(entry))
  return { ok: true, text: JSON.stringify({ ok: true }) }
}

/** The user dismissed the password prompt of one waiting command. */
export async function cancelSudoPassword(entryId, workspace) {
  const pending = typeof entryId === 'string' ? pendingSudo.get(entryId) : undefined
  if (pending === undefined) return { ok: true, text: JSON.stringify({ ok: true }) }
  const access = await checkAttached(pending.entry.connectionId, workspace)
  if (!access.ok) return access
  if (!sameWorkspace(pending.entry.workspace, access.workspace)) {
    return { ok: false, code: 'not-attached', message: 'Команда относится к другому проекту' }
  }
  clearTimeout(pending.timer)
  pendingSudo.delete(entryId)
  failEntry(pending.entry, 'cancelled', 'Ввод пароля отменён')
  await logAgentEntry(pending.entry)
  pending.resolve({ ok: false, code: 'cancelled', message: 'Ввод пароля отменён' })
  return { ok: true, text: JSON.stringify({ ok: true }) }
}

function cancelPendingSudo(connectionId, code, message, workspace) {
  let cancelled = 0
  for (const [entryId, pending] of [...pendingSudo]) {
    if (connectionId !== undefined && pending.entry.connectionId !== connectionId) continue
    if (workspace !== undefined && !sameWorkspace(pending.entry.workspace, workspace)) continue
    clearTimeout(pending.timer)
    pendingSudo.delete(entryId)
    failEntry(pending.entry, code, message)
    void logAgentEntry(pending.entry)
    pending.resolve({ ok: false, code, message })
    cancelled += 1
  }
  return cancelled
}

async function handle(action, body) {
  switch (action) {
    case 'list': return await list(body)
    case 'consent': return await acceptConsent()
    case 'create': return await create(body)
    case 'update': return await update(body)
    case 'bootstrap-key': return await bootstrapKey(body.id, body)
    case 'connect': {
      if (!validId(body.id)) return { ok: false, error: 'invalid', message: 'Некорректный id' }
      return await connect(body.id, body)
    }
    case 'disconnect': {
      if (!validId(body.id)) return { ok: false, error: 'invalid', message: 'Некорректный id' }
      return await disconnect(body.id)
    }
    case 'hostkey': {
      if (!validId(body.id)) return { ok: false, error: 'invalid', message: 'Некорректный id' }
      return await acceptHostKey(body.id, body.fingerprint, body.replace === true)
    }
    case 'generate-key': {
      if (!validId(body.id)) return { ok: false, error: 'invalid', message: 'Некорректный id' }
      const doc = await loadConnections()
      const connection = doc.connections.find((item) => item.id === body.id)
      if (connection === undefined) return { ok: false, error: 'not-found', message: 'Подключение не найдено' }
      return await generateKey(body.id, connection, body)
    }
    case 'import-key': {
      if (!validId(body.id)) return { ok: false, error: 'invalid', message: 'Некорректный id' }
      const doc = await loadConnections()
      const connection = doc.connections.find((item) => item.id === body.id)
      if (connection === undefined) return { ok: false, error: 'not-found', message: 'Подключение не найдено' }
      return await importKey(body.id, connection, body)
    }
    case 'delete': {
      if (!validId(body.id)) return { ok: false, error: 'invalid', message: 'Некорректный id' }
      return await removeConnection(body.id, body.confirm === true)
    }
    case 'fs': {
      if (!validId(body.id)) return { ok: false, error: 'invalid', message: 'Некорректный id' }
      if (body.resource === true) {
        // The chat resource model resolves `dsh-resource://ssh/<connectionId>/…`
        // addresses without a session context, so its read-only stat cannot name
        // a project. It stays available for a session attached to any project;
        // opening the file itself always goes through the project-scoped panel.
        if (body.sub !== 'stat') return { ok: false, code: 'forbidden', message: 'Недопустимая операция' }
        const connection = await getConnection(body.id)
        if (connection === undefined) {
          return { ok: false, code: 'not-found', message: 'SSH-подключение не найдено' }
        }
        if (connection.attachments.length === 0) {
          return { ok: false, code: 'not-attached', message: 'SSH-сессия не привязана к проекту' }
        }
        return await fsAction(body.id, body)
      }
      const access = await checkAttached(body.id, body.workspace)
      if (!access.ok) return access
      return await fsAction(body.id, body)
    }
    case 'terminal-open': {
      if (!validId(body.id)) return { ok: false, error: 'invalid', message: 'Некорректный id' }
      const access = await checkAttached(body.id, body.workspace)
      if (!access.ok) return access
      try {
        const terminal = await openTerminal(body.id, body.cols, body.rows, access.workspace)
        return { ok: true, text: JSON.stringify({ terminalId: terminal.id }) }
      } catch (error) {
        return { ok: false, error: error?.code ?? 'shell-failed', message: error?.message }
      }
    }
    case 'terminal-read': {
      const workspace = await canonicalWorkspace(body.workspace)
      if (workspace === '') return { ok: false, code: 'workspace-required', message: 'Не указан проект' }
      const result = readTerminal(body.terminalId, body.cursor, workspace)
      return result.ok ? result : { ok: false, code: result.code, error: result.code }
    }
    case 'terminal-input': {
      const workspace = await canonicalWorkspace(body.workspace)
      if (workspace === '') return { ok: false, code: 'workspace-required', message: 'Не указан проект' }
      const result = writeTerminal(body.terminalId, body.data, workspace)
      return result.ok ? result : { ok: false, code: result.code, error: result.code }
    }
    case 'terminal-resize': {
      const workspace = await canonicalWorkspace(body.workspace)
      if (workspace === '') return { ok: false, code: 'workspace-required', message: 'Не указан проект' }
      const result = resizeTerminal(body.terminalId, body.cols, body.rows, workspace)
      return result.ok ? result : { ok: false, code: result.code, error: result.code }
    }
    case 'terminal-close': {
      const workspace = await canonicalWorkspace(body.workspace)
      if (workspace === '') return { ok: false, code: 'workspace-required', message: 'Не указан проект' }
      return closeTerminal(body.terminalId, workspace)
    }
    case 'exec': {
      if (!validId(body.id)) return { ok: false, error: 'invalid', message: 'Некорректный id' }
      return await execAction(body.id, body)
    }
    case 'exec-log': {
      const workspace = await canonicalWorkspace(body.workspace)
      if (workspace === '') return { ok: true, text: JSON.stringify({ entries: [] }) }
      // A command belongs to the project it ran in and stays visible only while
      // its session is still attached there; detaching hides it, re-attaching to
      // the same project brings the history back, another project never sees it.
      const attached = await attachedConnectionIds(workspace)
      const entries = attached.size === 0
        ? []
        : execLogSnapshot(body.sinceId, workspace).filter((entry) => attached.has(entry.connectionId))
      return { ok: true, text: JSON.stringify({ entries }) }
    }
    case 'agent-log': return await agentLogAction(body)
    case 'exec-sudo': {
      return await submitSudoPassword(body.entryId, body.password, body.workspace)
    }
    case 'exec-sudo-cancel': {
      return await cancelSudoPassword(body.entryId, body.workspace)
    }
    default:
      return { ok: false, error: 'unknown-action', message: 'Неизвестная операция' }
  }
}

/**
 * Create the HTTP handler for `POST /bpnd-ide/ssh`.
 * @param token - the per-process UI bridge token; the client sends it back.
 * @param workspaceOfSession - optional resolver from the calling DSH session id
 * to its canonical workspace; when given, the project of a panel request is
 * derived from the session and a workspace sent by the client is ignored. The
 * global SSH-sessions block sends no session id and keeps its unscoped `list`.
 */
export function createSshHost(token, workspaceOfSession) {
  return async (req, res) => {
    try {
      if (!sameOrigin(req)) {
        send(res, 403, { ok: false, error: 'forbidden' })
        return
      }
      if (req.method !== 'POST' || req.headers['x-bpnd-token'] !== token) {
        send(res, 403, { ok: false, error: 'forbidden' })
        return
      }
      const body = await readBody(req)
      const action = typeof body.action === 'string' ? body.action : ''
      const header = req.headers['x-bpnd-debug-id']
      const trace = debugEnabled()
      const traceMeta = trace ? {
        requestId: typeof header === 'string' && header !== '' ? header.slice(0, 100) : undefined,
        action: action.slice(0, 80),
        op: typeof body.op === 'string' ? body.op.slice(0, 80) : undefined,
        sub: typeof body.sub === 'string' ? body.sub.slice(0, 80) : undefined,
        id: typeof body.id === 'string' ? body.id.slice(0, 80) : undefined,
        terminalId: typeof body.terminalId === 'string' ? body.terminalId.slice(0, 80) : undefined,
        sessionId: typeof body.sessionId === 'string' ? body.sessionId.slice(0, 100) : undefined,
        bodyBytes: Buffer.byteLength(JSON.stringify(body)),
      } : undefined
      const traceStarted = trace ? performance.now() : 0
      if (trace) debugLog('ssh.request.start', traceMeta)
      if (typeof workspaceOfSession === 'function') {
        const sessionId = typeof body.sessionId === 'string' ? body.sessionId : ''
        if (sessionId !== '') {
          let workspace = ''
          try { workspace = await workspaceOfSession(sessionId) } catch { workspace = '' }
          // An unresolved session gets an empty project: project-scoped calls
          // fail closed and `list` shows only unbound sessions.
          body.workspace = typeof workspace === 'string' ? workspace : ''
        } else {
          // No session: the global manager path. Project actions then see no
          // project and fail closed; `list` stays unscoped for the manager.
          delete body.workspace
        }
      }
      try {
        const result = await handle(action, body)
        if (trace) {
          debugLog('ssh.request.end', {
            ...traceMeta,
            durationMs: Math.round(performance.now() - traceStarted),
            ok: result?.ok !== false,
            errorCode: typeof result?.error === 'string' ? result.error : undefined,
            resultBytes: typeof result?.text === 'string' ? result.text.length : 0,
          })
        }
        send(res, 200, result)
      } catch (error) {
        if (trace) debugError('ssh.request.error', error, { ...traceMeta, durationMs: Math.round(performance.now() - traceStarted) })
        throw error
      }
    } catch (error) {
      if (error && error.message === 'body-too-large') {
        send(res, 413, { ok: false, error: 'too-large' })
        return
      }
      console.warn('[bpnd-ide] ssh request failed', error)
      send(res, 500, { ok: false, error: 'internal', message: String(error && error.message ? error.message : error) })
    }
  }
}

/** Small, content-free counters for the opt-in host heartbeat. */
export function sshDebugStats() {
  let connectedRecords = 0
  for (const record of records.values()) if (record.client !== undefined) connectedRecords += 1
  let activeTerminals = 0
  for (const terminal of terminals.values()) if (!terminal.closed) activeTerminals += 1
  let execLogEntries = 0
  for (const entries of execLogs.values()) execLogEntries += entries.length
  return {
    connectionRecords: records.size,
    connectedRecords,
    liveClients: liveClients.size,
    terminalRecords: terminals.size,
    activeTerminals,
    pendingSudo: pendingSudo.size,
    execLogWorkspaces: execLogs.size,
    execLogEntries,
  }
}

export const __internals = {
  ROOT,
  validId,
  sanitizeConnection,
  splitPublicKey,
  authorizedKeysContains,
  authorizedKeyAddition,
  appendAuthorizedKey,
  publicKeyEntry,
  friendlyError,
  bootstrapKey,
  ensureAuthorizedKey,
  attemptSession,
  disconnect,
  generateKey,
  importKey,
  create,
  removeConnection,
  list,
  handle,
  liveClients,
  terminals,
  records,
  closeAllSshSessions,
  fsAction,
  execAction,
  execLogSnapshot,
  agentLogAction,
  submitSudoPassword,
  cancelSudoPassword,
  resolveRemotePath,
  homePlatform,
  parseWindowsDriveList,
  parseWindowsBootstrapInfo,
  windowsAdministratorsKeysFile,
  decodeRemoteFile,
  encodeRemoteFile,
  textFingerprint,
  detectEol,
  ownPackage,
  resolveProfileDir,
  latestInstallOperation,
  packageEntrySignature,
  computeInstallIdentity,
  currentInstallIdentity,
  resetInstallIdentityCache,
  consentSatisfied,
  readConsent,
  acceptConsent,
  sshDebugStats,
}
