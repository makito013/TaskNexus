import { useEffect, useState } from 'react'
import { automationsApi } from '../../../../services/automationsApi.js'

// The ready-made commands (`handling: dispatch`) of a project, for the editor. Only for an agent that runs slash
// commands; without a project it reads nothing.
//   -> { status: 'idle' | 'loading' | 'ready' | 'failed', commands: [{ name, description }] }
export function useReadyCommands({ folderRef, agentId, enabled }) {
  const [state, setState] = useState({ status: 'idle', commands: [] })
  const active = enabled && Boolean(folderRef) && Boolean(agentId)

  useEffect(() => {
    if (!active) {
      setState({ status: 'idle', commands: [] })
      return undefined
    }
    const controller = new AbortController()
    setState((current) => ({ status: 'loading', commands: current.commands }))
    automationsApi.fetchCommands({ folderRef, agentId }, { signal: controller.signal }).then(
      (commands) => setState({ status: 'ready', commands }),
      (error) => {
        if (error?.name === 'AbortError') return
        setState({ status: 'failed', commands: [] })
      },
    )
    return () => controller.abort()
  }, [active, folderRef, agentId])

  return state
}
