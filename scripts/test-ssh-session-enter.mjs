import assert from 'node:assert/strict'
import { isAddDialogSubmitKey } from '../src/ssh-sessions.js'

function element(tag) {
  return {
    tag,
    closest(selector) {
      return selector.split(',').map((part) => part.trim()).includes(tag) ? this : null
    },
  }
}

const enter = (tag, extra = {}) => ({
  key: 'Enter',
  target: element(tag),
  ...extra,
})

assert.equal(isAddDialogSubmitKey(enter('input')), true, 'Enter in a text input submits')
assert.equal(isAddDialogSubmitKey(enter('input[type="password"]')), true, 'password inputs submit')
assert.equal(isAddDialogSubmitKey(enter('input[type="radio"]')), true, 'radio inputs let Enter submit')
assert.equal(isAddDialogSubmitKey({ key: 'Enter', target: null }), true, 'dialog-level Enter submits')
assert.equal(isAddDialogSubmitKey({ key: 'Enter' }), true, 'missing target falls back to submitting')

assert.equal(isAddDialogSubmitKey(enter('button')), false, 'a focused button keeps native activation')
assert.equal(isAddDialogSubmitKey(enter('input[type="file"]')), false, 'a file picker keeps its own Enter behaviour')
assert.equal(isAddDialogSubmitKey(enter('textarea')), false, 'a textarea keeps its newline')
assert.equal(isAddDialogSubmitKey(enter('a')), false, 'a link keeps native activation')
assert.equal(isAddDialogSubmitKey({ ...enter('input'), key: 'Escape' }), false, 'only Enter submits')
assert.equal(isAddDialogSubmitKey(enter('input', { isComposing: true })), false, 'IME composition does not submit')
assert.equal(isAddDialogSubmitKey(enter('input', { keyCode: 229 })), false, 'IME keyCode does not submit')
assert.equal(isAddDialogSubmitKey(enter('input', { repeat: true })), false, 'held Enter does not submit repeatedly')
assert.equal(isAddDialogSubmitKey(null), false, 'a missing event is ignored')

console.log('ok   SSH add dialog: Enter submits like the primary button')
