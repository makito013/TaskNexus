import { useEffect, useState } from 'react'

export const TALKING_MS = 2000
export const ASLEEP_AFTER_MS = 5 * 60_000
// Three cycles of the alert: enough to be noticed, and then it stops moving.
export const ALERT_MOVES_MS = 3600

const ACTIVITY = ['pointerdown', 'keydown', 'wheel', 'touchstart']

// Whether nobody used the page, and nothing kept the robot up, for a while.
function useAsleep(busy) {
  const [asleep, setAsleep] = useState(false)

  useEffect(() => {
    let timer = null
    // Runs on every key of a terminal: with the robot awake, setting `false` again redraws nothing.
    const wake = () => {
      setAsleep(false)
      clearTimeout(timer)
      if (!busy) timer = setTimeout(() => setAsleep(true), ASLEEP_AFTER_MS)
    }
    wake()
    for (const type of ACTIVITY) document.addEventListener(type, wake, { capture: true, passive: true })
    return () => {
      clearTimeout(timer)
      for (const type of ACTIVITY) document.removeEventListener(type, wake, { capture: true })
    }
  }, [busy])

  return asleep
}

// True for `ms` after `key` changes to something.
function useMoment(key, ms) {
  const [endedKey, setEndedKey] = useState(null)

  useEffect(() => {
    setEndedKey(null)
    if (!key) return undefined
    const timer = setTimeout(() => setEndedKey(key), ms)
    return () => clearTimeout(timer)
  }, [key, ms])

  return Boolean(key) && endedKey !== key
}

// What the robot goes through by itself, as time passes.
//   bubbleKey: the bubble of the moment (each one makes it talk)
//   noticeKey: what the pets tell (each change makes them move again)
//   busy:      an agent works, or the open chat waits for the person: no sleeping
export function useRobotMood({ bubbleKey, noticeKey, busy }) {
  return {
    talking: useMoment(bubbleKey, TALKING_MS),
    noticeMoving: useMoment(noticeKey, ALERT_MOVES_MS),
    asleep: useAsleep(busy),
  }
}
