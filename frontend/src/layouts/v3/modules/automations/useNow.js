import { useEffect, useState } from 'react'

export const NOW_TICK_MS = 30000

// The clock of the "em 12 min" of a waiting run: the time in seconds, moved every 30 s while `active` (nothing ticks for
// a list that waits for nobody). The tick is never announced: the text is absolute and relative, and only the first one
// is read out.
export function useNow(active, everyMs = NOW_TICK_MS) {
  const [now, setNow] = useState(() => Date.now() / 1000)
  useEffect(() => {
    if (!active) return undefined
    setNow(Date.now() / 1000)
    const timer = window.setInterval(() => setNow(Date.now() / 1000), everyMs)
    return () => window.clearInterval(timer)
  }, [active, everyMs])
  return now
}
