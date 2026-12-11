import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { monitorApi } from '../../../../services/monitorApi.js'
import { MAX_PANELS, MAX_TERMINAL_PANELS, countTerminals, panelKey } from './activityModel.js'

// The pinned panels of one grid (GET/PUT /api/monitor/layouts/{id}). The ONE writer of a layout
// (monitorWriteGuard.test.js). The grid is read once per mount and after every write; another device's pins show on the
// next mount.
//   -> { status: 'loading' | 'ready' | 'failed', panels, pin(newPanels), unpin(key), retry }
// pin() and unpin() resolve to { ok: true } or { ok: false, code } ('layout_not_ready', 'too_many_terminal_panels',
// 'too_many_panels', or the code of the server); nothing is pinned partially: the whole list is written or none of it.
// Nothing is written before the grid was read (a PUT replaces the whole list, so one built from an unread grid would wipe
// the panels pinned elsewhere). Writes of one device run one after the other, each one building on the list the previous
// one saved.
export function useMonitorLayout(layoutId) {
  const [state, setState] = useState({ status: 'loading', panels: [] })
  const aliveRef = useRef(true)
  // The list the server holds as far as this device knows; null until the grid was read.
  const savedRef = useRef(null)
  const queueRef = useRef(Promise.resolve())
  const generationRef = useRef(0)

  const read = useCallback(() => monitorApi.fetchLayout(layoutId).then(
    (layout) => {
      if (!aliveRef.current) return
      const panels = Array.isArray(layout?.panels) ? layout.panels : []
      savedRef.current = panels
      setState({ status: 'ready', panels })
    },
    () => {
      if (aliveRef.current) setState((current) => (current.status === 'ready' ? current : { status: 'failed', panels: [] }))
    },
  ), [layoutId])

  useEffect(() => {
    aliveRef.current = true
    generationRef.current += 1
    savedRef.current = null
    setState({ status: 'loading', panels: [] })
    read()
    return () => {
      aliveRef.current = false
    }
  }, [read])

  // build(saved) -> the whole next list; runs when its turn comes, on the latest saved list.
  const write = useCallback((build) => {
    const generation = generationRef.current
    const job = queueRef.current.then(() => {
      if (generation !== generationRef.current || savedRef.current === null) return { ok: false, code: 'layout_not_ready' }
      const next = build(savedRef.current)
      if (next.length > MAX_PANELS) return { ok: false, code: 'too_many_panels' }
      if (countTerminals(next) > MAX_TERMINAL_PANELS) return { ok: false, code: 'too_many_terminal_panels' }
      return monitorApi.putLayout(layoutId, next).then(
        (layout) => {
          const saved = Array.isArray(layout?.panels) ? layout.panels : next
          if (generation === generationRef.current) savedRef.current = saved
          if (aliveRef.current) setState({ status: 'ready', panels: saved })
          return { ok: true }
        },
        (error) => ({ ok: false, code: error?.code ?? 'request_failed' }),
      )
    })
    queueRef.current = job
    return job
  }, [layoutId])

  // Adds panels at the end (one already pinned is left where it is).
  const pin = useCallback((panels) => write((saved) => {
    const taken = new Set(saved.map(panelKey))
    return [...saved, ...panels.filter((panel) => !taken.has(panelKey(panel)))]
  }), [write])

  const unpin = useCallback((key) => write((saved) => saved.filter((panel) => panelKey(panel) !== key)), [write])

  const retry = useCallback(() => {
    savedRef.current = null
    setState({ status: 'loading', panels: [] })
    return read()
  }, [read])

  return useMemo(() => ({ ...state, pin, unpin, retry }), [state, pin, unpin, retry])
}
