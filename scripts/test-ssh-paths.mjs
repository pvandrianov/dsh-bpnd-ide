import assert from 'node:assert/strict'

process.env.DSH_HOME = process.env.DSH_HOME || process.cwd()

const { __internals } = await import('../src/ssh-host.js')
const { resolveRemotePath, homePlatform } = __internals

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

console.log('ok   SSH remote path resolution')
