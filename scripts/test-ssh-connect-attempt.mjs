import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { isCancelledConnectResult, prunePromptedConnections } from '../src/ssh-sessions.js'

// A cancelled/superseded attempt must not be reported as a failure dialog.
assert.equal(isCancelledConnectResult({ ok: false, error: 'cancelled', reason: 'cancelled' }), true)
assert.equal(isCancelledConnectResult({ ok: false, error: 'busy' }), false, 'busy is not the cancelled marker')
assert.equal(isCancelledConnectResult({ ok: false, error: 'connect-failed' }), false)
assert.equal(isCancelledConnectResult(null), false)
assert.equal(isCancelledConnectResult(undefined), false)

// A cancelled auto-prompt stays dismissed through transient reconnecting/error
// snapshots, and is only re-armed after a real successful connection.
const prompted = new Set(['dropped', 'other'])
prunePromptedConnections(prompted, [
  { id: 'dropped', state: 'reconnecting' },
  { id: 'other', state: 'auth-required' },
])
assert.deepEqual([...prompted].sort(), ['dropped', 'other'])
prunePromptedConnections(prompted, [
  { id: 'dropped', state: 'connected' },
  { id: 'other', state: 'auth-required' },
])
assert.equal(prompted.has('dropped'), false, 'a successful reconnect re-arms the next drop')
assert.equal(prompted.has('other'), true, 'an unanswered drop stays dismissed')
prunePromptedConnections(prompted, [])
assert.equal(prompted.size, 0, 'a removed connection leaves the prompted set')

// The disconnected root row and its header menu are not reconnect buttons.
// Only the explicit plug button in the header may start a connection.
const client = await readFile(new URL('../src/client.js', import.meta.url), 'utf8')
const calls = client.match(/\bconnectNow\(\)/gu) ?? []
assert.equal(calls.length, 1, 'only the explicit header plug button may call connectNow')

console.log('ok   SSH connect attempt: cancel is silent and a disconnected folder does not reconnect')
