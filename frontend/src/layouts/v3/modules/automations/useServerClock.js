import { useEffect, useState, useSyncExternalStore } from 'react'
import { deviceSkewSeconds, serverNow, serverZone, skewSentence, subscribeServerClock } from './serverClock.js'

export const SERVER_CLOCK_TICK_MS = 30000

// The clock of the screen is the server's: `serverNow()` moved every 30 s while `active` (nothing ticks for a list that
// waits for nobody), and again whenever an answer carrying the server's time changes the offset. The tick is never
// announced: the text is absolute and relative, and only the first one is read out.
//   -> seconds, in the server's time
export function useServerClock(active = true, everyMs = SERVER_CLOCK_TICK_MS) {
  const [now, setNow] = useState(serverNow)
  useEffect(() => {
    setNow(serverNow())
    const unsubscribe = subscribeServerClock(() => setNow(serverNow()))
    if (!active) return unsubscribe
    const timer = window.setInterval(() => setNow(serverNow()), everyMs)
    return () => {
      window.clearInterval(timer)
      unsubscribe()
    }
  }, [active, everyMs])
  return now
}

// The sentence of the foot ("O relógio deste aparelho está adiantado…") when the device is more than 5 minutes off, or null.
export function useClockSkewNote() {
  const skew = useSyncExternalStore(subscribeServerClock, deviceSkewSeconds)
  return skewSentence(skew)
}

// The zone name of the server (null until `schedule-info` answered); a component that shows a time re-renders when it arrives.
export function useServerZone() {
  return useSyncExternalStore(subscribeServerClock, serverZone)
}
