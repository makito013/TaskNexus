import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { workspacesApi } from '../../../../services/workspacesApi.js'
import { buildRegistryIndex } from './registryIndex.js'

const LOADING = Object.freeze({ status: 'loading', index: null })
const FAILED = Object.freeze({ status: 'failed', index: null })

// The project registry (GET /api/workspaces) for the screens outside the Projects overview (chat, Board):
// read once per mount and shared by everything on the screen.
//   -> { status: 'loading' | 'ready' | 'failed', index: RegistryIndex | null, refetch }
//
// refetch() reads again and resolves only once the new index is in the state (a creation awaits it before
// choosing the new key). With an index already on screen it stays there, status 'ready', while the read is out;
// a failed read keeps it and rejects. Without one (status 'failed', the "Tentar de novo") it goes back to
// 'loading'. Only the answer of the latest read counts.
// `initialIndex` (optional): an index already read elsewhere; the hook starts 'ready' with it and still reads once.
export function useWorkspaceRegistry({ initialIndex = null } = {}) {
  const [registry, setRegistry] = useState(() => (initialIndex ? { status: 'ready', index: initialIndex } : LOADING))
  const registryRef = useRef(registry)
  registryRef.current = registry
  const latestRef = useRef(0)

  const read = useCallback(() => {
    latestRef.current += 1
    const ticket = latestRef.current
    return Promise.resolve()
      .then(() => workspacesApi.fetchWorkspaces({ includeArchived: true }))
      .then((response) => buildRegistryIndex(response))
      .then(
        (index) => {
          if (ticket === latestRef.current) setRegistry({ status: 'ready', index })
        },
        (error) => {
          if (ticket === latestRef.current) setRegistry((current) => (current.index ? current : FAILED))
          throw error
        },
      )
  }, [])

  useEffect(() => {
    // The failure is already told by `status`.
    read().catch(() => {})
    // An unmount makes the pending answer stale.
    return () => {
      latestRef.current += 1
    }
  }, [read])

  const refetch = useCallback(() => {
    if (!registryRef.current.index) setRegistry(LOADING)
    return read()
  }, [read])

  return useMemo(() => ({ ...registry, refetch }), [registry, refetch])
}
