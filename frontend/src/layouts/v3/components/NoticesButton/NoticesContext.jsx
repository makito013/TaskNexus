import { createContext, useContext, useLayoutEffect, useRef, useState } from 'react'

// The way to the notices when the assistant is off: the assistant publishes { count, open, toggle(button), onGone() }, or
// null while it is on, and the "Avisos" button reads it. Two contexts, so that publishing does not redraw the publisher.
const NoticesContext = createContext(null)
const PublishNoticesContext = createContext(() => {})

// Whether a button has just left the page with the focus on it.
const LostFocusContext = createContext({ current: false })

export const useNotices = () => useContext(NoticesContext)
export const usePublishNotices = () => useContext(PublishNoticesContext)

// The screen of a chat may swap the header for a bar, each with its own button: the one that comes in the same commit
// takes the focus of the one that left, which would fall on the body. (React runs the cleanup of a layout effect while
// the element is still on the page, and the effects of what is new after it.)
export function useFocusHandover(buttonRef) {
  const lostFocusRef = useContext(LostFocusContext)
  useLayoutEffect(() => {
    const button = buttonRef.current
    if (lostFocusRef.current && document.activeElement === document.body) button?.focus()
    lostFocusRef.current = false
    return () => {
      if (!button || document.activeElement !== button) return
      lostFocusRef.current = true
      // With no other button in this commit, a later one must not pull the focus.
      setTimeout(() => { lostFocusRef.current = false }, 0)
    }
  }, [buttonRef, lostFocusRef])
}

export function NoticesProvider({ children }) {
  const [notices, setNotices] = useState(null)
  const lostFocusRef = useRef(false)
  return (
    <PublishNoticesContext.Provider value={setNotices}>
      <LostFocusContext.Provider value={lostFocusRef}>
        <NoticesContext.Provider value={notices}>{children}</NoticesContext.Provider>
      </LostFocusContext.Provider>
    </PublishNoticesContext.Provider>
  )
}
