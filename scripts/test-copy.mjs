import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { copyItem, createLocalProvider, createSftpProvider, scanCopy } from '../src/copy.js'

const base = await mkdtemp(join(tmpdir(), 'bpnd-copy-'))
const source = join(base, 'src')
const target = join(base, 'dest')

try {
  await mkdir(join(source, 'sub'), { recursive: true })
  await writeFile(join(source, 'a.txt'), 'a', 'utf8')
  await writeFile(join(source, 'sub', 'b.txt'), 'b', 'utf8')
  await writeFile(join(source, 'sub', 'same.txt'), 'new', 'utf8')

  await mkdir(join(target, 'src', 'sub'), { recursive: true })
  await writeFile(join(target, 'src', 'sub', 'same.txt'), 'old', 'utf8')
  await writeFile(join(target, 'src', 'sub', 'keep.txt'), 'keep', 'utf8')

  const local = createLocalProvider()
  const scan = await scanCopy(local, source, local, target)
  assert.equal(scan.name, 'src')
  assert.equal(scan.files, 3)
  assert.equal(scan.dirs, 2)
  assert.equal(scan.conflicts.length, 1)
  assert.equal(scan.conflicts[0].rel, 'sub/same.txt')
  assert.equal(scan.conflicts[0].kind, 'file')

  for (const item of scan.items) {
    await copyItem(local, local, source, target, item.rel, item.kind, false)
  }
  assert.equal(await readFile(join(target, 'src', 'a.txt'), 'utf8'), 'a')
  assert.equal(await readFile(join(target, 'src', 'sub', 'b.txt'), 'utf8'), 'b')
  assert.equal(await readFile(join(target, 'src', 'sub', 'same.txt'), 'utf8'), 'old')
  assert.equal(await readFile(join(target, 'src', 'sub', 'keep.txt'), 'utf8'), 'keep')

  const again = await scanCopy(local, source, local, target)
  assert.equal(again.conflicts.length, 3)
  for (const item of again.items) {
    await copyItem(local, local, source, target, item.rel, item.kind, true)
  }
  assert.equal(await readFile(join(target, 'src', 'sub', 'same.txt'), 'utf8'), 'new')
  assert.equal(await readFile(join(target, 'src', 'sub', 'keep.txt'), 'utf8'), 'keep')

  console.log('ok   copy scan, merge, conflict and replace-all')
} finally {
  await rm(base, { recursive: true, force: true })
}

// Windows OpenSSH rejects `mkdir C:` with a permission error, even though the
// drive root already exists. A copy into a Windows folder must not ask for it.
{
  const mkdirs = []
  const writes = []
  const sftp = {
    mkdir(path, callback) {
      mkdirs.push(path)
      if (path === 'C:') {
        callback(Object.assign(new Error('permission denied'), { code: 3 }))
        return
      }
      callback(Object.assign(new Error('already exists'), { code: 4 }))
    },
    writeFile(path, bytes, callback) {
      writes.push({ path, text: bytes.toString('utf8') })
      callback(null)
    },
  }
  const provider = createSftpProvider({ sftp })
  await provider.write('C:/Users/Pasha/Documents/PLUGIN.md', Buffer.from('hello'))
  await provider.write('/C:/Users/Pasha/Documents/other.md', Buffer.from('world'))
  assert.equal(mkdirs.includes('C:'), false)
  assert.equal(mkdirs.includes('/C:'), false)
  assert.deepEqual(writes, [
    { path: 'C:/Users/Pasha/Documents/PLUGIN.md', text: 'hello' },
    { path: '/C:/Users/Pasha/Documents/other.md', text: 'world' },
  ])
  await provider.mkdir('C:/')
  assert.equal(mkdirs.filter((path) => path === 'C:').length, 0)
  console.log('ok   Windows SFTP parent creation skips the drive root')
}

// A copy to the POSIX root must address `/PLUGIN.md`, not a relative
// `PLUGIN.md` that SFTP resolves below the remote user's HOME.
{
  const sourceFile = '/home/pasha/PLUGIN.md'
  const homeConflict = '/home/pasha/PLUGIN.md'
  function fakeSftp(files) {
    const resolve = (path) => path.startsWith('/') ? path : `/home/pasha/${path}`
    return {
      lstat(path, callback) {
        const absolute = resolve(path)
        if (absolute === '/' || absolute === '/home/pasha') {
          callback(null, {
            mode: 0o040755,
            size: 0,
            isDirectory: () => true,
            isSymbolicLink: () => false,
            isFile: () => false,
          })
          return
        }
        const info = files.get(absolute)
        if (info === undefined) {
          callback(Object.assign(new Error('no such file'), { code: 2 }))
          return
        }
        callback(null, {
          mode: 0o100644,
          size: Buffer.byteLength(info),
          isDirectory: () => false,
          isSymbolicLink: () => false,
          isFile: () => true,
        })
      },
      readFile(path, callback) {
        const info = files.get(resolve(path))
        if (info === undefined) callback(Object.assign(new Error('no such file'), { code: 2 }))
        else callback(null, Buffer.from(info))
      },
      writeFile(path, bytes, callback) {
        files.set(resolve(path), bytes.toString('utf8'))
        callback(null)
      },
      mkdir(_path, callback) { callback(null) },
    }
  }
  const sourceFiles = new Map([[sourceFile, 'from mint']])
  const targetFiles = new Map([[homeConflict, 'already in mcp-admin home']])
  const fromMint = createSftpProvider({ sftp: fakeSftp(sourceFiles) })
  const toMcpAdmin = createSftpProvider({ sftp: fakeSftp(targetFiles) })
  const scan = await scanCopy(fromMint, sourceFile, toMcpAdmin, '/')
  assert.equal(scan.name, 'PLUGIN.md')
  assert.equal(scan.targetPath, '/PLUGIN.md')
  assert.equal(scan.conflicts.length, 0, 'a same-named file in HOME is not a conflict at /')
  const copied = await copyItem(fromMint, toMcpAdmin, sourceFile, '/', '', 'file', false)
  assert.equal(copied.status, 'copied')
  assert.equal(targetFiles.get('/PLUGIN.md'), 'from mint')
  assert.equal(targetFiles.get(homeConflict), 'already in mcp-admin home')
  console.log('ok   SFTP copy to POSIX root does not resolve relative to HOME')
}
