import { useCallback, useEffect, useState } from 'react'
import { automationsApi } from '../../../../services/automationsApi.js'

// The agents a waiting run may move to (GET /api/automations/runs/{id}/agent-options): each one says whether the frozen
// snapshot of the run fits it and, when it does not, why. Read once when the panel opens; a reading hook, it never writes.
//   -> { status: 'loading' | 'ready' | 'failed', agents, refetch }
export function useAgentOptions(runId, { enabled = true } = {}) {
  const [state, setState] = useState({ status: 'loading', agents: [] })
  const [attempt, setAttempt] = useState(0)

  useEffect(() => {
    if (!enabled) return undefined
    const controller = new AbortController()
    setState((current) => (current.status === 'ready' ? current : { status: 'loading', agents: [] }))
    automationsApi.fetchAgentOptions(runId, { signal: controller.signal }).then(
      (body) => setState({ status: 'ready', agents: Array.isArray(body?.agents) ? body.agents : [] }),
      (error) => {
        if (error?.name === 'AbortError') return
        setState({ status: 'failed', agents: [] })
      },
    )
    return () => controller.abort()
  }, [runId, enabled, attempt])

  const refetch = useCallback(() => setAttempt((value) => value + 1), [])
  return { ...state, refetch }
}
