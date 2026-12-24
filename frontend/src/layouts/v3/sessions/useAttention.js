import { createContext, useContext } from 'react'

// Context of the one list of what waits for the person (AttentionProvider.jsx). The default is INERT: no items and no
// network, so a screen rendered without the provider behaves as if nothing had been read yet.
//   useAttention() -> { items, openType, sources: { chats, terminals, runs } }, each source 'loading' | 'ready' | 'failed'
//   item: { id, type: 'request' | 'problem' | 'done', product, agentName, name, projectName, since, target }
//   openType: what the open chat, which is not an item while it is looked at, would be: its type, or null
// Reading it never polls: any number of consumers share the reads of the provider.
export const INERT_ATTENTION = Object.freeze({
  items: Object.freeze([]),
  openType: null,
  sources: Object.freeze({ chats: 'loading', terminals: 'loading', runs: 'loading' }),
})

export const AttentionContext = createContext(INERT_ATTENTION)

export function useAttention() {
  return useContext(AttentionContext)
}
