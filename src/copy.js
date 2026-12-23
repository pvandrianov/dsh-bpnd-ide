/**
 * Copy engine shared by the IDE trees: one scan describes the source and its
 * conflicts with the destination; one item call copies a single file or folder.
 * The client drives the loop, which keeps progress and Stop possible.
 */
import { mkdir, lstat, readFile, readdir, writeFile } from 'node:fs/promises'
import { dirname, join as joinLocal } from 'node:path'

const MAX_ITEMS = 10000
const MAX_BYTES = 4 * 1024 * 1024 * 1024

function localKind(info) {
  if (info.isSymbolicLink()) return 'symlink'
  if (info.isDirectory()) return 'dir'
  if (info.isFile()) return 'file'
  return 'other'
}

export function createLocalProvider() {
  return {
    kind: 'local',
    join: (dir, name) => joinLocal(dir, name),
    dirname: (path) => dirname(path),
    basename: (path) => {
      const parts = String(path).split(/[\\/]+/u).filter(Boolean)
      return parts.length === 0 ? String(path) : parts[parts.length - 1]
    },
    async stat(path) {
      try {
        const info = await lstat(path)
        return { kind: localKind(info), size: info.isFile() ? info.size : 0, mode: info.mode }
      } catch (error) {
        if (error?.code === 'ENOENT') return undefined
        throw error
      }
    },
    async list(path) {
      const entries = await readdir(path, { withFileTypes: true })
      return entries.map((entry) => ({
        name: entry.name,
        kind: entry.isSymbolicLink() ? 'symlink' : entry.isDirectory() ? 'dir' : entry.isFile() ? 'file' : 'other',
      }))
    },
    read: (path) => readFile(path),
    async write(path, bytes, mode) {
      await mkdir(dirname(path), { recursive: true })
      await writeFile(path, bytes, mode === undefined ? undefined : { mode })
    },
    async mkdir(path) {
      await mkdir(path, { recursive: true })
    },
  }
}

function call(sftp, method, ...args) {
  return new Promise((resolve, reject) => {
    sftp[method](...args, (error, value) => {
      if (error) reject(error)
      else resolve(value)
    })
  })
}

export function sftpKind(attrs) {
  if (attrs && typeof attrs.isDirectory === 'function' && attrs.isDirectory()) return 'dir'
  if (attrs && typeof attrs.isSymbolicLink === 'function' && attrs.isSymbolicLink()) return 'symlink'
  const mode = attrs && typeof attrs.mode === 'number' ? attrs.mode : 0
  if ((mode & 0o170000) === 0o040000) return 'dir'
  if ((mode & 0o170000) === 0o120000) return 'symlink'
  return 'file'
}

function joinRemote(dir, name) {
  const text = String(dir)
  const base = text.replace(/\/+$/u, '')
  // POSIX root is the one absolute directory whose trimmed form is empty.
  // Returning just `name` here would make SFTP resolve it relative to HOME.
  if (base === '') return text.startsWith('/') ? '/' + name : name
  return base + '/' + name
}

/**
 * SFTP provider for one open remote connection. `remote` is the object yielded
 * by `withRemote` in ssh-host: `{ sftp, resolve }`.
 */
export function createSftpProvider(remote) {
  const { sftp } = remote
  return {
    kind: 'ssh',
    join: joinRemote,
    dirname: (path) => {
      const value = String(path).replace(/\/+$/u, '')
      const index = value.lastIndexOf('/')
      if (index < 0) return ''
      if (index === 0) return '/'
      return value.slice(0, index)
    },
    basename: (path) => {
      const parts = String(path).split('/').filter(Boolean)
      return parts.length === 0 ? String(path) : parts[parts.length - 1]
    },
    async stat(path) {
      try {
        const attrs = await call(sftp, 'lstat', path)
        return { kind: sftpKind(attrs), size: typeof attrs.size === 'number' ? attrs.size : 0, mode: attrs.mode }
      } catch (error) {
        if (error?.code === 2) return undefined
        throw error
      }
    },
    async list(path) {
      const entries = await call(sftp, 'readdir', path)
      return entries.map((entry) => ({
        name: entry.filename,
        kind: sftpKind(entry.attrs),
      }))
    },
    read: (path) => call(sftp, 'readFile', path),
    async write(path, bytes) {
      const parent = this.dirname(path)
      if (parent !== '' && parent !== '/') await this.mkdir(parent)
      await call(sftp, 'writeFile', path, bytes)
    },
    async mkdir(path) {
      const value = String(path).replace(/^\/([A-Za-z]:\/)/u, '$1').replace(/\/+$/u, '')
      // A drive root is already a directory and must never be passed to
      // `mkdir`: Windows OpenSSH answers that with a permission error.
      if (value === '' || value === '/' || /^[A-Za-z]:$/u.test(value)) return
      const drive = /^([A-Za-z]:)\//u.exec(value)
      if (drive !== null) {
        const parts = value.slice(drive[1].length + 1).split('/').filter(Boolean)
        let current = drive[1]
        for (const part of parts) {
          current = `${current}/${part}`
          try {
            await call(sftp, 'mkdir', current)
          } catch (error) {
            if (error?.code !== 4 && error?.code !== 11) throw error
          }
        }
        return
      }
      const absolute = value.startsWith('/')
      const parts = value.split('/').filter(Boolean)
      let current = absolute ? '/' : ''
      for (const part of parts) {
        current = current === '/' ? '/' + part : (current === '' ? part : current + '/' + part)
        try {
          await call(sftp, 'mkdir', current)
        } catch (error) {
          if (error?.code !== 4 && error?.code !== 11) throw error
        }
      }
    },
  }
}

/** Existing destination info for one relative source path. */
function destinationPath(target, rootDest, rel) {
  return rel === '' ? rootDest : target.join(rootDest, rel)
}

/**
 * Walk the source and compare it with the destination.
 * @returns `{ name, sourceKind, targetPath, items, conflicts, files, dirs, bytes, symlinks, truncated }`
 */
export async function scanCopy(source, sourcePath, target, targetDir) {
  const targetInfo = await target.stat(targetDir)
  if (targetInfo === undefined) throw Object.assign(new Error('target missing'), { code: 'target-missing' })
  if (targetInfo.kind !== 'dir') throw Object.assign(new Error('target is not a folder'), { code: 'target-not-directory' })

  const name = source.basename(sourcePath)
  const rootDest = target.join(targetDir, name)
  const items = []
  const conflicts = []
  const merges = []
  let files = 0
  let dirs = 0
  let bytes = 0
  let symlinks = 0

  const walk = async (path, rel) => {
    const info = await source.stat(path)
    if (info === undefined) throw Object.assign(new Error('source missing'), { code: 'not-found' })
    if (info.kind === 'symlink') {
      symlinks += 1
      return
    }
    if (info.kind === 'other') return
    if (items.length >= MAX_ITEMS) throw Object.assign(new Error('too many items'), { code: 'too-many-items' })
    const dest = destinationPath(target, rootDest, rel)
    let destInfo
    try {
      destInfo = await target.stat(dest)
    } catch {
      // A parent in the destination is a file, so this path cannot exist.
      destInfo = undefined
    }

    if (info.kind === 'dir') {
      dirs += 1
      items.push({ rel, kind: 'dir' })
      if (destInfo !== undefined && destInfo.kind !== 'dir') {
        conflicts.push({ rel, kind: 'type', sourceKind: 'dir', targetKind: destInfo.kind })
      } else if (destInfo !== undefined) {
        merges.push({ rel })
      }
      const entries = await source.list(path)
      entries.sort((left, right) => left.name.localeCompare(right.name, undefined, { numeric: true, sensitivity: 'base' }))
      for (const entry of entries) {
        await walk(source.join(path, entry.name), rel === '' ? entry.name : rel + '/' + entry.name)
      }
      return
    }

    files += 1
    bytes += info.size
    if (bytes > MAX_BYTES) throw Object.assign(new Error('too large'), { code: 'too-large' })
    items.push({ rel, kind: 'file', size: info.size })
    if (destInfo !== undefined) {
      if (destInfo.kind === 'dir') {
        conflicts.push({ rel, kind: 'type', sourceKind: 'file', targetKind: 'dir' })
      } else {
        conflicts.push({ rel, kind: 'file', sourceKind: 'file', targetKind: destInfo.kind })
      }
    }
  }

  await walk(sourcePath, '')
  return { name, targetPath: rootDest, items, conflicts, merges, files, dirs, bytes, symlinks }
}

/** Copy one item produced by `scanCopy`. */
export async function copyItem(source, target, sourcePath, targetDir, rel, kind, replaceAll) {
  const name = source.basename(sourcePath)
  const rootDest = target.join(targetDir, name)
  const from = rel === '' ? sourcePath : source.join(sourcePath, rel)
  const to = destinationPath(target, rootDest, rel)

  if (kind === 'dir') {
    const destInfo = await target.stat(to)
    if (destInfo !== undefined && destInfo.kind !== 'dir') return { status: 'error', code: 'type' }
    await target.mkdir(to)
    return { status: destInfo === undefined ? 'created' : 'merged' }
  }

  const info = await source.stat(from)
  if (info === undefined) return { status: 'error', code: 'not-found' }
  if (info.kind !== 'file') return { status: 'error', code: 'type' }
  const destInfo = await target.stat(to)
  if (destInfo !== undefined && destInfo.kind !== 'file') return { status: 'error', code: 'type' }
  if (destInfo !== undefined && replaceAll !== true) return { status: 'skipped', code: 'conflict' }
  const bytes = await source.read(from)
  await target.write(to, bytes, info.mode)
  return { status: 'copied', bytes: bytes.length }
}
