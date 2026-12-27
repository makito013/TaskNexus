import { createContext, useContext, useEffect, useMemo, useState } from 'react'
import { POSITION_KEY, clearPlace, readPlace, writePlace } from './assistantGeometry.js'
import { DEFAULT_PREFS, PREFS_KEY, readPrefs, writePrefs } from './assistantPrefs.js'

const noop = () => {}
// Outside the provider: the defaults, and nothing can be changed.
const AssistantPrefsContext = createContext({
  ...DEFAULT_PREFS, place: null, unsaved: false, setEnabled: noop, setPet: noop, setRailStyle: noop, setPlace: noop, resetPlace: noop,
})

// { enabled, pet: 'auto' | pet id, railStyle: 'robots' | 'plain', place: { x, y } | null (the default place), unsaved,
//   setEnabled, setPet, setRailStyle, setPlace, resetPlace }
//   unsaved: the browser refused to keep a choice, which holds until the page is reloaded
export const useAssistantPrefs = () => useContext(AssistantPrefsContext)

const NOTHING_REFUSED = Object.freeze({})

// Other tabs of this device change the same choices: each change starts from what is saved now, and this tab follows
// what another one saves. Only the choices the browser refused to keep live here, and they win over the saved ones.
export function AssistantPrefsProvider({ children }) {
  const [prefs, setPrefs] = useState(() => readPrefs())
  const [place, setPlaceState] = useState(readPlace)
  // Apart: a position that was saved says nothing about a choice that was not.
  const [refusedPrefs, setRefusedPrefs] = useState(NOTHING_REFUSED)
  const [placeRefused, setPlaceRefused] = useState(false)

  useEffect(() => {
    const onStorage = ({ key }) => {
      // A null key: the whole storage was cleared.
      if (key === null || key === PREFS_KEY) setPrefs((current) => ({ ...readPrefs(current), ...refusedPrefs }))
      if ((key === null || key === POSITION_KEY) && !placeRefused) setPlaceState(readPlace())
    }
    window.addEventListener('storage', onStorage)
    return () => window.removeEventListener('storage', onStorage)
  }, [refusedPrefs, placeRefused])

  const value = useMemo(() => {
    const changePrefs = (change) => {
      const own = { ...refusedPrefs, ...change }
      const next = { ...readPrefs(prefs), ...own }
      setPrefs(next)
      setRefusedPrefs(writePrefs(next) ? NOTHING_REFUSED : own)
    }
    const changePlace = (next) => {
      setPlaceState(next)
      setPlaceRefused(!(next === null ? clearPlace() : writePlace(next)))
    }
    return {
      ...prefs,
      place,
      unsaved: refusedPrefs !== NOTHING_REFUSED || placeRefused,
      setEnabled: (enabled) => changePrefs({ enabled }),
      setPet: (pet) => changePrefs({ pet }),
      setRailStyle: (railStyle) => changePrefs({ railStyle }),
      setPlace: changePlace,
      resetPlace: () => changePlace(null),
    }
  }, [prefs, place, refusedPrefs, placeRefused])

  return <AssistantPrefsContext.Provider value={value}>{children}</AssistantPrefsContext.Provider>
}
