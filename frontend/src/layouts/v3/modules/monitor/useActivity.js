import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { monitorApi } from '../../../../services/monitorApi.js'
import { noteServerNow } from '../automations/serverClock.js'

export const ACTIVITY_POLL_MS = 3000

const tabVisible = () => typeof document === 'undefined' || document.visibilityState !== 'hidden'

// The rows of the activity (GET /api/monitor/activity), read again every 3 s while the tab is visible, paused while
// it is hidden and read once when it comes back. Read only (monitorWriteGuard.test.js).
//   source: 'automations' | 'project' | 'dashboard'; workspaceKey: the project of the source 'project'
//   enabled: false reads nothing (a Dashboard with no chat grid)
//   -> { status: 'loading' | 'ready' | 'failed', rows, grids, schedules, generatedAt, error, refetch, reload }
// `grids` (source 'dashboard'): what each chat grid shows and what waits for a seat, [{ id, panel_keys, overflow_keys }].
// `refetch` does nothing while a read is in flight; `reload` (after a write) starts a new one and drops the old answer. Both resolve
// true when what they read is on the screen.
// `schedules` (the automations of time, source 'automations') and `generated_at` (the server's own clock: it moves the clock of
// the screen, see serverClock.js) come with the rows.
// A failed poll after a good one keeps the rows on screen (`error` says the last read failed).
const INITIAL = Object.freeze({ status: 'loading', rows: [], grids: [], schedules: null, generatedAt: null, error: null })

export function useActivity({ source, workspaceKey = null, enabled = true }) {
  const [state, setState] = useState(INITIAL)
  const latestRef = useRef(0)
  const inFlightRef = useRef(false)

  const read = useCallback(() => {
    if (inFlightRef.current) return Promise.resolve(false)
    inFlightRef.current = true
    latestRef.current += 1
    const ticket = latestRef.current
    return monitorApi.fetchActivity({ source, workspaceKey }).then(
      (body) => {
        if (ticket !== latestRef.current) return false
        noteServerNow(body?.generated_at)
        setState({
          status: 'ready',
          rows: Array.isArray(body?.rows) ? body.rows : [],
          grids: Array.isArray(body?.grids) ? body.grids : [],
          // `null` when the server sent none (an older server, or the source 'project'): the block of schedules is then absent.
          schedules: Array.isArray(body?.schedules) ? body.schedules : null,
          generatedAt: typeof body?.generated_at === 'number' ? body.generated_at : null,
          error: null,
        })
        return true
      },
      (error) => {
        if (ticket !== latestRef.current) return false
        setState((current) => (current.status === 'ready' ? { ...current, error } : { ...INITIAL, status: 'failed', error }))
        return false
      },
    ).finally(() => {
      // A read that was dropped does not free the place of the one that replaced it.
      if (ticket === latestRef.current) inFlightRef.current = false
    })
  }, [source, workspaceKey])

  useEffect(() => {
    setState(INITIAL)
    inFlightRef.current = false
    if (!enabled) return undefined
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
  }, [read, enabled])

  const refetch = useCallback(() => {
    setState((current) => (current.status === 'failed' ? { ...current, status: 'loading', error: null } : current))
    return read()
  }, [read])

  const reload = useCallback(() => {
    inFlightRef.current = false
    return read()
  }, [read])

  return useMemo(() => ({ ...state, refetch, reload }), [state, refetch, reload])
}

const OPEN_INITIAL = Object.freeze({ status: 'loading', rows: [], openKeys: [] })

// One read of everything open (`include=all` of the Dashboard), for the dialogs of a grid: nothing is polled.
//   enabled: false reads nothing   -> { status: 'loading' | 'ready' | 'failed', rows, openKeys, retry }
export function useOpenActivity({ enabled = true } = {}) {
  const [state, setState] = useState(OPEN_INITIAL)
  const [attempt, setAttempt] = useState(0)

  useEffect(() => {
    if (!enabled) return undefined
    let current = true
    setState(OPEN_INITIAL)
    monitorApi.fetchActivity({ source: 'dashboard', includeAll: true }).then(
      (body) => {
        if (current) setState({ status: 'ready', rows: body?.rows ?? [], openKeys: body?.open_keys ?? [] })
      },
      () => {
        if (current) setState({ ...OPEN_INITIAL, status: 'failed' })
      },
    )
    return () => { current = false }
  }, [enabled, attempt])

  const retry = useCallback(() => setAttempt((value) => value + 1), [])
  return useMemo(() => ({ ...state, retry }), [state, retry])
}
