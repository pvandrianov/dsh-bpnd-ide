/**
 * Agent tool of the SSH layer: `bpnd_ssh`.
 *
 * The panel and the model must call the same implementation, so uploads and
 * downloads reuse the copy providers of `src/copy.js`, text writes reuse the
 * SFTP actions of `src/ssh-host.js`, and the project binding is read through
 * `src/ssh-binding.js`. The tool only sees sessions attached to the calling
 * Session's workspace: a connection that is merely connected stays invisible.
 *
 * Local paths follow the local user's own permissions; nothing extra is
 * restricted. Remote paths are absolute or start with `~/`.
 */
import { createHash } from 'node:crypto'
import { realpath } from 'node:fs/promises'
import { isAbsolute, join, resolve } from 'node:path'
import { createLocalProvider, createSftpProvider } from './copy.js'
import { CONNECTION_ID_RE, readBinding } from './ssh-binding.js'
import { fsAction, getConnection, listConnections, sameWorkspace, withRemote } from './ssh-host.js'

export const TOOL_NAME = 'bpnd_ssh'

/** Largest file moved by upload, download or hash, in bytes. */
const MAX_TRANSFER = 128 * 1024 * 1024

/** Largest file `read` returns whole, in bytes. */
const MAX_READ = 4 * 1024 * 1024

function sha256(bytes) {
  return createHash('sha256').update(bytes).digest('hex')
}

function fail(code, message) {
  return { ok: false, code, message }
}

function reason(error) {
  return String(error && error.message ? error.message : error)
}

/**
 * Resolve one remote path the same way the panel does: `~/x` and relative
 * paths land in the remote home, absolute POSIX and Windows paths stay as is.
 */
export function resolveRemoteTarget(home, value) {
  const base = String(home).replace(/\/+$/u, '')
  const windows = /^[A-Za-z]:\//u.test(String(home))
  let path = String(value ?? '').replace(/\\/gu, '/')
  if (path === '' || path === '~') return base
  if (path.startsWith('~/')) path = base + path.slice(1)
  else if (path.startsWith('~')) throw new Error('unsupported home: ' + path)
  if (/^[A-Za-z]:\//u.test(path)) return path.replace(/\/+$/u, '')
  if (windows && path.startsWith('/') && /^\/[A-Za-z]:\//u.test(path)) return path.slice(1).replace(/\/+$/u, '')
  if (path.startsWith('/')) return path === '/' ? '/' : path.replace(/\/+$/u, '')
  return base + '/' + path.replace(/^\.?\//u, '')
}

/** Profiles attached to one workspace, with their live state. */
export async function attachedConnections(workspaceBase) {
  const binding = await readBinding(workspaceBase)
  if (binding.ssh.length === 0) return []
  const ids = new Set(binding.ssh.map((item) => item.connectionId))
  const values = []
  for (const profile of await listConnections()) {
    if (!ids.has(profile.id)) continue
    if (profile.attachedWorkspace !== '' && !sameWorkspace(profile.attachedWorkspace, workspaceBase)) continue
    values.push(profile)
  }
  return values
}

/** Whether one profile is attached to this workspace. */
export async function isAttached(workspaceBase, connectionId) {
  if (typeof connectionId !== 'string' || !CONNECTION_ID_RE.test(connectionId)) return false
  const connection = await getConnection(connectionId)
  if (connection === undefined) return false
  if (connection.attachedWorkspace === '') return false
  if (!sameWorkspace(connection.attachedWorkspace, workspaceBase)) return false
  const binding = await readBinding(workspaceBase)
  return binding.ssh.some((item) => item.connectionId === connectionId)
}

/**
 * Copy one local file to a remote target over the given providers.
 * `target.write` creates missing parent folders.
 */
export async function uploadFile({ source, target, sourcePath, targetPath, replace }) {
  const info = await source.stat(sourcePath)
  if (info === undefined) return fail('not-found', 'Локальный файл не найден: ' + sourcePath)
  if (info.kind !== 'file') return fail('not-file', 'Локальный путь не файл: ' + sourcePath)
  if (info.size > MAX_TRANSFER) return fail('too-large', 'Файл больше ' + MAX_TRANSFER + ' байт')
  let dest = targetPath
  const before = await target.stat(dest)
  if (before !== undefined && before.kind === 'dir') dest = target.join(dest, source.basename(sourcePath))
  const existing = before !== undefined && before.kind === 'dir' ? await target.stat(dest) : before
  if (existing !== undefined && existing.kind !== 'file') return fail('target-not-file', 'Цель не файл: ' + dest)
  if (existing !== undefined && replace !== true) {
    return fail('exists', 'На сервере уже есть ' + dest + '. Повторите с replace: true, чтобы заменить.')
  }
  const bytes = await source.read(sourcePath)
  await target.write(dest, bytes)
  return { ok: true, path: dest, bytes: bytes.length, sha256: sha256(bytes) }
}

/** Copy one remote file to a local target over the given providers. */
export async function downloadFile({ source, target, sourcePath, targetPath, replace }) {
  const info = await source.stat(sourcePath)
  if (info === undefined) return fail('not-found', 'Удалённый файл не найден: ' + sourcePath)
  if (info.kind !== 'file') return fail('not-file', 'Удалённый путь не файл: ' + sourcePath)
  if (info.size > MAX_TRANSFER) return fail('too-large', 'Файл больше ' + MAX_TRANSFER + ' байт')
  let dest = targetPath
  const before = await target.stat(dest)
  if (before !== undefined && before.kind === 'dir') dest = target.join(dest, source.basename(sourcePath))
  const existing = before !== undefined && before.kind === 'dir' ? await target.stat(dest) : before
  if (existing !== undefined && existing.kind !== 'file') return fail('target-not-file', 'Цель не файл: ' + dest)
  if (existing !== undefined && replace !== true) {
    return fail('exists', 'Локально уже есть ' + dest + '. Повторите с replace: true, чтобы заменить.')
  }
  const bytes = await source.read(sourcePath)
  await target.write(dest, bytes)
  return { ok: true, path: dest, bytes: bytes.length, sha256: sha256(bytes) }
}

/** SHA-256 of one remote file, read through its provider. */
export async function hashRemoteFile(provider, path) {
  const info = await provider.stat(path)
  if (info === undefined) return fail('not-found', 'Удалённый файл не найден: ' + path)
  if (info.kind !== 'file') return fail('not-file', 'Удалённый путь не файл: ' + path)
  if (info.size > MAX_TRANSFER) return fail('too-large', 'Файл больше ' + MAX_TRANSFER + ' байт')
  const bytes = await provider.read(path)
  return { ok: true, path, bytes: bytes.length, sha256: sha256(bytes) }
}

function decodeText(bytes) {
  try {
    return { encoding: 'utf8', text: new TextDecoder('utf-8', { fatal: true }).decode(bytes) }
  } catch {
    return { encoding: 'base64', text: Buffer.from(bytes).toString('base64') }
  }
}

async function workspaceOf(ctx, exec) {
  const sessionId = exec?.agent?.id
  if (typeof sessionId !== 'string') return undefined
  let session
  try {
    session = ctx.sessions?.get(sessionId)
  } catch {
    return undefined
  }
  const cwd = session?.header?.cwd
  if (typeof cwd !== 'string' || cwd === '') return undefined
  const base = resolve(cwd)
  try {
    return await realpath(base)
  } catch {
    return base
  }
}

async function fsCall(id, payload) {
  const result = await fsAction(id, payload)
  if (!result || result.ok !== true) {
    return fail(result?.code ?? 'failed', result?.message ?? result?.code ?? 'Операция не выполнена')
  }
  let value
  try {
    value = result.text === undefined ? {} : JSON.parse(result.text)
  } catch {
    return fail('failed', 'Некорректный ответ удалённой стороны')
  }
  return { ok: true, ...value }
}

async function readRemote(id, args) {
  const remotePath = typeof args.path === 'string' ? args.path : ''
  if (remotePath === '') return fail('invalid-path', 'Укажите path')
  return await withRemote(id, async (remote) => {
    const provider = createSftpProvider(remote)
    const path = resolveRemoteTarget(remote.home, remotePath)
    const info = await provider.stat(path)
    if (info === undefined) return fail('not-found', 'Удалённый файл не найден: ' + path)
    if (info.kind !== 'file') return fail('not-file', 'Удалённый путь не файл: ' + path)
    if (info.size > MAX_READ) {
      return fail('too-large', 'Файл ' + info.size + ' байт; используйте download или увеличьте путь чтения')
    }
    const bytes = await provider.read(path)
    const decoded = decodeText(bytes)
    return { ok: true, path, bytes: bytes.length, encoding: decoded.encoding, text: decoded.text }
  })
}

async function hashRemote(id, args) {
  const remotePath = typeof args.path === 'string' ? args.path : ''
  if (remotePath === '') return fail('invalid-path', 'Укажите path')
  return await withRemote(id, async (remote) => {
    const provider = createSftpProvider(remote)
    return await hashRemoteFile(provider, resolveRemoteTarget(remote.home, remotePath))
  })
}

async function upload(workspace, id, args) {
  const local = typeof args.localPath === 'string' ? args.localPath.trim() : ''
  if (local === '') return fail('invalid-path', 'Укажите localPath')
  const sourcePath = isAbsolute(local) ? local : resolve(workspace, local)
  return await withRemote(id, async (remote) => {
    const source = createLocalProvider()
    const target = createSftpProvider(remote)
    const dest = typeof args.remotePath === 'string' && args.remotePath !== ''
      ? resolveRemoteTarget(remote.home, args.remotePath)
      : target.join(remote.home, source.basename(sourcePath))
    return await uploadFile({
      source,
      target,
      sourcePath,
      targetPath: dest,
      replace: args.replace === true,
    })
  })
}

async function download(workspace, id, args) {
  const remotePath = typeof args.remotePath === 'string' ? args.remotePath.trim() : ''
  if (remotePath === '') return fail('invalid-path', 'Укажите remotePath')
  const local = typeof args.localPath === 'string' ? args.localPath.trim() : ''
  return await withRemote(id, async (remote) => {
    const source = createSftpProvider(remote)
    const target = createLocalProvider()
    const resolved = resolveRemoteTarget(remote.home, remotePath)
    const dest = local === ''
      ? join(workspace, source.basename(resolved))
      : (isAbsolute(local) ? local : resolve(workspace, local))
    return await downloadFile({
      source,
      target,
      sourcePath: resolved,
      targetPath: dest,
      replace: args.replace === true,
    })
  })
}

async function executeTool(ctx, args, exec) {
  const action = typeof args?.action === 'string' ? args.action : ''
  if (action === '') return fail('invalid-action', 'Укажите action')
  const workspace = await workspaceOf(ctx, exec)
  if (workspace === undefined) return fail('no-workspace', 'У этой сессии нет папки workspace')

  let attached
  try {
    attached = await attachedConnections(workspace)
  } catch (error) {
    return fail('unavailable', reason(error))
  }

  if (action === 'sessions') {
    return {
      ok: true,
      workspace,
      sessions: attached.map((connection) => ({
        id: connection.id,
        title: connection.title,
        user: connection.user,
        host: connection.host,
        port: connection.port,
        state: connection.state,
        attachedAt: connection.attachedAt,
      })),
    }
  }

  const id = typeof args.connection === 'string' ? args.connection.trim() : ''
  if (id === '' || !CONNECTION_ID_RE.test(id)) {
    return fail('invalid-connection', 'Укажите connection — id из action sessions')
  }
  const connection = attached.find((item) => item.id === id)
  if (connection === undefined) {
    return fail('not-attached', 'Эта сессия не привязана к текущему проекту. Привяжите её в панели BPND IDE.')
  }
  if (connection.state !== 'connected') {
    return fail('not-connected', 'Сессия не подключена. Подключите её в блоке SSH-сессий BPND IDE и повторите.')
  }

  try {
    if (action === 'stat') return await fsCall(id, { sub: 'stat', path: args.path })
    if (action === 'list') return await fsCall(id, { sub: 'list', path: args.path })
    if (action === 'write') {
      if (typeof args.text !== 'string') return fail('invalid-text', 'Укажите text')
      return await fsCall(id, {
        sub: 'write',
        path: args.path,
        content: args.text,
        expectedHash: args.expectedHash,
        force: args.force === true,
      })
    }
    if (action === 'read') return await readRemote(id, args)
    if (action === 'hash') return await hashRemote(id, args)
    if (action === 'upload') return await upload(workspace, id, args)
    if (action === 'download') return await download(workspace, id, args)
  } catch (error) {
    const code = error && typeof error.code === 'string' ? error.code : 'failed'
    return fail(code, reason(error))
  }

  return fail('invalid-action', 'Неизвестное действие: ' + action)
}

const ACTION_KIND = {
  sessions: 'read',
  list: 'read',
  stat: 'read',
  read: 'read',
  hash: 'read',
  write: 'edit',
  upload: 'edit',
  download: 'edit',
}

/** Tool definition registered in the Host scope of the plugin. */
export function createSshTool(ctx) {
  return {
    name: TOOL_NAME,
    description: [
      'Work with the SSH sessions that BPND IDE has attached to the current project.',
      'Call `sessions` first: it lists attached connections with their state and ids;',
      'only attached sessions are visible, and only connected ones accept calls.',
      'Remote paths are absolute or start with `~/`.',
      '`upload` moves a local file to the server over SFTP, `download` brings one back,',
      '`read` returns text, `hash` returns the remote SHA-256, `write` saves text.',
      'Local paths follow the local user permissions; a relative path resolves from the workspace.',
      'Passwords are never stored: connect a disconnected session in the BPND IDE panel first.',
    ].join(' '),
    parameters: {
      type: 'object',
      properties: {
        action: {
          type: 'string',
          enum: ['sessions', 'list', 'stat', 'read', 'hash', 'write', 'upload', 'download'],
          description: 'Operation. `sessions` needs nothing else; every other action needs `connection`.',
        },
        connection: {
          type: 'string',
          description: 'Connection id from `sessions`. Must be attached to this workspace and connected.',
        },
        path: {
          type: 'string',
          description: 'Remote path for `list`, `stat`, `read` and `hash`; absolute or starting with `~/`.',
        },
        remotePath: {
          type: 'string',
          description: 'Remote file path for `upload` (a folder or the exact file name) and `download`. Defaults to the home folder.',
        },
        localPath: {
          type: 'string',
          description: 'Local file path for `upload` and `download`; absolute, or relative to the workspace.',
        },
        text: {
          type: 'string',
          description: 'Full text for `write`.',
        },
        expectedHash: {
          type: 'string',
          description: 'For `write`: the hash returned by the previous read; a mismatch fails the write.',
        },
        force: {
          type: 'boolean',
          description: 'For `write`: save even when `expectedHash` does not match.',
        },
        replace: {
          type: 'boolean',
          description: 'For `upload` and `download`: replace an existing file instead of failing with `exists`.',
        },
      },
      required: ['action'],
      additionalProperties: false,
    },
    output: {
      schema: {
        type: 'object',
        properties: {
          ok: { type: 'boolean' },
          code: { type: 'string' },
          message: { type: 'string' },
          path: { type: 'string' },
          bytes: { type: 'number' },
          sha256: { type: 'string' },
          encoding: { type: 'string' },
          text: { type: 'string' },
          workspace: { type: 'string' },
          sessions: { type: 'array', items: { type: 'object', additionalProperties: true } },
          entries: { type: 'array', items: { type: 'object', additionalProperties: true } },
          kind: { type: 'string' },
          size: { type: 'number' },
        },
        additionalProperties: true,
      },
      render(_args, value) {
        return [{ type: 'text', text: JSON.stringify(value, null, 2) }]
      },
    },
    timeoutMs: 120000,
    isConcurrencySafe: () => false,
    presentCall(args) {
      const action = typeof args?.action === 'string' ? args.action : 'ssh'
      return {
        card: 'generic',
        title: 'bpnd_ssh: ' + action,
        kind: ACTION_KIND[action] ?? 'other',
        rawInput: args,
      }
    },
    execute: (args, exec) => executeTool(ctx, args, exec),
  }
}
