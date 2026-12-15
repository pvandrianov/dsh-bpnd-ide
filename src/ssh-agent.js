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
import { copyItem, createLocalProvider, createSftpProvider, scanCopy } from './copy.js'
import { CONNECTION_ID_RE, readBinding } from './ssh-binding.js'
import { execAction, fsAction, getConnection, listConnections, sameWorkspace, withRemote } from './ssh-host.js'

export const TOOL_NAME = 'bpnd_ssh'

/** Largest file moved by upload, download or hash, in bytes. */
const MAX_TRANSFER = 128 * 1024 * 1024

/** Largest file `read` returns whole, in bytes. */
const MAX_READ = 4 * 1024 * 1024

/** Limits of one remote search. */
const SEARCH_LIMIT = {
  files: 400,
  depth: 12,
  fileBytes: 1024 * 1024,
  bytes: 8 * 1024 * 1024,
  results: 200,
}

/** Folder names a search never descends into. */
const SEARCH_SKIP = new Set(['node_modules', '.git', '.cache'])

/** Largest number of items one `copy` moves. */
const COPY_LIMIT = 1000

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

/**
 * Match one needle in text, one result per line.
 * @param text - text to scan.
 * @param query - literal or regular expression, depending on `regex`.
 * @param options - case sensitivity, regex mode and the result cap.
 * @returns line matches, or null for an unusable regular expression.
 */
export function searchText(text, query, options = {}) {
  const maxResults = Number.isInteger(options.maxResults) && options.maxResults > 0
    ? options.maxResults
    : SEARCH_LIMIT.results
  const caseSensitive = options.caseSensitive === true
  const lines = String(text).split('\n')
  const matches = []
  if (options.regex === true) {
    let re
    try {
      re = new RegExp(query, caseSensitive ? 'u' : 'iu')
    } catch {
      return null
    }
    for (let index = 0; index < lines.length && matches.length < maxResults; index += 1) {
      const line = lines[index].replace(/\r$/u, '')
      if (re.test(line)) matches.push({ line: index + 1, text: line.slice(0, 300) })
    }
    return matches
  }
  const needle = caseSensitive ? query : query.toLowerCase()
  for (let index = 0; index < lines.length && matches.length < maxResults; index += 1) {
    const line = lines[index].replace(/\r$/u, '')
    const hay = caseSensitive ? line : line.toLowerCase()
    if (hay.includes(needle)) matches.push({ line: index + 1, text: line.slice(0, 300) })
  }
  return matches
}

/** Search text files under one remote folder, bounded by SEARCH_LIMIT. */
async function searchRemote(id, args) {
  const query = typeof args.query === 'string' ? args.query : ''
  if (query === '') return fail('invalid-query', 'Укажите query')
  const options = {
    regex: args.regex === true,
    caseSensitive: args.caseSensitive === true,
    maxResults: Number.isInteger(args.maxResults) ? Math.min(500, Math.max(1, args.maxResults)) : SEARCH_LIMIT.results,
  }
  if (searchText('', query, options) === null) return fail('invalid-query', 'Некорректное регулярное выражение')
  const start = typeof args.path === 'string' ? args.path : ''
  return await withRemote(id, async (remote) => {
    const provider = createSftpProvider(remote)
    const root = resolveRemoteTarget(remote.home, start)
    const queue = [{ path: root, depth: 0 }]
    const matches = []
    let scanned = 0
    let bytes = 0
    let truncated = false
    while (queue.length > 0 && matches.length < options.maxResults) {
      const dir = queue.shift()
      let entries
      try {
        entries = await provider.list(dir.path)
      } catch {
        continue
      }
      for (const entry of entries) {
        if (entry.kind === 'symlink') continue
        const path = provider.join(dir.path, entry.name)
        if (entry.kind === 'dir') {
          if (SEARCH_SKIP.has(entry.name) || dir.depth + 1 > SEARCH_LIMIT.depth) continue
          queue.push({ path, depth: dir.depth + 1 })
          continue
        }
        if (scanned >= SEARCH_LIMIT.files) {
          truncated = true
          break
        }
        const info = await provider.stat(path)
        if (info === undefined || info.kind !== 'file' || info.size > SEARCH_LIMIT.fileBytes) continue
        if (bytes + info.size > SEARCH_LIMIT.bytes) {
          truncated = true
          break
        }
        scanned += 1
        bytes += info.size
        let text
        try {
          text = new TextDecoder('utf-8', { fatal: true }).decode(await provider.read(path))
        } catch {
          continue
        }
        if (text.includes('\u0000')) continue
        const found = searchText(text, query, { ...options, maxResults: options.maxResults - matches.length })
        if (found === null) return fail('invalid-query', 'Некорректное регулярное выражение')
        for (const match of found) matches.push({ path, line: match.line, text: match.text })
        if (matches.length >= options.maxResults) {
          truncated = true
          break
        }
      }
    }
    return { ok: true, path: root, matches, scanned, truncated }
  })
}

/** Copy one remote file or folder into another folder of an attached session. */
async function copyRemote(sourceId, targetId, args) {
  const from = typeof args.from === 'string' ? args.from.trim() : ''
  const to = typeof args.to === 'string' ? args.to.trim() : ''
  if (from === '' || to === '') return fail('invalid-path', 'Укажите from и to')
  return await withRemote(sourceId, async (sourceRemote) => {
    const source = createSftpProvider(sourceRemote)
    const fromPath = resolveRemoteTarget(sourceRemote.home, from)
    return await withRemote(targetId, async (targetRemote) => {
      const target = createSftpProvider(targetRemote)
      const toDir = resolveRemoteTarget(targetRemote.home, to)
      const info = await source.stat(fromPath)
      if (info === undefined) return fail('not-found', 'Источник не найден: ' + fromPath)
      if (info.kind === 'file') {
        const result = await copyItem(source, target, fromPath, toDir, '', 'file', args.replace === true)
        if (result.status === 'error') return fail(result.code ?? 'copy-failed', 'Не удалось скопировать файл')
        return {
          ok: true,
          path: target.join(toDir, source.basename(fromPath)),
          status: result.status,
          bytes: result.bytes,
        }
      }
      if (info.kind !== 'dir') return fail('not-file', 'Источник не файл и не папка: ' + fromPath)
      const scan = await scanCopy(source, fromPath, target, toDir)
      if (scan.files + scan.dirs > COPY_LIMIT) return fail('too-many-items', 'Больше ' + COPY_LIMIT + ' элементов')
      let copied = 0
      let skipped = 0
      for (const item of scan.items) {
        const result = await copyItem(source, target, fromPath, toDir, item.rel, item.kind, args.replace === true)
        if (result.status === 'error') return fail(result.code ?? 'copy-failed', 'Не удалось скопировать элемент: ' + item.rel)
        if (result.status === 'skipped') skipped += 1
        else copied += 1
      }
      return {
        ok: true,
        path: scan.targetPath,
        items: copied,
        skipped,
        files: scan.files,
        dirs: scan.dirs,
        bytes: scan.bytes,
      }
    })
  })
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

/**
 * Resolve one path for the SFTP actions: `~/x` and relative paths land in the
 * session home, absolute paths stay as they are.
 */
async function absoluteRemotePath(id, value) {
  const text = typeof value === 'string' ? value : ''
  if (text === '' || !text.startsWith('~')) return text
  return await withRemote(id, async (remote) => resolveRemoteTarget(remote.home, text))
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

  let targetId = id
  if (action === 'copy') {
    const requested = typeof args.targetConnection === 'string' && args.targetConnection.trim() !== ''
      ? args.targetConnection.trim()
      : id
    const target = attached.find((item) => item.id === requested)
    if (target === undefined) return fail('not-attached', 'Целевая сессия не привязана к текущему проекту.')
    if (target.state !== 'connected') return fail('not-connected', 'Целевая сессия не подключена.')
    targetId = requested
  }

  try {
    if (action === 'stat') return await fsCall(id, { sub: 'stat', path: await absoluteRemotePath(id, args.path) })
    if (action === 'list') return await fsCall(id, { sub: 'list', path: await absoluteRemotePath(id, args.path) })
    if (action === 'mkdir') return await fsCall(id, { sub: 'mkdir', path: await absoluteRemotePath(id, args.path) })
    if (action === 'rename' || action === 'move') {
      return await fsCall(id, {
        sub: 'rename',
        from: await absoluteRemotePath(id, args.from),
        to: await absoluteRemotePath(id, args.to),
      })
    }
    if (action === 'delete') {
      if (args.confirm !== true) return fail('confirm-required', 'Удаление требует confirm: true')
      return await fsCall(id, { sub: 'delete', path: await absoluteRemotePath(id, args.path) })
    }
    if (action === 'search') return await searchRemote(id, args)
    if (action === 'copy') return await copyRemote(id, targetId, args)
    if (action === 'write') {
      if (typeof args.text !== 'string') return fail('invalid-text', 'Укажите text')
      return await fsCall(id, {
        sub: 'write',
        path: await absoluteRemotePath(id, args.path),
        content: args.text,
        expectedHash: args.expectedHash,
        force: args.force === true,
      })
    }
    if (action === 'read') return await readRemote(id, args)
    if (action === 'hash') return await hashRemote(id, args)
    if (action === 'upload') return await upload(workspace, id, args)
    if (action === 'download') return await download(workspace, id, args)
    if (action === 'exec') {
      const command = typeof args.command === 'string' ? args.command : ''
      if (command.trim() === '') return fail('invalid-command', 'Укажите command')
      const result = await execAction(id, {
        command,
        timeoutMs: args.timeoutMs,
        sudo: args.sudo === true,
        workspace,
      })
      if (!result || result.ok !== true) {
        return fail(result?.code ?? 'failed', result?.message ?? 'Команда не выполнена')
      }
      let value
      try {
        value = result.text === undefined ? {} : JSON.parse(result.text)
      } catch {
        return fail('failed', 'Некорректный ответ удалённой стороны')
      }
      return { ok: true, ...value }
    }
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
  search: 'search',
  write: 'edit',
  mkdir: 'edit',
  rename: 'move',
  move: 'move',
  delete: 'delete',
  copy: 'move',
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
      '`read` returns text, `hash` returns the remote SHA-256, `write` saves text,',
      '`search` matches lines under a remote folder, `mkdir`, `rename`/`move`, `delete`',
      'and remote-to-remote `copy` mirror the panel file actions; `delete` needs `confirm: true`.',
      '`exec` runs a shell command in the connected session and returns its exit code,',
      'stdout and stderr as `exitCode`, `stdout` and `stderr`; the command and its output also appear in the BPND IDE command log.',
      'With `sudo: true` the command runs as root: the panel asks the user for the sudo password,',
      'which is sent to sudo over stdin, never stored and never returned to the model.',
      'Local paths follow the local user permissions; a relative path resolves from the workspace.',
      'Passwords are never stored: connect a disconnected session in the BPND IDE panel first.',
    ].join(' '),
    parameters: {
      type: 'object',
      properties: {
        action: {
          type: 'string',
          enum: [
            'sessions', 'list', 'stat', 'read', 'hash', 'search', 'write',
            'mkdir', 'rename', 'move', 'delete', 'copy', 'upload', 'download', 'exec',
          ],
          description: 'Operation. `sessions` needs nothing else; every other action needs `connection`.',
        },
        connection: {
          type: 'string',
          description: 'Connection id from `sessions`. Must be attached to this workspace and connected.',
        },
        path: {
          type: 'string',
          description: 'Remote path for `list`, `stat`, `read`, `hash`, `mkdir`, `delete`; the folder to walk for `search`. Absolute or starting with `~/`.',
        },
        from: {
          type: 'string',
          description: 'Source path for `rename`, `move` and `copy`.',
        },
        to: {
          type: 'string',
          description: 'Destination path for `rename` and `move`; the destination folder for `copy`.',
        },
        targetConnection: {
          type: 'string',
          description: 'For `copy`: the destination connection id; defaults to `connection`.',
        },
        query: {
          type: 'string',
          description: 'For `search`: the text or regular expression to find.',
        },
        regex: {
          type: 'boolean',
          description: 'For `search`: treat `query` as a regular expression.',
        },
        caseSensitive: {
          type: 'boolean',
          description: 'For `search`: match case exactly.',
        },
        maxResults: {
          type: 'number',
          description: 'For `search`: stop after this many matching lines, up to 500.',
        },
        confirm: {
          type: 'boolean',
          description: 'For `delete`: pass true to confirm the destructive action.',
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
        command: {
          type: 'string',
          description: 'For `exec`: the shell command to run on the remote host.',
        },
        timeoutMs: {
          type: 'number',
          description: 'For `exec`: command timeout in milliseconds, up to 115000; default 60000.',
        },
        sudo: {
          type: 'boolean',
          description: 'For `exec`: run the command as root via sudo. The panel prompts the user for the sudo password; never put a password into `command`.',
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
          exitCode: { type: 'number' },
          stdout: { type: 'string' },
          stderr: { type: 'string' },
          truncated: { type: 'boolean' },
          durationMs: { type: 'number' },
        },
        additionalProperties: true,
      },
      render(_args, value) {
        return [{ type: 'text', text: JSON.stringify(value, null, 2) }]
      },
    },
    timeoutMs: 300000,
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
