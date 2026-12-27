import { useLayoutEffect, useRef } from 'react'
import { useIdScope } from './idScope.js'

const FOLLOWED_EVENTS = ['focusin', 'click']

// Several copies of the same part on one page (idScope.js): whether the person left this one for something outside it. The
// focused element alone cannot tell: the control used in the other copy may have been removed or disabled, which leaves the
// focus on <body>. So the last place the person acted in is followed: a focus, or a click (Safari does not focus a button
// that is clicked). A late answer asks it before taking the focus.
//   rootRef: the part; onLeft(): each time the person acts outside it
//   -> a ref, true after they left and until they act inside again; always false outside a scope (one copy: nothing to tell)
export function usePersonLeft(rootRef, onLeft = null) {
  const scope = useIdScope()
  const leftRef = useRef(false)
  const onLeftRef = useRef(onLeft)
  onLeftRef.current = onLeft
  useLayoutEffect(() => {
    if (!scope) return undefined
    const follow = (event) => {
      leftRef.current = !rootRef.current?.contains(event.target)
      if (leftRef.current) onLeftRef.current?.()
    }
    // Capture: before a handler takes the target off the page.
    for (const type of FOLLOWED_EVENTS) document.addEventListener(type, follow, true)
    return () => {
      for (const type of FOLLOWED_EVENTS) document.removeEventListener(type, follow, true)
      leftRef.current = false
    }
  }, [scope, rootRef])
  return leftRef
}
