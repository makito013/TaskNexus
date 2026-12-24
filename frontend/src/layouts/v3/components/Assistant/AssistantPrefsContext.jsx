import { createContext, useContext, useMemo, useState } from 'react'
import { clearPlace, readPlace, writePlace } from './assistantGeometry.js'
import { DEFAULT_PREFS, readPrefs, writePrefs } from './assistantPrefs.js'

const noop = () => {}
// Outside the provider: the defaults, and nothing can be changed.
const AssistantPrefsContext = createContext({
  ...DEFAULT_PREFS, place: null, unsaved: false, setEnabled: noop, setPet: noop, setPlace: noop, resetPlace: noop,
})

// { enabled, pet: 'auto' | pet id, place: { x, y } | null (the default place), unsaved, setEnabled, setPet, setPlace, resetPlace }
//   unsaved: the browser refused to keep a choice, which holds until the page is reloaded
export const useAssistantPrefs = () => useContext(AssistantPrefsContext)

export function AssistantPrefsProvider({ children }) {
  const [prefs, setPrefs] = useState(readPrefs)
  const [place, setPlaceState] = useState(readPlace)
  // Apart: a position that was saved says nothing about a choice that was not.
  const [refused, setRefused] = useState({ prefs: false, place: false })

  const value = useMemo(() => {
    const changePrefs = (change) => {
      const next = { ...prefs, ...change }
      setPrefs(next)
      const saved = writePrefs(next)
      setRefused((current) => ({ ...current, prefs: !saved }))
    }
    const changePlace = (next) => {
      setPlaceState(next)
      const saved = next === null ? clearPlace() : writePlace(next)
      setRefused((current) => ({ ...current, place: !saved }))
    }
    return {
      ...prefs,
      place,
      unsaved: refused.prefs || refused.place,
      setEnabled: (enabled) => changePrefs({ enabled }),
      setPet: (pet) => changePrefs({ pet }),
      setPlace: changePlace,
      resetPlace: () => changePlace(null),
    }
  }, [prefs, place, refused])

  return <AssistantPrefsContext.Provider value={value}>{children}</AssistantPrefsContext.Provider>
}
