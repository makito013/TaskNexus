import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { automationsApi } from '../../../../services/automationsApi.js'
import { deviceSkewSeconds, serverNow, subscribeServerClock } from './serverClock.js'

// The list is read once more this long after the earliest instant an armed schedule was due (contingency C77): the
// scheduler ticks every 15 s, so by then the fire, `next_fire_at` and `last_run` have moved. No fixed polling.
export const AFTER_FIRE_REREAD_SECONDS = 20
const MAX_TIMER_MS = 60 * 60 * 1000

// The automations (GET /api/automations) and their writes. One of the two files that write (the other is useRuns.js):
// automationWriteGuard.test.js keeps every other file of the module off the writing calls of the api.
//   -> { status, automations, error, refetch, create, update, setEnabled, remove, runNow }
// `create`, `update`, `setEnabled`, `remove` and `runNow` resolve with the server's answer and reject with the
// server's error ({ code, field, detail, body }); the list in memory follows the answer. `onRunCreated(run)` is told
// of a run a "Rodar agora" made (the runs list reads again).
export function useAutomations({ onRunCreated } = {}) {
  const [state, setState] = useState({ status: 'loading', automations: [], error: null })
  const latestRef = useRef(0)
  const onRunCreatedRef = useRef(onRunCreated)
  onRunCreatedRef.current = onRunCreated

  const read = useCallback(() => {
    latestRef.current += 1
    const ticket = latestRef.current
    return automationsApi.fetchAutomations().then(
      (automations) => {
        if (ticket === latestRef.current) setState({ status: 'ready', automations, error: null })
      },
      (error) => {
        if (ticket !== latestRef.current) return
        // A list already on screen stays; only the first read can fail the screen.
        setState((current) => (current.status === 'ready' ? current : { status: 'failed', automations: [], error }))
      },
    )
  }, [])

  useEffect(() => {
    read()
    return () => {
      latestRef.current += 1
    }
  }, [read])

  // One re-read after the earliest armed fire (the list would otherwise say "em menos de 1 min" for ever), and one when the
  // tab comes back. A due time whose re-read is already behind is left out (the server shows it as a problem once it is
  // long overdue), so it never keeps the fires still ahead from arming the timer. The offset of the server's clock is a
  // dependency: a list that answered before `schedule-info` is measured again once the server's time is known.
  const [recheck, setRecheck] = useState(0)
  const clockOffset = useSyncExternalStore(subscribeServerClock, deviceSkewSeconds)
  useEffect(() => {
    const now = serverNow()
    const due = state.automations
      .filter((item) => item.schedule?.state === 'armed' && typeof item.schedule.next_fire_at === 'number')
      .map((item) => item.schedule.next_fire_at)
      .filter((at) => at + AFTER_FIRE_REREAD_SECONDS > now)
    if (due.length === 0) return undefined
    const wait = (Math.min(...due) + AFTER_FIRE_REREAD_SECONDS - now) * 1000
    const timer = window.setTimeout(() => {
      if (wait > MAX_TIMER_MS) setRecheck((value) => value + 1)
      else read()
    }, Math.min(wait, MAX_TIMER_MS))
    return () => window.clearTimeout(timer)
  }, [state.automations, read, recheck, clockOffset])
  useEffect(() => {
    const onVisibility = () => {
      if (document.visibilityState !== 'hidden') read()
    }
    document.addEventListener('visibilitychange', onVisibility)
    return () => document.removeEventListener('visibilitychange', onVisibility)
  }, [read])

  const retry = useCallback(() => {
    setState((current) => (current.status === 'failed' ? { status: 'loading', automations: [], error: null } : current))
    return read()
  }, [read])

  const replaceOne = useCallback((automation) => {
    latestRef.current += 1 // an older read that is still out would put the old row back
    setState((current) => ({
      ...current,
      // Only a list that was read is 'ready': one row must not pass for a list whose first read failed or is out.
      status: current.status === 'ready' ? 'ready' : current.status,
      automations: current.automations.some((item) => item.id === automation.id)
        ? current.automations.map((item) => (item.id === automation.id ? automation : item))
        : [...current.automations, automation],
    }))
    return automation
  }, [])

  // After a write the server's list is read again (last_run, active_runs, a failed first read); the answer of the
  // write is already in memory meanwhile. The write's own result does not wait for the read.
  const writeThenRead = useCallback((promise, apply) => promise.then((result) => {
    const value = apply(result)
    read()
    return value
  }), [read])
  const create = useCallback((input) => writeThenRead(automationsApi.createAutomation(input), replaceOne), [writeThenRead, replaceOne])
  const update = useCallback((id, input) => writeThenRead(automationsApi.updateAutomation(id, input), replaceOne), [writeThenRead, replaceOne])
  const setEnabled = useCallback((id, enabled) => writeThenRead(automationsApi.setEnabled(id, enabled), replaceOne), [writeThenRead, replaceOne])
  const remove = useCallback(
    (id) => writeThenRead(automationsApi.deleteAutomation(id), () => {
      latestRef.current += 1
      setState((current) => ({ ...current, automations: current.automations.filter((item) => item.id !== id) }))
    }),
    [writeThenRead],
  )
  const runNow = useCallback(
    (id, body) => automationsApi.runNow(id, body).then((run) => {
      onRunCreatedRef.current?.(run)
      read() // last_run and active_runs moved
      return run
    }),
    [read],
  )

  return useMemo(
    () => ({ ...state, refetch: retry, create, update, setEnabled, remove, runNow }),
    [state, retry, create, update, setEnabled, remove, runNow],
  )
}
