// The state of the chats column of a workspace, kept per workspace key in the view context (memory only) so a
// trip to the home or to a chat finds the column as it was left. Pure: no React.
// collapsed: ids of the collapsed project groups. scrollTop: where the list was scrolled to.
// The list beside the open chat reads and writes the same entry (same query, state and folds) and adds `live`
// ('all' | 'active' | 'saved'), which only it has: absent here means 'all'.
export const DEFAULT_COLUMN_STATE = Object.freeze({
  query: '',
  state: 'all',
  collapsed: Object.freeze([]),
  scrollTop: 0,
})

export const mergeColumnState = (current, patch) => ({ ...DEFAULT_COLUMN_STATE, ...current, ...patch })

export const toggleCollapsed = (collapsed, id) => (
  collapsed.includes(id) ? collapsed.filter((entry) => entry !== id) : [...collapsed, id]
)
