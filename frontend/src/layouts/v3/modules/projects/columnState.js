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

// Where the folds of a scope are kept in the view context. "Todos" ('' = every project) has the key below; a project
// uses its own key (the chat column of the open chat reads the same entry), so folding a folder in a project folds it
// there too. Never call it with '' from a chat: a chat with no project keeps its folds under its own key.
export const ALL_SCOPE_COLUMN_KEY = '@all-chats'
export const columnKeyForScope = (scopeKey) => (scopeKey === '' ? ALL_SCOPE_COLUMN_KEY : scopeKey)

// The one "Esconder todos" / "Mostrar todos" button of a list of folders.
//   ids         the ids of the folders on screen
//   collapsed   the ids folded now
//   forcedOpen  Set of ids that cannot fold (the folder of the open chat; every folder while a search is on): they do
//               not count, and "hide" never folds them
//   searching   a search is on: the button stays but does nothing
// -> null (nothing to fold: zero or one folder), 'disabled' (searching), 'hide' (none of the foldable ones is folded)
//    or 'show' (at least one is). The label and the action come from this one answer, so they cannot disagree.
export function foldAllState({ ids, collapsed, forcedOpen = new Set(), searching = false }) {
  if (searching) return ids.length > 1 ? 'disabled' : null
  const foldable = ids.filter((id) => !forcedOpen.has(id))
  if (foldable.length <= 1) return null
  return foldable.some((id) => collapsed.includes(id)) ? 'show' : 'hide'
}

// The folded ids after the button was pressed. 'hide' folds `ids`, 'show' opens them; the ids that are not in `ids`
// (a folder the filter hides) keep whatever they had.
export function applyFoldAll(collapsed, ids, action) {
  if (action === 'hide') return [...collapsed, ...ids.filter((id) => !collapsed.includes(id))]
  if (action === 'show') return collapsed.filter((id) => !ids.includes(id))
  return collapsed
}
