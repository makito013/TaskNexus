import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { automationsApi } from '../../../../services/automationsApi.js'
import { noteServerNow } from './serverClock.js'

export const PREVIEW_DEBOUNCE_MS = 400

// The preview "Próximos disparos" (POST /api/automations/schedule-preview, a read): the next instants of the rule and, for
// `before_due`, the cards that enter now. Asked 400 ms after the last change of a COMPLETE rule; an answer that comes back
// out of order is dropped (a ticket, as useBoardColumns does).
//   config: the `trigger_config` of the form, or null while a field is missing
//   -> { status: 'idle' | 'incomplete' | 'loading' | 'ready' | 'refused' | 'failed', data, refusal, retry }
// `refused` is a 422 of the server about the rule itself (`schedule_in_past`, `schedule_time_invalid`): `refusal` carries its
// `code` and `field`, and the field shows the message (no list).
//   useCardFolder (lot 3.5): "the card's folder"; with no folder, a `before_due` lists the cards of every project.
export function useSchedulePreview({ enabled, config, folderRef = null, cardFilter = null, useCardFolder = false, automationId = null, zoneKey = '' }) {
  const [state, setState] = useState({ status: 'idle', data: null, refusal: null })
  const ticketRef = useRef(0)
  // The filter is a new object on every render: its text is what says it changed.
  const filterKey = JSON.stringify(cardFilter)
  const body = useMemo(
    () => (config ? JSON.stringify({ config, folderRef, filterKey, useCardFolder, automationId, zoneKey }) : null),
    [config, folderRef, filterKey, useCardFolder, automationId, zoneKey],
  )
  const [attempt, setAttempt] = useState(0)

  useEffect(() => {
    ticketRef.current += 1
    const ticket = ticketRef.current
    if (!enabled) {
      setState({ status: 'idle', data: null, refusal: null })
      return undefined
    }
    if (!body) {
      setState({ status: 'incomplete', data: null, refusal: null })
      return undefined
    }
    // The last list stays (dimmed) while the new one is being asked for.
    setState((current) => ({ status: 'loading', data: current.data, refusal: null }))
    const timer = window.setTimeout(() => {
      automationsApi.schedulePreview({ triggerConfig: config, folderRef, ...(cardFilter ? { cardFilter } : {}), useCardFolder, automationId }).then(
        (data) => {
          if (ticket !== ticketRef.current) return
          noteServerNow(data?.server_now)
          setState({ status: 'ready', data, refusal: null })
        },
        (error) => {
          if (ticket !== ticketRef.current) return
          if (error?.status === 422) setState({ status: 'refused', data: null, refusal: { code: error.code, field: error.field } })
          else setState((current) => ({ status: 'failed', data: current.data, refusal: null }))
        },
      )
    }, PREVIEW_DEBOUNCE_MS)
    return () => window.clearTimeout(timer)
    // `body` stands for config, folderRef, cardFilter, useCardFolder, automationId and zoneKey.
  }, [enabled, body, attempt])

  const retry = useCallback(() => setAttempt((value) => value + 1), [])
  return useMemo(() => ({ ...state, retry }), [state, retry])
}
