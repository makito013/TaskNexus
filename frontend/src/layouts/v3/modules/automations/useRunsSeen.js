import { useEffect, useState } from 'react'
import { readSeenAt, readSeenById, subscribeSeenAt } from './runsSeen.js'

// The same object comes back while nothing changed, so the readers do not recompute.
function merge(current, at, byId) {
  const raised = Math.max(current.at, at)
  return raised === current.at && JSON.stringify(byId) === JSON.stringify(current.byId) ? current : { at: raised, byId }
}

// The marks of the failures already seen on this device, as { at, byId }. `at` only goes up while the page lives.
export function useRunsSeen() {
  const [seen, setSeen] = useState(() => ({ at: readSeenAt(), byId: readSeenById() }))

  useEffect(() => {
    const update = (at) => setSeen((current) => merge(current, at, readSeenById()))
    const stop = subscribeSeenAt(update)
    // A screen below may have written a mark before this subscription.
    update(readSeenAt())
    return stop
  }, [])

  return seen
}
