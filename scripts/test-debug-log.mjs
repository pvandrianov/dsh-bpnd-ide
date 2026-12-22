/** Tests for the opt-in host debug sink; writes only to an OS temp directory. */
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  configureDebug,
  debugEnabled,
  debugLog,
  debugStatus,
  ingestClientDebug,
  resetDebugForTests,
} from '../src/debug-log.js'

let failures = 0
async function check(name, fn) {
  try {
    await fn()
    console.log('ok   ' + name)
  } catch (error) {
    failures += 1
    console.log('FAIL ' + name)
    console.log('     ' + error.message)
  }
}

const root = mkdtempSync(join(tmpdir(), 'bpnd-debug-test-'))
process.env.BPND_IDE_DEBUG_DIR = root

try {
  await check('debug is off by default and writes nothing', () => {
    resetDebugForTests()
    assert.equal(debugEnabled(), false)
    debugLog('ignored.event', { value: 1 })
    assert.equal(readdirSync(root).length, 0)
    assert.equal(ingestClientDebug([{ event: 'x', data: {} }]).accepted, 0)
  })

  await check('enabling creates a JSONL file with host and client entries', () => {
    const status = configureDebug(true)
    assert.equal(status.enabled, true)
    debugLog('test.host', { connectionId: 'abc', durationMs: 1.5 })
    const ingested = ingestClientDebug([
      { ts: new Date().toISOString(), seq: 1, boot: 'boot1', level: 'info', event: 'test.client', data: { n: 2 } },
    ])
    assert.equal(ingested.enabled, true)
    assert.equal(ingested.accepted, 1)
    const files = readdirSync(root).filter((name) => name.endsWith('.log'))
    assert.equal(files.length, 1)
    const lines = readFileSync(join(root, files[0]), 'utf8').trim().split('\n').map((line) => JSON.parse(line))
    assert.ok(lines.some((line) => line.side === 'host' && line.event === 'test.host'))
    assert.ok(lines.some((line) => line.side === 'client' && line.event === 'test.client'))
  })

  await check('sensitive text is redacted before reaching disk', () => {
    debugLog('test.redact', { note: 'Authorization: Bearer sk-proj-abcdefghijklmnopqrstuvwxyz0123456789' })
    const file = debugStatus().file
    const text = readFileSync(file, 'utf8')
    assert.equal(text.includes('abcdefghijklmnopqrstuvwxyz0123456789'), false)
    assert.ok(text.includes('[REDACTED]'))
  })

  await check('disabling is idempotent and stops writes', () => {
    configureDebug(false)
    const status = debugStatus()
    assert.equal(status.enabled, false)
    const before = readFileSync(status.file, 'utf8').length
    debugLog('test.after-stop', {})
    assert.equal(readFileSync(status.file, 'utf8').length, before)
    assert.equal(configureDebug(false).enabled, false)
  })
} finally {
  resetDebugForTests()
  delete process.env.BPND_IDE_DEBUG_DIR
  rmSync(root, { recursive: true, force: true })
}

process.exitCode = failures === 0 ? 0 : 1
