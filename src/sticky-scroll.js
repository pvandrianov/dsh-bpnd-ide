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

/** xterm's viewport is measured in buffer lines, not in CSS pixels. */
export function isTerminalAtBottom(buffer) {
  return buffer.viewportY >= buffer.baseY
}
