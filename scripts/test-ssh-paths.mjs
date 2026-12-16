import assert from 'node:assert/strict'

process.env.DSH_HOME = process.env.DSH_HOME || process.cwd()

const { __internals } = await import('../src/ssh-host.js')
const { resolveRemotePath, homePlatform, parseWindowsDriveList } = __internals

assert.equal(homePlatform('/home/user'), 'posix')
assert.equal(homePlatform('C:/Users/user'), 'windows')

assert.equal(resolveRemotePath('/home/user', 'posix', ''), '/home/user')
assert.equal(resolveRemotePath('/home/user', 'posix', '/'), '/')
assert.equal(resolveRemotePath('/home/user', 'posix', '/etc'), '/etc')
assert.equal(resolveRemotePath('/home/user', 'posix', 'docs/a.txt'), '/home/user/docs/a.txt')
assert.equal(resolveRemotePath('/home/user', 'posix', './docs'), '/home/user/docs')

assert.equal(resolveRemotePath('C:/Users/user', 'windows', ''), 'C:/Users/user')
assert.equal(resolveRemotePath('C:/Users/user', 'windows', 'C:/'), 'C:/')
assert.equal(resolveRemotePath('C:/Users/user', 'windows', 'D:/work'), 'D:/work')
assert.equal(resolveRemotePath('C:/Users/user', 'windows', '/C:/work'), 'C:/work')
assert.equal(resolveRemotePath('C:/Users/user', 'windows', 'docs\\a.txt'), 'C:/Users/user/docs/a.txt')

assert.deepEqual(parseWindowsDriveList(JSON.stringify([
  { DeviceID: 'C:', DriveType: 3, FileSystem: 'NTFS', Size: 120_000 },
  { DeviceID: 'D:', DriveType: 3, FileSystem: null, Size: 80_000 },
  { DeviceID: 'E:', DriveType: 5, FileSystem: null, Size: null },
  { DeviceID: 'F:', DriveType: 5, FileSystem: 'UDF', Size: 6_000 },
  { DeviceID: 'G:', DriveType: 2, FileSystem: 'FAT32', Size: 4_000 },
  { DeviceID: 'H:', DriveType: 2, FileSystem: '', Size: 0 },
  { DeviceID: 'Z:', DriveType: 4, FileSystem: 'NTFS', Size: 50_000 },
])), ['C:/', 'D:/', 'F:/', 'G:/'])
assert.deepEqual(parseWindowsDriveList(JSON.stringify(
  { DeviceID: 'C:', DriveType: 3, FileSystem: 'NTFS', Size: 120_000 },
)), ['C:/'])
assert.deepEqual(parseWindowsDriveList('not json'), [])

console.log('ok   SSH remote path resolution and Windows drives')
