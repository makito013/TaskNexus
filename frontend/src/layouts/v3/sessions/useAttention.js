import { createContext, useContext } from 'react'

// Context of the one list of what waits for the person (AttentionProvider.jsx). The default is INERT: no items and no
// network, so a screen rendered without the provider behaves as if nothing had been read yet.
//   useAttention() -> { items, sources: { chats, terminals, runs } }, each source 'loading' | 'ready' | 'failed'
//   item: { id, type: 'request' | 'problem' | 'done', product, agentName, name, projectName, since, target }
// Reading it never polls: any number of consumers share the reads of the provider.
export const INERT_ATTENTION = Object.freeze({
  items: Object.freeze([]),
  sources: Object.freeze({ chats: 'loading', terminals: 'loading', runs: 'loading' }),
})

export const AttentionContext = createContext(INERT_ATTENTION)

export function useAttention() {
  return useContext(AttentionContext)
}
