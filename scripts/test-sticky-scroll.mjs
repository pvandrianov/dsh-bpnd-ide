import assert from 'node:assert/strict'
import {
  easeScrollProgress,
  isScrollAtBottom,
  isScrollAtTop,
  isScrollable,
  isTerminalAtBottom,
  prefersReducedMotion,
  sameScrollControlsState,
  scrollAnimationDuration,
  scrollAnimationOffset,
  scrollControlsState,
  scrollToBottom,
  scrollToTop,
  STICKY_SCROLL_TOLERANCE,
  terminalScrollControlsState,
} from '../src/sticky-scroll.js'

assert.equal(STICKY_SCROLL_TOLERANCE, 2)

const metrics = (scrollHeight, clientHeight, scrollTop) => ({
  scrollHeight, clientHeight, scrollTop,
})

assert.equal(isScrollAtBottom(metrics(300, 100, 200)), true, 'exact bottom')
assert.equal(isScrollAtBottom(metrics(300, 100, 198)), true, 'subpixel and rounding tolerance')
assert.equal(isScrollAtBottom(metrics(300, 100, 197)), false, 'three pixels above the bottom')
assert.equal(isScrollAtBottom(metrics(300, 100, 300)), true, 'overscrolled bottom')
assert.equal(isScrollAtBottom(metrics(80, 100, 0)), true, 'content fits the viewport')
assert.equal(isScrollAtBottom(metrics(503, 100, 402.5)), true, 'fractional max scrollTop')
assert.equal(isScrollAtTop(metrics(300, 100, 0)), true, 'exact top')
assert.equal(isScrollAtTop(metrics(300, 100, 2)), true, 'subpixel and rounding tolerance')
assert.equal(isScrollAtTop(metrics(300, 100, 3)), false, 'three pixels below the top')
assert.equal(isScrollable(metrics(300, 100, 0)), true)
assert.equal(isScrollable(metrics(101, 100, 0)), false, 'rounding overflow is not scrollable')

const list = { ...metrics(100, 30, 0) }
assert.equal(scrollToBottom(list), true)
assert.equal(list.scrollTop, 70)
assert.equal(scrollToBottom(list), false, 'already at the exact bottom')
assert.equal(list.scrollTop, 70)

list.scrollHeight = 160
list.scrollTop = 128
assert.equal(isScrollAtBottom(list), true)
assert.equal(scrollToBottom(list), true, 'snap closes a subpixel gap')
assert.equal(list.scrollTop, 130)
list.scrollTop = 60
assert.equal(scrollToBottom(list), true, 'explicit follow snaps from farther up')
assert.equal(list.scrollTop, 130)

const short = { ...metrics(20, 50, 0) }
assert.equal(scrollToBottom(short), false, 'content shorter than the viewport')
assert.equal(short.scrollTop, 0)
assert.equal(scrollToTop(short), false, 'already at the top')
assert.equal(short.scrollTop, 0)
const long = { ...metrics(300, 100, 170) }
assert.equal(scrollToTop(long), true)
assert.equal(long.scrollTop, 0)
assert.equal(scrollToTop(long), false)

// A simple viewport model: append content, then follow only while the reader
// was at the bottom before it arrived.
const view = { ...metrics(100, 40, 60) }
let following = isScrollAtBottom(view)
const userScrollTo = (top) => {
  view.scrollTop = top
  following = isScrollAtBottom(view)
}
const append = (height) => {
  view.scrollHeight += height
  if (following) scrollToBottom(view)
  following = isScrollAtBottom(view)
}

append(30)
assert.equal(view.scrollTop, 90, 'new lines are followed at the bottom')
assert.equal(following, true)

userScrollTo(50)
assert.equal(following, false, 'scrolling up pauses following')
append(40)
append(20)
assert.equal(view.scrollTop, 50, 'output does not move the detached viewport')
assert.equal(following, false)

userScrollTo(view.scrollHeight - view.clientHeight)
assert.equal(following, true, 'reaching the bottom resumes following')
append(25)
assert.equal(view.scrollTop, view.scrollHeight - view.clientHeight)
assert.equal(following, true)

assert.equal(isTerminalAtBottom({ viewportY: 12, baseY: 12 }), true)
assert.equal(isTerminalAtBottom({ viewportY: 11, baseY: 12 }), false)
assert.equal(isTerminalAtBottom({ viewportY: 0, baseY: 0 }), true)

assert.deepEqual(scrollControlsState(metrics(80, 100, 0)), {
  scrollable: false, atTop: true, atBottom: true,
})
assert.deepEqual(scrollControlsState(metrics(300, 100, 0)), {
  scrollable: true, atTop: true, atBottom: false,
})
assert.deepEqual(scrollControlsState(metrics(300, 100, 100)), {
  scrollable: true, atTop: false, atBottom: false,
})
assert.deepEqual(scrollControlsState(metrics(300, 100, 200)), {
  scrollable: true, atTop: false, atBottom: true,
})
assert.deepEqual(terminalScrollControlsState({ type: 'normal', viewportY: 0, baseY: 0 }), {
  scrollable: false, atTop: true, atBottom: true,
})
assert.deepEqual(terminalScrollControlsState({ type: 'normal', viewportY: 0, baseY: 12 }), {
  scrollable: true, atTop: true, atBottom: false,
})
assert.deepEqual(terminalScrollControlsState({ type: 'normal', viewportY: 6, baseY: 12 }), {
  scrollable: true, atTop: false, atBottom: false,
})
assert.deepEqual(terminalScrollControlsState({ type: 'normal', viewportY: 12, baseY: 12 }), {
  scrollable: true, atTop: false, atBottom: true,
})
assert.equal(sameScrollControlsState(
  terminalScrollControlsState({ viewportY: 12, baseY: 12 }),
  terminalScrollControlsState({ viewportY: 12, baseY: 12 }),
), true)
assert.equal(sameScrollControlsState(
  terminalScrollControlsState({ viewportY: 11, baseY: 12 }),
  terminalScrollControlsState({ viewportY: 12, baseY: 12 }),
), false)

assert.equal(scrollAnimationDuration(0), 0)
assert.equal(scrollAnimationDuration(NaN), 0)
assert.equal(scrollAnimationDuration(100), 180)
assert.equal(scrollAnimationDuration(1000), 266)
assert.equal(scrollAnimationDuration(1000000), 280)
assert.ok(scrollAnimationDuration(300) > scrollAnimationDuration(50))
assert.equal(easeScrollProgress(0), 0)
assert.equal(easeScrollProgress(0.5), 0.875)
assert.equal(easeScrollProgress(1), 1)
assert.equal(easeScrollProgress(-1), 0)
assert.equal(easeScrollProgress(2), 1)
assert.equal(scrollAnimationOffset(100, 300, 0), 100)
assert.equal(scrollAnimationOffset(100, 300, 0.5), 275)
assert.equal(scrollAnimationOffset(100, 300, 1), 300)
assert.equal(scrollAnimationOffset(300, 100, 0.5), 125)
assert.equal(prefersReducedMotion(), false)

console.log('ok   sticky scroll: bottom, pause, detach and resume')
