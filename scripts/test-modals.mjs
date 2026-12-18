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

// The Cancel button is always the rightmost action in a dialog.
function matchingParenClose(source, open) {
  let depth = 0
  let quote = ''
  for (let index = open; index < source.length; index += 1) {
    const char = source[index]
    if (quote !== '') {
      if (char === '\\') index += 1
      else if (char === quote) quote = ''
      continue
    }
    if (char === "'" || char === '"' || char === '`') quote = char
    else if (char === '(') depth += 1
    else if (char === ')') {
      depth -= 1
      if (depth === 0) return index
    }
  }
  return -1
}

const actionBlocks = []
const actionMarker = "className: 'bpnd-dialog-actions'"
for (let from = 0; ;) {
  const marker = client.indexOf(actionMarker, from)
  if (marker < 0) break
  const callStart = client.lastIndexOf("h('div'", marker)
  assert.ok(callStart >= 0, 'dialog action row is an h() call')
  const close = matchingParenClose(client, client.indexOf('(', callStart))
  assert.ok(close > marker, 'dialog action row closes')
  actionBlocks.push(client.slice(client.indexOf('(', callStart), close + 1))
  from = close + 1
}
let cancelBlocks = 0
for (const block of actionBlocks) {
  const cancelAt = block.indexOf("t('cancel')")
  if (cancelAt < 0) continue
  cancelBlocks += 1
  const lastButtonAt = block.lastIndexOf("h('button'")
  assert.ok(lastButtonAt >= 0 && cancelAt > lastButtonAt,
    'Cancel must be the rightmost button in every dialog action row')
}
assert.ok(cancelBlocks >= 14, 'all cancelable dialog rows were checked')

for (const [name, action, cancel] of [
  ['add-modal', 'class="btn primary f-save"', 'class="btn f-cancel"'],
  ['connect-modal', 'class="btn primary c-go"', 'class="btn c-cancel"'],
  ['hk-modal', 'class="btn primary hk-go"', 'class="btn hk-cancel"'],
  ['del-modal', 'class="btn danger del-go"', 'class="btn del-cancel"'],
]) {
  const start = sessions.indexOf(`<dialog class="modal ${name}">`)
  const end = sessions.indexOf('</dialog>', start)
  assert.ok(start >= 0 && end > start, `SSH dialog ${name} was found`)
  const row = sessions.slice(sessions.lastIndexOf('<div class="actions">', end), end)
  const actionAt = row.indexOf(action)
  const cancelAt = row.indexOf(cancel)
  assert.ok(actionAt >= 0 && cancelAt > actionAt, `${name}: Cancel must be the rightmost action`)
  assert.ok(cancelAt > row.lastIndexOf('<button'), `${name}: Cancel must follow every action button`)
}

console.log('ok   modals: outside clicks do not dismiss dialogs; Cancel is always rightmost')
