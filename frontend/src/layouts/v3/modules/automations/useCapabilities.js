import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { automationsApi } from '../../../../services/automationsApi.js'

// What each agent can do (GET /api/automations/capabilities), read once per mount of the screen. The editor filters
// itself by this table; the screen never hard-codes the matrix.
//   -> { status: 'loading' | 'ready' | 'failed', data, error, refetch }
export function useCapabilities() {
  const [state, setState] = useState({ status: 'loading', data: null, error: null })
  const latestRef = useRef(0)

  const read = useCallback(() => {
    latestRef.current += 1
    const ticket = latestRef.current
    setState((current) => (current.data ? current : { status: 'loading', data: null, error: null }))
    return automationsApi.fetchCapabilities().then(
      (data) => {
        if (ticket === latestRef.current) setState({ status: 'ready', data, error: null })
      },
      (error) => {
        if (ticket === latestRef.current) setState((current) => (current.data ? current : { status: 'failed', data: null, error }))
      },
    )
  }, [])

  useEffect(() => {
    read()
    return () => {
      latestRef.current += 1
    }
  }, [read])

  // `models`: the enabled models of the chat catalog, or null when the server could not read it (ADR-AUT-33).
  return useMemo(() => ({ ...state, models: state.data?.models ?? null, refetch: read }), [state, read])
}
