import { useEffect, useState } from 'react'
import { automationsApi } from '../../../../services/automationsApi.js'

export const PREVIEW_DEBOUNCE_MS = 300

// What the agent would receive, rendered by the SERVER (the same templating the runner uses): the client never builds
// this text. Reads again 300 ms after the last change and aborts the request that is still out.
//   -> { status: 'idle' | 'loading' | 'ready' | 'failed', preview: { mode, text, env, problems } | null }
export function useCommandPreview({ agentId, command, params, cardId, enabled = true }) {
  const [state, setState] = useState({ status: 'idle', preview: null })
  const paramsKey = JSON.stringify(params ?? {})
  const active = enabled && Boolean(agentId) && command.trim() !== ''

  useEffect(() => {
    if (!active) {
      setState({ status: 'idle', preview: null })
      return undefined
    }
    const controller = new AbortController()
    const timer = window.setTimeout(() => {
      setState((current) => ({ status: 'loading', preview: current.preview }))
      automationsApi
        .previewCommand({ agentId, command, params: JSON.parse(paramsKey), cardId }, { signal: controller.signal })
        .then(
          (preview) => setState({ status: 'ready', preview }),
          (error) => {
            if (error?.name === 'AbortError') return
            setState({ status: 'failed', preview: null })
          },
        )
    }, PREVIEW_DEBOUNCE_MS)
    return () => {
      window.clearTimeout(timer)
      controller.abort()
    }
  }, [active, agentId, command, paramsKey, cardId])

  return state
}
