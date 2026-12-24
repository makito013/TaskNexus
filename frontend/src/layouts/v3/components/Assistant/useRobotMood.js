import { useEffect, useState } from 'react'

export const TALKING_MS = 2000
export const ASLEEP_AFTER_MS = 5 * 60_000
// Three cycles of the alert: enough to be noticed, and then it stops moving.
export const ALERT_MOVES_MS = 3600

const ACTIVITY = ['pointerdown', 'keydown', 'wheel', 'touchstart']

// Whether nobody used the page, and no agent worked, for a while.
function useAsleep(working) {
  const [asleep, setAsleep] = useState(false)

  useEffect(() => {
    let timer = null
    // Runs on every key of a terminal: with the robot awake, setting `false` again redraws nothing.
    const wake = () => {
      setAsleep(false)
      clearTimeout(timer)
      if (!working) timer = setTimeout(() => setAsleep(true), ASLEEP_AFTER_MS)
    }
    wake()
    for (const type of ACTIVITY) document.addEventListener(type, wake, { capture: true, passive: true })
    return () => {
      clearTimeout(timer)
      for (const type of ACTIVITY) document.removeEventListener(type, wake, { capture: true })
    }
  }, [working])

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
//   alertKey:  who waits for the person (each change makes the alert move again)
export function useRobotMood({ bubbleKey, alertKey, working }) {
  return {
    talking: useMoment(bubbleKey, TALKING_MS),
    alertMoving: useMoment(alertKey, ALERT_MOVES_MS),
    asleep: useAsleep(working),
  }
}
