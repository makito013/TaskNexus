import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { automationsApi } from '../../../../services/automationsApi.js'

export const RUNS_POLL_MS = 3000
const PAGE = 50

const tabVisible = () => typeof document === 'undefined' || document.visibilityState !== 'hidden'

// The runs (GET /api/automations/runs), read again every 3 s while the tab is visible and once when it comes back.
// One of the two files that write (cancel); see automationWriteGuard.test.js.
//   -> { status, runs, error, hasMore, loadingMore, refetch, loadMore, cancel }
// The newest page is the one that is polled; older pages, once loaded, are kept and merged (a run is told by its id).
export function useRuns() {
  const [state, setState] = useState({ status: 'loading', head: [], older: [], nextBefore: null, error: null })
  const [loadingMore, setLoadingMore] = useState(false)
  const latestRef = useRef(0)
  const inFlightRef = useRef(false)
  const stateRef = useRef(state)
  stateRef.current = state

  const readHead = useCallback(() => {
    if (inFlightRef.current) return Promise.resolve()
    inFlightRef.current = true
    latestRef.current += 1
    const ticket = latestRef.current
    return automationsApi.fetchRuns({ limit: PAGE }).then(
      (body) => {
        if (ticket !== latestRef.current) return
        setState((current) => ({
          status: 'ready',
          head: body.runs,
          older: current.older,
          // The cursor of the older pages is theirs once one was loaded; before that it is the one of the head.
          nextBefore: current.older.length ? current.nextBefore : body.next_before,
          error: null,
        }))
      },
      (error) => {
        if (ticket !== latestRef.current) return
        setState((current) => (current.status === 'ready' ? { ...current, error } : { ...current, status: 'failed', error }))
      },
    ).finally(() => {
      inFlightRef.current = false
    })
  }, [])

  useEffect(() => {
    readHead()
    const timer = window.setInterval(() => {
      if (tabVisible()) readHead()
    }, RUNS_POLL_MS)
    const onVisibility = () => {
      if (tabVisible()) readHead()
    }
    document.addEventListener('visibilitychange', onVisibility)
    return () => {
      latestRef.current += 1
      window.clearInterval(timer)
      document.removeEventListener('visibilitychange', onVisibility)
    }
  }, [readHead])

  const retry = useCallback(() => {
    setState((current) => (current.status === 'failed' ? { ...current, status: 'loading', error: null } : current))
    return readHead()
  }, [readHead])

  const loadMore = useCallback(() => {
    const cursor = stateRef.current.nextBefore
    if (cursor === null || cursor === undefined) return Promise.resolve()
    setLoadingMore(true)
    return automationsApi.fetchRuns({ limit: PAGE, before: cursor }).then(
      (body) => setState((current) => ({
        ...current,
        older: [...current.older, ...body.runs],
        nextBefore: body.next_before,
      })),
      (error) => setState((current) => ({ ...current, error })),
    ).finally(() => setLoadingMore(false))
  }, [])

  const cancel = useCallback(
    (runId) => automationsApi.cancelRun(runId).then((answer) => {
      readHead()
      return answer
    }),
    [readHead],
  )

  const runs = useMemo(() => {
    const seen = new Set(state.head.map((run) => run.id))
    return [...state.head, ...state.older.filter((run) => !seen.has(run.id))]
  }, [state.head, state.older])

  return useMemo(
    () => ({
      status: state.status,
      runs,
      error: state.error,
      hasMore: state.nextBefore !== null && state.nextBefore !== undefined,
      loadingMore,
      refetch: retry,
      loadMore,
      cancel,
    }),
    [state.status, state.error, state.nextBefore, runs, loadingMore, retry, loadMore, cancel],
  )
}
