import { useEffect, useState } from 'react'
import { formatRemaining, formatResetAt, limitWindowTitle } from './usageFormat.js'

const TICK_MS = 30_000

// The line over the composer while a usage limit is hit (reducer `usageLimit`): which limit, and when it resets. It
// leaves on its own at the reset instant; a turn that ends without error clears it in the reducer. When the reset
// time could not be resolved it shows the CLI's own words and stays until that turn.
export default function UsageLimitNotice({ limit, now: clock = Date.now }) {
  const [now, setNow] = useState(clock)
  const resetsAt = limit?.resetsAt ?? null
  const over = resetsAt !== null && now >= resetsAt

  useEffect(() => {
    if (!limit || over) return undefined
    setNow(clock())
    const tick = setInterval(() => setNow(clock()), TICK_MS)
    // Exactly at the reset instant too, not up to TICK_MS later.
    const end = resetsAt !== null ? setTimeout(() => setNow(clock()), Math.max(0, resetsAt - clock())) : null
    return () => {
      clearInterval(tick)
      if (end) clearTimeout(end)
    }
  }, [limit, over, resetsAt, clock])

  if (!limit || over) return null
  let when
  // The countdown changes every minute: kept out of the live region so a screen reader announces the line once.
  let countdown = null
  if (resetsAt !== null) {
    when = `Volta ${formatResetAt(resetsAt, now)}`
    countdown = ` · ${formatRemaining(resetsAt - now)}`
  } else if (limit.resets) when = `Volta: ${limit.resets}${limit.timeZone ? ` (${limit.timeZone})` : ''}`
  else when = 'Tente de novo mais tarde.'

  return (
    <div className="v3-chat-limit" role="status">
      <span className="v3-chat-limit__icon" aria-hidden="true">
        <svg viewBox="0 0 20 20" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round">
          <circle cx="10" cy="10" r="7.25" />
          <path d="M10 6v4.25l2.75 1.75" />
        </svg>
      </span>
      <p className="v3-chat-limit__text">
        <b className="v3-chat-limit__title">{limitWindowTitle(limit.window)}</b>
        <span className="v3-chat-limit__when">
          {when}
          {countdown ? <span aria-hidden="true">{countdown}</span> : null}
        </span>
      </p>
    </div>
  )
}
