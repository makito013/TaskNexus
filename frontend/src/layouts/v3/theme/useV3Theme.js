import { useCallback, useEffect, useState } from 'react'

export const THEME_STORAGE_KEY = 'tasknexus.v3.theme'
export const THEMES = ['light', 'dark']
export const DEFAULT_THEME = 'light'

export function isTheme(value) {
  return THEMES.includes(value)
}

export function readStoredTheme() {
  try {
    const stored = window.localStorage.getItem(THEME_STORAGE_KEY)
    return isTheme(stored) ? stored : null
  } catch {
    // localStorage can throw (private window, blocked site data): treat as unset.
    return null
  }
}

function writeStoredTheme(theme) {
  try {
    window.localStorage.setItem(THEME_STORAGE_KEY, theme)
    return true
  } catch {
    // Persisting is a convenience; the theme still applies for this session.
    return false
  }
}

// Stored choice > theme from the appearance settings > light.
export function resolveTheme(appearanceTheme) {
  return readStoredTheme() || (isTheme(appearanceTheme) ? appearanceTheme : DEFAULT_THEME)
}

// The v3 theme lives in the browser only (ADR-06): the choice is written to
// localStorage and never to the appearance settings of the shared database.
//   unsaved: the browser refused to keep the choice, which holds until the page is reloaded
export function useV3Theme({ initialTheme } = {}) {
  const [theme, applyTheme] = useState(() => resolveTheme(initialTheme))
  const [unsaved, setUnsaved] = useState(false)

  useEffect(() => {
    document.documentElement.dataset.theme = theme
  }, [theme])

  const setTheme = useCallback((next) => {
    setUnsaved(!writeStoredTheme(next))
    applyTheme(next)
  }, [])

  return { theme, setTheme, unsaved }
}
