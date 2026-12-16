import { useEffect, useState } from 'react'
import { automationsApi } from '../../../../services/automationsApi.js'

const IDLE = { status: 'idle', dispatch: [], all: [] }

// The ready-made commands for the "/" menu of the editor (lot 3.5, contract C19.8). Only for an agent that runs slash
// commands. With `folderRef` the folder's own commands come too; without one (the card's folder, or no project chosen
// yet) only the global ones, as the agent's profile sees them.
//   -> { status: 'idle' | 'loading' | 'ready' | 'error', dispatch, all }
//   dispatch: what the menu offers (`handling: dispatch`); all: every name the server knows, with its `handling`
//   (`ui` and `terminal_only` too), so the editor tells "not one the app runs" from "unknown".
export function useReadyCommands({ folderRef, agentId, enabled }) {
  const [state, setState] = useState(IDLE)
  const active = enabled && Boolean(agentId)
  const folder = folderRef || null

  useEffect(() => {
    if (!active) {
      setState(IDLE)
      return undefined
    }
    const controller = new AbortController()
    setState((current) => ({ ...current, status: 'loading' }))
    automationsApi.fetchCommands({ folderRef: folder, agentId }, { signal: controller.signal }).then(
      (items) => {
        const all = Array.isArray(items) ? items : []
        setState({ status: 'ready', dispatch: all.filter((item) => (item?.handling ?? 'dispatch') === 'dispatch'), all })
      },
      (error) => {
        if (error?.name === 'AbortError') return
        setState({ status: 'error', dispatch: [], all: [] })
      },
    )
    return () => controller.abort()
  }, [active, folder, agentId])

  return state
}
