import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { automationsApi } from '../../../../services/automationsApi.js'
import { noteServerNow, noteServerZone } from './serverClock.js'

// The time zone of the server and the clock it reads (GET /api/automations/schedule-info), and the ONE write of the zone
// (PUT /api/automations/timezone): automationWriteGuard.test.js keeps every other file off `putTimezone`.
//   -> { status: 'loading' | 'ready' | 'failed', info: { server_now, timezone, limits } | null, saving, refetch, save(name) }
// `save(name)` resolves with the new zone and rejects with the server's error ({ code, field, detail }): `timezone_invalid`
// (the name is not a zone) or `tzdata_missing`. A `null` name goes back to the automatic zone. Every answer teaches the
// screen the server's time (serverClock.js).
export function useScheduleInfo({ enabled = true } = {}) {
  const [state, setState] = useState({ status: enabled ? 'loading' : 'idle', info: null })
  const [saving, setSaving] = useState(false)
  const ticketRef = useRef(0)

  const learn = useCallback((timezone, serverNow) => {
    noteServerNow(serverNow)
    noteServerZone(timezone?.status === 'ok' ? timezone.name : null)
  }, [])

  const read = useCallback(() => {
    ticketRef.current += 1
    const ticket = ticketRef.current
    return automationsApi.getScheduleInfo().then(
      (info) => {
        if (ticket !== ticketRef.current) return
        learn(info?.timezone, info?.server_now)
        setState({ status: 'ready', info })
      },
      () => {
        if (ticket !== ticketRef.current) return
        // An answer already on screen stays; only the first read can fail.
        setState((current) => (current.info ? current : { status: 'failed', info: null }))
      },
    )
  }, [learn])

  useEffect(() => {
    if (!enabled) return undefined
    read()
    return () => {
      ticketRef.current += 1
    }
  }, [enabled, read])

  const save = useCallback(async (name) => {
    setSaving(true)
    try {
      const answer = await automationsApi.putTimezone(name)
      ticketRef.current += 1 // a read still out would put the old zone back
      learn(answer.timezone, answer.server_now)
      setState((current) => ({ status: 'ready', info: { ...(current.info ?? {}), timezone: answer.timezone, server_now: answer.server_now } }))
      return answer.timezone
    } finally {
      setSaving(false)
    }
  }, [learn])

  const refetch = useCallback(() => {
    setState((current) => (current.status === 'failed' ? { ...current, status: 'loading' } : current))
    return read()
  }, [read])

  return useMemo(() => ({ ...state, saving, refetch, save }), [state, saving, refetch, save])
}
