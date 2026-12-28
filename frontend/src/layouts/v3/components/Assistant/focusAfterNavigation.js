import { HEADING_WAIT_MS } from '../../focusScreenHeading.js'

const SCREEN_SELECTOR = '.v3-shell__screen'

// After the assistant took the person to a screen: the focus goes to its heading, unless the screen or the shell already
// put it somewhere. `opener`: the robot or the "Avisos" button, where the focus was left. Waits a moment for a heading that is still loading. `done` is called once, whatever the outcome;
// returns the cleanup.
export function focusAfterNavigation(opener, done) {
  let observer = null
  let limit = null
  const stop = () => {
    observer?.disconnect()
    clearTimeout(limit)
  }
  const settle = () => {
    const active = document.activeElement
    if (active === document.body || active === opener) {
      const heading = document.querySelector(`${SCREEN_SELECTOR} h1`)
      if (!heading) return false
      heading.focus()
    }
    stop()
    done()
    return true
  }
  // One tick later: the effects of the shell run after those of the assistant.
  const start = setTimeout(() => {
    if (settle()) return
    const screen = document.querySelector(SCREEN_SELECTOR)
    limit = setTimeout(() => {
      stop()
      done()
    }, HEADING_WAIT_MS)
    if (!screen) return
    observer = new MutationObserver(settle)
    observer.observe(screen, { childList: true, subtree: true })
  }, 0)
  return () => {
    clearTimeout(start)
    stop()
  }
}
