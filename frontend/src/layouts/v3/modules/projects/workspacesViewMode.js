import { useCallback, useState } from 'react'

// The ONLY file of modules/projects/ that touches web storage (readOnlyGuard.test.js names it): the
// Cards / Lista choice of the Workspaces screen is a per-browser preference. Storage can be missing or
// throw (private window, blocked site data): the choice then lives in memory for this screen and nothing leaks.
export const VIEW_MODE_STORAGE_KEY = 'tasknexus.v3.workspacesView'

const DEFAULT_MODE = 'cards'
const normalize = (value) => (value === 'list' ? 'list' : DEFAULT_MODE)

function readStoredMode() {
  try {
    return normalize(window.localStorage.getItem(VIEW_MODE_STORAGE_KEY))
  } catch {
    // Storage unavailable: the default stands (deliberate fallback, not an ignored error).
    return DEFAULT_MODE
  }
}

// -> ['cards' | 'list', setMode]. Never throws.
export function useWorkspacesViewMode() {
  const [mode, setModeState] = useState(readStoredMode)
  const setMode = useCallback((next) => {
    const value = normalize(next)
    setModeState(value)
    try {
      window.localStorage.setItem(VIEW_MODE_STORAGE_KEY, value)
    } catch {
      // Storage unavailable: the choice stays in memory only.
    }
  }, [])
  return [mode, setMode]
}
