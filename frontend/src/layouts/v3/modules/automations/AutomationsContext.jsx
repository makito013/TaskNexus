import { createContext, useContext } from 'react'

// What the screen of Automações reads once and hands down: the capabilities of the agents, the automations (and
// their writes), the runs (and the cancel) and `go(path)` to navigate. The components below render what is in here
// and call what is in here; none of them touches the network (automationWriteGuard.test.js).
const AutomationsContext = createContext(null)

export const AutomationsProvider = AutomationsContext.Provider

export function useAutomationsData() {
  const value = useContext(AutomationsContext)
  if (!value) throw new Error('useAutomationsData needs an <AutomationsProvider>')
  return value
}
