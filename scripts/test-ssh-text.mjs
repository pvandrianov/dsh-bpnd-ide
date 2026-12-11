import assert from 'node:assert/strict'

process.env.DSH_HOME = process.env.DSH_HOME || process.cwd()
const { __internals } = await import('../src/ssh-host.js')
const { decodeRemoteFile, encodeRemoteFile, textFingerprint, detectEol } = __internals

const crlf = Buffer.from('a\r\nb\r\n', 'utf8')
const decodedCrlf = decodeRemoteFile(crlf)
assert.equal(decodedCrlf.text, 'a\r\nb\r\n')
assert.equal(detectEol(decodedCrlf.text), 'crlf')
assert.deepEqual(encodeRemoteFile(decodedCrlf.text, decodedCrlf.encoding, decodedCrlf.bom), crlf)

const bom = Buffer.from([0xef, 0xbb, 0xbf, 0x61, 0x0a])
const decodedBom = decodeRemoteFile(bom)
assert.equal(decodedBom.bom, true)
assert.equal(decodedBom.text, 'a\n')
assert.deepEqual(encodeRemoteFile(decodedBom.text, decodedBom.encoding, decodedBom.bom), bom)

const utf16 = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from('hi\n', 'utf16le')])
const decodedUtf16 = decodeRemoteFile(utf16)
assert.equal(decodedUtf16.encoding, 'utf16le')
assert.equal(decodedUtf16.text, 'hi\n')
assert.deepEqual(encodeRemoteFile(decodedUtf16.text, decodedUtf16.encoding, decodedUtf16.bom), utf16)

assert.equal(textFingerprint('a\r\nb\r\n'), textFingerprint('a\nb\n'))

console.log('ok   SSH text decoding, EOL and fingerprint')
