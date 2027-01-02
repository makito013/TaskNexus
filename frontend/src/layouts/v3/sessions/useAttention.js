import { createContext, useContext } from 'react'

// Context of the one list of what waits for the person (AttentionProvider.jsx). The default is INERT: no items and no
// network, so a screen rendered without the provider behaves as if nothing had been read yet.
//   useAttention() -> { items, pending, openType, runsActive, sources: { chats, terminals, runs, cards } }, each source 'loading' | 'ready' | 'failed'
//   item: { id, type: 'request' | 'problem' | 'done', product, agentName, name, projectName, since, target }
//   pending: { requests: { projects, automations }, problems: [{ runId, at }] }, the open chat included
//   runsActive: an automation is running right now
//   openType: what the open chat, which is not an item while it is looked at, would be: its type, or null
// Reading it never polls: any number of consumers share the reads of the provider.
export const INERT_ATTENTION = Object.freeze({
  items: Object.freeze([]),
  pending: Object.freeze({
    requests: Object.freeze({ projects: 0, automations: 0 }),
    problems: Object.freeze([]),
  }),
  openType: null,
  runsActive: false,
  sources: Object.freeze({ chats: 'loading', terminals: 'loading', runs: 'loading', cards: 'loading' }),
})

export const AttentionContext = createContext(INERT_ATTENTION)

export function useAttention() {
  return useContext(AttentionContext)
}
