import { useEffect, useState } from 'react'

// Whether the element of `ref` is on screen (IntersectionObserver). A panel closes its connection when it scrolls away
// and opens it again when it comes back. Without the API (old browser, tests) it counts as on screen.
export function useOnScreen(ref) {
  const [onScreen, setOnScreen] = useState(true)
  useEffect(() => {
    const element = ref.current
    if (!element || typeof IntersectionObserver === 'undefined') return undefined
    const observer = new IntersectionObserver((entries) => {
      const entry = entries[entries.length - 1]
      if (entry) setOnScreen(entry.isIntersecting)
    })
    observer.observe(element)
    return () => observer.disconnect()
  }, [ref])
  return onScreen
}
