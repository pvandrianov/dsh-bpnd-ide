/**
 * "Stick to bottom" viewport helpers shared by the Agent commands list and
 * the SSH terminal. Being at the bottom is the only state that enables
 * following: output that arrives after the reader scrolled up must not pull
 * them back down.
 */

/**
 * Fractional layout (browser zoom, fractional scrollTop) can leave a subpixel
 * gap at the real bottom. Two CSS pixels still mean "at the bottom".
 */
export const STICKY_SCROLL_TOLERANCE = 2

/** Whether a scroll container is at (or within the tolerance of) its end. */
export function isScrollAtBottom(view, tolerance = STICKY_SCROLL_TOLERANCE) {
  return view.scrollHeight - view.clientHeight - view.scrollTop <= tolerance
}

/** Whether a scroll container is at (or within the tolerance of) its start. */
export function isScrollAtTop(view, tolerance = STICKY_SCROLL_TOLERANCE) {
  return view.scrollTop <= tolerance
}

/** Whether the content is taller than the viewport by more than a rounding gap. */
export function isScrollable(view, tolerance = STICKY_SCROLL_TOLERANCE) {
  return view.scrollHeight - view.clientHeight > tolerance
}

/**
 * Snap a scroll container to its real bottom. Returns true when it moved.
 * Writing the exact target also closes a fractional gap inside the tolerance.
 */
export function scrollToBottom(element) {
  const target = Math.max(0, element.scrollHeight - element.clientHeight)
  if (target <= element.scrollTop) return false
  element.scrollTop = target
  return true
}

/** Snap a scroll container to its start. Returns true when it moved. */
export function scrollToTop(element) {
  if (element.scrollTop <= 0) return false
  element.scrollTop = 0
  return true
}

/** xterm's viewport is measured in buffer lines, not in CSS pixels. */
export function isTerminalAtBottom(buffer) {
  return buffer.viewportY >= buffer.baseY
}

/** Which end-jump buttons a DOM scroll container should show and enable. */
export function scrollControlsState(view, tolerance = STICKY_SCROLL_TOLERANCE) {
  return {
    scrollable: isScrollable(view, tolerance),
    atTop: isScrollAtTop(view, tolerance),
    atBottom: isScrollAtBottom(view, tolerance),
  }
}

/** The same end-jump state for xterm's line-based viewport. */
export function terminalScrollControlsState(buffer) {
  return {
    scrollable: buffer.baseY > 0,
    atTop: buffer.viewportY <= 0,
    atBottom: isTerminalAtBottom(buffer),
  }
}

/** Compare button states so scroll events do not cause needless re-renders. */
export function sameScrollControlsState(a, b) {
  return a.scrollable === b.scrollable
    && a.atTop === b.atTop
    && a.atBottom === b.atBottom
}

/** Fast end-jump animation bounds, in milliseconds. */
export const SCROLL_ANIMATION_MIN_MS = 140
export const SCROLL_ANIMATION_MAX_MS = 280

/** A short ease-out scroll: small moves are quick, long ones stay under 280 ms. */
export function scrollAnimationDuration(distance) {
  const value = Math.max(0, Number(distance) || 0)
  if (value === 0) return 0
  return Math.round(Math.min(
    SCROLL_ANIMATION_MAX_MS,
    SCROLL_ANIMATION_MIN_MS + Math.sqrt(value) * 4,
  ))
}

/** Cubic ease-out progress in the 0..1 range. */
export function easeScrollProgress(progress) {
  const clamped = Math.max(0, Math.min(1, Number(progress) || 0))
  return 1 - Math.pow(1 - clamped, 3)
}

/** Scroll offset at a point of the animation. */
export function scrollAnimationOffset(from, to, progress) {
  return from + (to - from) * easeScrollProgress(progress)
}

/** Respect the OS "reduce motion" preference by falling back to a jump. */
export function prefersReducedMotion() {
  return typeof window !== 'undefined'
    && typeof window.matchMedia === 'function'
    && window.matchMedia('(prefers-reduced-motion: reduce)').matches
}
