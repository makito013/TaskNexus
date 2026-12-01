import { useEffect, useState } from 'react'
import { workspacesApi } from '../../../../services/workspacesApi.js'
import { buildRegistryIndex } from '../projects/registryIndex.js'

const LOADING = Object.freeze({ status: 'loading', index: null })
const FAILED = Object.freeze({ status: 'failed', index: null })

// The workspace registry the Projects screen already reads (GET /api/workspaces), read ONCE per mount of the
// chat route and shared by everything on the screen: the name of the project and the workspace of the path.
//   -> { status: 'loading' | 'ready' | 'failed', index: RegistryIndex | null }
// A failure is told apart from "still loading" (it used to be swallowed): the screen falls back to the
// Workspaces home either way, but each case has its own test. No retry: leaving and coming back reads again.
export function useWorkspaceRegistry() {
  const [registry, setRegistry] = useState(LOADING)

  useEffect(() => {
    let cancelled = false
    Promise.resolve()
      .then(() => workspacesApi.fetchWorkspaces({ includeArchived: true }))
      .then((response) => buildRegistryIndex(response))
      .then(
        (index) => {
          if (!cancelled) setRegistry({ status: 'ready', index })
        },
        () => {
          if (!cancelled) setRegistry(FAILED)
        },
      )
    return () => {
      cancelled = true
    }
  }, [])

  return registry
}
