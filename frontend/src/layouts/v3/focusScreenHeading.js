export const HEADING_WAIT_MS = 1000

const SCREEN_SELECTOR = '.v3-shell__screen'

// The heading of the screen that is now on the page: the first h1 of the screen element that does not belong
// to a chat (the chat that is leaving must never be the target).
function currentScreenHeading() {
  const screen = document.querySelector(SCREEN_SELECTOR)
  return [...(screen?.querySelectorAll('h1') ?? [])].find((heading) => !heading.closest('.v3-chat')) ?? null
}

// Moves the focus to the heading of the new screen. If the heading is not on the page yet it waits for it (a
// MutationObserver limited to the screen element, for at most HEADING_WAIT_MS) instead of giving up.
// Returns the cleanup that stops waiting (undefined when there is nothing left to wait for).
export function focusScreenHeadingWhenReady() {
  const now = currentScreenHeading()
  if (now) {
    now.focus()
    return undefined
  }
  const screen = document.querySelector(SCREEN_SELECTOR)
  if (!screen || typeof MutationObserver === 'undefined') return undefined
  let timer = null
  const observer = new MutationObserver(() => {
    const heading = currentScreenHeading()
    if (!heading) return
    stop()
    heading.focus()
  })
  function stop() {
    observer.disconnect()
    clearTimeout(timer)
  }
  timer = setTimeout(stop, HEADING_WAIT_MS)
  observer.observe(screen, { childList: true, subtree: true })
  return stop
}
