import { createContext, useContext, useEffect } from 'react'

// Lets the screen of a module tell the shell how it is (phrase, pet state and
// actions) without the shell knowing the screen's data. The shell provides
// `report`; a screen calls useIslandReport(moduleId, content) with a MEMOIZED
// content object. The report is tagged with the module id, so a stale report of
// another module is never used, and it is cleared when the screen unmounts.
//
//   { message, state, actions?,  the phrase, the pet state and [{ label, onClick }]
//     bubble?,    'sticky' (stays until handled) | 'brief' (goes away by itself)
//     announce?,  true: the shell reads the message out (ScreenReportAnnouncer)
//     turnKey?,   the turn a "working" report is about: it is told once per turn
//     scope?,     what tells apart two reports of one module (the chat's key)
//     waiting?,   only the chat: whether it is asking something of the person (absent: not known yet)
//     failed?,    true: something really failed (the assistant wears an error face; late tasks are not a failure)
//     loading? }  true while the source is being read: this report settles nothing
//
// The optional fields are the screen's decision, never deduced from `state`.
// Without `bubble` and `announce` a report is silent and only waits to be looked at.
const IslandReportContext = createContext(null)

export const IslandProvider = IslandReportContext.Provider

export function useIslandReport(moduleId, content) {
  const report = useContext(IslandReportContext)

  useEffect(() => {
    if (report) report({ moduleId, ...content })
  }, [report, moduleId, content])

  useEffect(() => {
    if (!report) return undefined
    return () => report(null)
  }, [report])
}
