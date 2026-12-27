// Client of the monitor REST: the activity of a source (contract C4 of the automations plan) and the named grids of a
// source (contract C24 of phase 4). In v3 useActivity.js reads the activity and the callers of
// the grid routes are the hooks of the Dashboard (dashboardWriteGuard.test.js).
//
// A failed call rejects with an Error that carries `status`, `code` and `field` of the server's `{ code, detail, field }`
// and `body`, the whole JSON (the 409 `layout_conflict` brings the current grid in `body.layout`). A body that is not
// JSON leaves `code` and `body` null; a request that never got an answer rejects with the error of `fetch` (no `status`).
async function request(path, init = {}, { signal } = {}) {
  const response = await fetch(path, signal ? { ...init, signal } : init)
  if (!response.ok) {
    let body = null
    try {
      body = await response.json()
    } catch {
      /* non-JSON body */
    }
    const error = new Error(typeof body?.detail === 'string' ? body.detail : `HTTP ${response.status}`)
    error.status = response.status
    error.code = typeof body?.code === 'string' ? body.code : null
    error.field = typeof body?.field === 'string' ? body.field : null
    error.body = body && typeof body === 'object' ? body : null
    throw error
  }
  return response.json()
}

const sendJson = (method, body) => ({
  method,
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify(body),
})

// source: 'automations' | 'dashboard' | 'project' (with `workspaceKey`). The scope of the activity and of the grids.
function scopeSearch(source, workspaceKey) {
  const search = new URLSearchParams({ source })
  if (source === 'project') search.set('workspace_key', workspaceKey ?? '')
  return search
}

const GRIDS = '/api/monitor/grids'
const SAVED_GRIDS = '/api/monitor/saved-grids'
const gridPath = (id, action = '') => `${GRIDS}/${encodeURIComponent(id)}${action ? `/${action}` : ''}`

export const monitorApi = {
  // -> { rows, generated_at, ... }. A project also asks for its older chats (rows with `recent: false`): the queue
  // decides what to show, and the grid can always resolve a pinned chat. The dialogs of a Dashboard grid ask with
  // `includeAll`: every open run, chat and terminal, named in `open_keys`, and what was taken out of a grid.
  fetchActivity({ source, workspaceKey, includeAll = false } = {}, options) {
    const search = scopeSearch(source, workspaceKey)
    if (source === 'project' || includeAll) search.set('include', 'all')
    return request(`/api/monitor/activity?${search.toString()}`, {}, options)
  },

  // -> { source, workspace_key, layouts: [layout] (empty only for the dashboard), limits }. Never writes on the server.
  fetchGrids({ source, workspaceKey } = {}) {
    return request(`${GRIDS}?${scopeSearch(source, workspaceKey).toString()}`)
  },

  // Every write below -> { layout, layouts } (the whole list of the scope, in order).
  // Everything after `name` only travels when given (the "Desfazer" of a deleted grid sends it). `kind`, `auto` and
  // `removedKeys` are of the dashboard only: the other sources refuse them.
  createGrid({ source, workspaceKey, name, panels, index, kind, auto, removedKeys, overflow } = {}) {
    const body = { source, name }
    if (source === 'project') body.workspace_key = workspaceKey ?? ''
    if (panels !== undefined) body.panels = panels
    if (index !== undefined) body.index = index
    if (kind !== undefined) body.kind = kind
    if (auto !== undefined) body.auto = auto
    if (removedKeys !== undefined) body.removed_keys = removedKeys
    if (overflow !== undefined) body.overflow = overflow
    return request(GRIDS, sendJson('POST', body))
  },

  // Dashboard only: the name and the automatic entry. A field left out is not changed; `auto: null` turns it off.
  updateGrid(id, { name, auto } = {}) {
    return request(gridPath(id), sendJson('PATCH', { name, auto }))
  },

  // `revision`: the one this device read; another one answers 409 `layout_conflict`. -> `layout` is the deleted grid as
  // the server held it.
  deleteGrid(id, revision) {
    return request(`${gridPath(id)}?${new URLSearchParams({ revision: String(revision) }).toString()}`, { method: 'DELETE' })
  },

  // panels: [{ kind: 'chat' | 'terminal', ref }], merged at the end by the server.
  // `overflow` (dashboard only): over the caps too, the new ones then wait for a seat instead of being refused.
  pinGrid(id, panels, { overflow } = {}) {
    return request(gridPath(id, 'pin'), sendJson('POST', { panels, overflow }))
  },

  // Dashboard only: the panel `incoming`, which waits for a seat, trades places with `outgoing`.
  swapGrid(id, incoming, outgoing) {
    return request(gridPath(id, 'swap'), sendJson('POST', { in: incoming, out: outgoing }))
  },

  // keys: the panel keys (`ref.run_id` or `ref.chat_session_key`) to let go of.
  unpinGrid(id, keys) {
    return request(gridPath(id, 'unpin'), sendJson('POST', { keys }))
  },

  // The grids saved in the monitors the Dashboard replaced -> { grids: [{ id, name, source, workspace_key, panel_count, revision }] }.
  fetchSavedGrids() {
    return request(SAVED_GRIDS)
  },

  // Brings them to the Dashboard while there is room -> { created, grids (the ones left), layouts (the Dashboard) }.
  importSavedGrids(ids) {
    return request(`${SAVED_GRIDS}/import`, sendJson('POST', { ids }))
  },

  // grids: [{ id, revision }] as they were read; one that changed since stays -> { grids } (the ones left)
  discardSavedGrids(grids) {
    return request(`${SAVED_GRIDS}/discard`, sendJson('POST', { grids: grids.map(({ id, revision }) => ({ id, revision })) }))
  },

  // direction: 'earlier' | 'later' (a swap with the neighbour on the server's order).
  moveGrid(id, direction) {
    return request(gridPath(id, 'move'), sendJson('POST', { direction }))
  },
}
