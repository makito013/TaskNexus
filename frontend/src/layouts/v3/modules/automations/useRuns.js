import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { automationsApi } from '../../../../services/automationsApi.js'

export const RUNS_POLL_MS = 3000
const PAGE = 50

const tabVisible = () => typeof document === 'undefined' || document.visibilityState !== 'hidden'

// The runs (GET /api/automations/runs), read again every 3 s while the tab is visible and once when it comes back.
// One of the two files that write (cancel, retryNow, switchAgent, ack); see automationWriteGuard.test.js.
//   -> { status, runs, error, hasMore, loadingMore, refetch, loadMore, cancel, retryNow, switchAgent, ack }
// The newest page is the one that is polled; older pages, once loaded, are kept and merged (a run is told by its id).
export function useRuns() {
  const [state, setState] = useState({ status: 'loading', head: [], older: [], nextBefore: null, error: null })
  const [loadingMore, setLoadingMore] = useState(false)
  const latestRef = useRef(0)
  const inFlightRef = useRef(false)
  const stateRef = useRef(state)
  stateRef.current = state

  // `force`: a read after an action. It does not wait for the one in flight (that one may have started before the action
  // and would paint the old state): it takes the newest ticket, so the older answer is dropped.
  const readHead = useCallback((force = false) => {
    if (inFlightRef.current && !force) return Promise.resolve()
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
      if (ticket === latestRef.current) inFlightRef.current = false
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

  // Every action on a run is followed by a read of the head: the row shows what the server now says, never a guess.
  const act = useCallback(
    (call) => call.then((answer) => {
      readHead(true)
      return answer
    }, (error) => {
      // A 409 (the run is no longer waiting) means the list in memory is stale.
      if (error?.status === 409) readHead(true)
      throw error
    }),
    [readHead],
  )
  const cancel = useCallback((runId) => act(automationsApi.cancelRun(runId)), [act])
  const retryNow = useCallback((runId) => act(automationsApi.retryNow(runId)), [act])
  const switchAgent = useCallback((runId, agentId) => act(automationsApi.switchAgent(runId, agentId)), [act])
  const ack = useCallback((runId) => act(automationsApi.ackRun(runId)), [act])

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
      retryNow,
      switchAgent,
      ack,
    }),
    [state.status, state.error, state.nextBefore, runs, loadingMore, retry, loadMore, cancel, retryNow, switchAgent, ack],
  )
}

export const RUNS_BY_STATUS_PAGE = PAGE

// The runs of ONE status the server filters (`?status=skipped`, `?status=waiting_retry`): the filters "Puladas" and "Em espera"
// show what the server answers, not a cut of the last 50 of the list. Read when `status` is set, read again every 3 s while the
// tab is visible. `automationId` narrows it to one automation.
//   -> { state: 'idle' | 'loading' | 'ready' | 'failed', runs, full, refetch }   (`full`: the answer filled the page, older ones exist)
export function useRunsByStatus({ status, automationId = null }) {
  const [state, setState] = useState({ state: 'idle', runs: [], full: false })
  const ticketRef = useRef(0)

  const read = useCallback((showLoading) => {
    if (!status) return Promise.resolve()
    ticketRef.current += 1
    const ticket = ticketRef.current
    if (showLoading) setState({ state: 'loading', runs: [], full: false })
    return automationsApi.fetchRuns({ status, automationId: automationId || undefined, limit: PAGE }).then(
      (body) => {
        if (ticket === ticketRef.current) setState({ state: 'ready', runs: body.runs, full: body.runs.length >= PAGE })
      },
      () => {
        if (ticket !== ticketRef.current) return
        // A list already on screen stays while a poll fails; only the first read can fail the filter.
        setState((current) => (current.state === 'ready' ? current : { state: 'failed', runs: [], full: false }))
      },
    )
  }, [status, automationId])

  useEffect(() => {
    if (!status) {
      ticketRef.current += 1
      setState({ state: 'idle', runs: [], full: false })
      return undefined
    }
    read(true)
    const timer = window.setInterval(() => {
      if (tabVisible()) read(false)
    }, RUNS_POLL_MS)
    return () => {
      ticketRef.current += 1
      window.clearInterval(timer)
    }
  }, [status, automationId, read])

  const refetch = useCallback(() => read(true), [read])
  return useMemo(() => ({ ...state, refetch }), [state, refetch])
}
