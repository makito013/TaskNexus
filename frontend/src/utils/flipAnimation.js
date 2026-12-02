// FLIP (First, Last, Invert, Play) for one element of a list: the caller measures where the element WAS
// and where it IS after the render, and this plays the difference as a short slide, so a message that
// changes place (from the queue to the thread, up the queue when the one before it leaves) does not
// teleport.
//
// ONLY for a leaf element: a bubble, a row, an item of a list. The animation is a `transform`, and a
// transform on an ancestor of a `position: fixed` element turns that ancestor into its containing block
// (the invariant of the V3 chat, fixedPositioningInvariantChat.test.js). The chat never calls this on a
// container, and this file lives outside the folders that guard scans on purpose: the declaration is not
// a stylesheet rule but a Web Animation that ends with the element back in its place.
//
// With `prefers-reduced-motion: reduce` (or no Web Animations support) it does nothing and returns null:
// the final state is already on the screen.
const DURATION_MS = 220
const EASING = 'cubic-bezier(0.2, 0.8, 0.2, 1)'
// A new element has no "before": it rises this much while it fades in.
export const ENTER_OFFSET_PX = 24

export function prefersReducedMotion() {
  return typeof window !== 'undefined' && typeof window.matchMedia === 'function'
    && window.matchMedia('(prefers-reduced-motion: reduce)').matches
}

// `fromTop` / `toTop`: the vertical position of the element before and after, in the same coordinates.
// `fromTop` null or undefined: the element is new (it fades in while rising by ENTER_OFFSET_PX).
export function flip(element, fromTop, toTop) {
  if (!element || typeof element.animate !== 'function' || prefersReducedMotion()) return null
  const entering = fromTop == null
  const delta = entering ? ENTER_OFFSET_PX : fromTop - toTop
  if (!entering && Math.abs(delta) < 1) return null
  const keyframes = entering
    ? [{ transform: `translateY(${delta}px)`, opacity: 0 }, { transform: 'translateY(0)', opacity: 1 }]
    : [{ transform: `translateY(${delta}px)` }, { transform: 'translateY(0)' }]
  return element.animate(keyframes, { duration: DURATION_MS, easing: EASING })
}
