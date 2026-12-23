import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import {
  connectDialogLooksStuck,
  createConnectRegistry,
  isCancelledConnectResult,
  prunePromptedConnections,
  resetConnectDialogControls,
} from '../src/ssh-sessions.js'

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

// In-flight state is per connection: a slow attempt to one host must not
// disable Connect for another profile, and cancelling must release the token
// without an old request being able to clear a newer attempt's token.
const connects = createConnectRegistry()
const mint = connects.begin('mint')
assert.ok(mint, 'first attempt receives a token')
assert.equal(connects.begin('mint'), null, 'the same profile cannot start twice')
assert.equal(connects.busy('mint'), true)
const cursor = connects.begin('cursor')
assert.ok(cursor, 'another profile starts while the first is still connecting')
connects.cancel('mint')
assert.equal(connects.busy('mint'), false, 'cancel releases the profile immediately')
const mintRetry = connects.begin('mint')
assert.ok(mintRetry, 'the cancelled profile can connect again before the old request settles')
connects.end('mint', mint)
assert.equal(connects.busy('mint'), true, 'an old request cannot clear the newer attempt')
assert.equal(connects.owns('mint', mintRetry), true)
assert.equal(connects.owns('mint', mint), false)
assert.equal(connects.owns('cursor', cursor), true, 'an unrelated finish does not affect another profile')
connects.end('mint', mintRetry)
connects.end('cursor', cursor)
assert.equal(connects.busy('mint'), false)
assert.equal(connects.busy('cursor'), false)

// The connect dialog is shared by every profile. A cancelled attempt leaves
// its button locked in "Connecting…" unless the next open resets the controls.
const go = { disabled: true, textContent: 'Connecting…' }
const bootstrapGo = { disabled: true, textContent: 'Connecting…' }
const cancel = { disabled: true }
const status = { textContent: 'Attempting to connect…' }
resetConnectDialogControls(
  { go, bootstrapGo, cancel, status },
  (key) => ({ sshConnect: 'Connect', sshBootstrapGo: 'Sign in and add key' }[key]),
)
assert.equal(go.disabled, false, 'Connect is enabled for the next profile')
assert.equal(go.textContent, 'Connect', 'the previous attempt label is cleared')
assert.equal(bootstrapGo.disabled, false, 'key bootstrap action is restored')
assert.equal(cancel.disabled, false, 'Cancel is enabled again')
assert.equal(status.textContent, '', 'stale status is cleared')
assert.equal(connectDialogLooksStuck({ open: true, busy: true, goDisabled: true, cancelDisabled: true }), false,
  'a live attempt is allowed to disable its buttons')
assert.equal(connectDialogLooksStuck({ open: false, busy: false, goDisabled: true, cancelDisabled: true }), false,
  'a closed dialog is not repaired')
assert.equal(connectDialogLooksStuck({ open: true, busy: false, goDisabled: true, cancelDisabled: false }), true,
  'an open dialog with no live attempt and disabled Connect is stale')
assert.equal(connectDialogLooksStuck({ open: true, busy: false, goDisabled: false, cancelDisabled: true }), true,
  'an open dialog with no live attempt and disabled Cancel is stale')

const sessions = await readFile(new URL('../src/ssh-sessions.js', import.meta.url), 'utf8')
assert.match(sessions, /function openConnectDialog\(connection\) \{[\s\S]*?resetConnectControls\(\)/u,
  'opening the dialog resets controls left by an earlier cancelled attempt')

// The disconnected root row and its header menu are not reconnect buttons.
// Only the explicit plug button in the header may start a connection.
const client = await readFile(new URL('../src/client.js', import.meta.url), 'utf8')
const calls = client.match(/\bconnectNow\(\)/gu) ?? []
assert.equal(calls.length, 1, 'only the explicit header plug button may call connectNow')

console.log('ok   SSH connect attempt: cancel is silent and a disconnected folder does not reconnect')
