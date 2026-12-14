import { useServerClock } from './useServerClock.js'

export const NOW_TICK_MS = 30000

// The clock of the "em 12 min" of a waiting run or a schedule: the SERVER's time in seconds, moved every 30 s while
// `active` (see useServerClock.js).
export function useNow(active, everyMs = NOW_TICK_MS) {
  return useServerClock(active, everyMs)
}
