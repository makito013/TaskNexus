import { createContext, useContext } from 'react'

// How a chip of the thread (the Agent/Task tool, the permission card of a sub-agent) reaches the detail of the
// sub-agent without the props going through every bubble. The screen provides it; outside the chat screen (or
// before the conversation had any sub-agent) there is none, and the chips stay as they were.
//   byId            the entries of the reducer (`state.subagents.byId`)
//   open(id, from)  opens the detail of one sub-agent; `from` is the element the focus returns to
export const SubagentLinkContext = createContext(null)

export function useSubagentLinks() {
  return useContext(SubagentLinkContext)
}
