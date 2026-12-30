// The one-way copy of the Projetos view into the chats panel, on the arrival at a chat opened from Projetos. Pure: no
// React. "Pasta" and "Só quem espera você" are not copied (the panel has neither).
import { columnKeyForScope } from '../projects/columnState.js'

const SEEDED_FIELDS = ['query', 'state', 'recent']
const EMPTY_FILTERS = Object.freeze({ query: '', state: 'all', recent: 'all' })

// workspaceKey: the scope of the Projetos screen ('' = "Todos"). The patch of the panel's column entry; `seeded` names
// the filters that came from Projetos and were not changed in the panel since.
export function panelSeedFrom(workspaceKey, { getChatsFilters, getColumnState }) {
  const { q, state, recent } = getChatsFilters(workspaceKey)
  return {
    query: q,
    state,
    recent,
    collapsed: [...getColumnState(columnKeyForScope(workspaceKey)).collapsed],
    seeded: [...SEEDED_FIELDS],
  }
}

// A filter changed in the panel is the person's own: it is no longer a copy.
export const ownFilter = (column, patch) => ({
  ...patch,
  seeded: (column.seeded ?? []).filter((field) => !(field in patch)),
})

// Arriving from anywhere else: what was copied and never touched goes away; what was typed in the panel stays.
// Null when there is nothing copied to drop.
export function dropSeed(column) {
  if (!column.seeded?.length) return null
  const patch = { seeded: [] }
  for (const field of column.seeded) patch[field] = EMPTY_FILTERS[field]
  return patch
}
