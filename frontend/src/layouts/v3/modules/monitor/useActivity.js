import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { monitorApi } from '../../../../services/monitorApi.js'
import { noteServerNow } from '../automations/serverClock.js'

export const ACTIVITY_POLL_MS = 3000

const tabVisible = () => typeof document === 'undefined' || document.visibilityState !== 'hidden'

// The rows of the activity queue (GET /api/monitor/activity), read again every 3 s while the tab is visible, paused while
// it is hidden and read once when it comes back. Read only (monitorWriteGuard.test.js).
//   source: 'automations' | 'project'; workspaceKey: the project of the source 'project'
//   -> { status: 'loading' | 'ready' | 'failed', rows, schedules, generatedAt, error, refetch }
// `schedules` (the automations of time, source 'automations') and `generated_at` (the server's own clock: it moves the clock of
// the screen, see serverClock.js) come with the rows.
// A failed poll after a good one keeps the rows on screen (`error` says the last read failed).
export function useActivity({ source, workspaceKey = null }) {
  const [state, setState] = useState({ status: 'loading', rows: [], schedules: null, generatedAt: null, error: null })
  const latestRef = useRef(0)
  const inFlightRef = useRef(false)

  const read = useCallback(() => {
    if (inFlightRef.current) return Promise.resolve()
    inFlightRef.current = true
    latestRef.current += 1
    const ticket = latestRef.current
    return monitorApi.fetchActivity({ source, workspaceKey }).then(
      (body) => {
        if (ticket !== latestRef.current) return
        noteServerNow(body?.generated_at)
        setState({
          status: 'ready',
          rows: Array.isArray(body?.rows) ? body.rows : [],
          // `null` when the server sent none (an older server, or the source 'project'): the block of schedules is then absent.
          schedules: Array.isArray(body?.schedules) ? body.schedules : null,
          generatedAt: typeof body?.generated_at === 'number' ? body.generated_at : null,
          error: null,
        })
      },
      (error) => {
        if (ticket !== latestRef.current) return
        setState((current) => (current.status === 'ready' ? { ...current, error } : { status: 'failed', rows: [], schedules: null, generatedAt: null, error }))
      },
    ).finally(() => {
      inFlightRef.current = false
    })
  }, [source, workspaceKey])

  useEffect(() => {
    setState({ status: 'loading', rows: [], schedules: null, generatedAt: null, error: null })
    inFlightRef.current = false
    read()
    const timer = window.setInterval(() => {
      if (tabVisible()) read()
    }, ACTIVITY_POLL_MS)
    const onVisibility = () => {
      if (tabVisible()) read()
    }
    document.addEventListener('visibilitychange', onVisibility)
    return () => {
      latestRef.current += 1
      window.clearInterval(timer)
      document.removeEventListener('visibilitychange', onVisibility)
    }
  }, [read])

  const refetch = useCallback(() => {
    setState((current) => (current.status === 'failed' ? { ...current, status: 'loading', error: null } : current))
    return read()
  }, [read])

  return useMemo(() => ({ ...state, refetch }), [state, refetch])
}
