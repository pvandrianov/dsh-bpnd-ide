import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'

const client = await readFile(new URL('../src/client.js', import.meta.url), 'utf8')
const sessions = await readFile(new URL('../src/ssh-sessions.js', import.meta.url), 'utf8')

// A backdrop click is not a dismissal gesture: a text selection started in a
// dialog field can end outside the dialog and produce a click on the backdrop.
const dialogRoles = client.match(/role: 'dialog', 'aria-modal': 'true'/gu) ?? []
const layers = client.match(/h\(DialogLayer,\s*null,/gu) ?? []
assert.ok(dialogRoles.length > 0, 'plugin dialogs were found')
assert.equal(layers.length, dialogRoles.length, 'every DialogLayer dialog must use the backdrop-only policy')
assert.equal(/h\(DialogLayer,\s*\{/u.test(client), false, 'DialogLayer must not receive backdrop event handlers')

// Native SSH dialogs are dismissed through their cancel event, Cancel button
// or explicit primary action, never by a click whose target is the dialog.
assert.equal(/DialogEl\.addEventListener\(\s*['"]click['"]/u.test(sessions), false,
  'SSH dialogs must not close on a dialog click')
assert.equal(/event\.target === (?:add|connect|hostkey|delete)DialogEl/u.test(sessions), false,
  'SSH dialogs must not treat a dialog-targeted click as dismissal')

console.log('ok   modals: outside clicks do not dismiss plugin dialogs')
