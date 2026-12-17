// Client of the monitor REST: the activity of a source (contract C4 of the automations plan) and the named grids of a
// source (contract C24 of phase 4). Only the v3 monitor imports it: useActivity.js reads the activity, useMonitorLayout.js
// is the one caller of the grid routes (see monitorWriteGuard.test.js).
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

// source: 'automations' | 'project' (with `workspaceKey`). The scope of the activity and of the grids.
function scopeSearch(source, workspaceKey) {
  const search = new URLSearchParams({ source })
  if (source === 'project') search.set('workspace_key', workspaceKey ?? '')
  return search
}

const GRIDS = '/api/monitor/grids'
const gridPath = (id, action = '') => `${GRIDS}/${encodeURIComponent(id)}${action ? `/${action}` : ''}`

export const monitorApi = {
  // -> { rows, generated_at, ... }. A project also asks for its older chats (rows with `recent: false`): the queue
  // decides what to show, and the grid can always resolve a pinned chat.
  fetchActivity({ source, workspaceKey } = {}, options) {
    const search = scopeSearch(source, workspaceKey)
    if (source === 'project') search.set('include', 'all')
    return request(`/api/monitor/activity?${search.toString()}`, {}, options)
  },

  // -> { source, workspace_key, layouts: [layout] (never empty), limits }. Never writes on the server.
  fetchGrids({ source, workspaceKey } = {}) {
    return request(`${GRIDS}?${scopeSearch(source, workspaceKey).toString()}`)
  },

  // Every write below -> { layout, layouts } (the whole list of the scope, in order).
  // `panels` and `index` only travel when given (the "Desfazer" of a deleted grid sends both).
  createGrid({ source, workspaceKey, name, panels, index } = {}) {
    const body = { source, name }
    if (source === 'project') body.workspace_key = workspaceKey ?? ''
    if (panels !== undefined) body.panels = panels
    if (index !== undefined) body.index = index
    return request(GRIDS, sendJson('POST', body))
  },

  renameGrid(id, name) {
    return request(gridPath(id), sendJson('PATCH', { name }))
  },

  // `revision`: the one this device read; another one answers 409 `layout_conflict`. -> `layout` is the deleted grid as
  // the server held it.
  deleteGrid(id, revision) {
    return request(`${gridPath(id)}?${new URLSearchParams({ revision: String(revision) }).toString()}`, { method: 'DELETE' })
  },

  // panels: [{ kind: 'chat' | 'terminal', ref }], merged at the end by the server.
  pinGrid(id, panels) {
    return request(gridPath(id, 'pin'), sendJson('POST', { panels }))
  },

  // keys: the panel keys (`ref.run_id` or `ref.chat_session_key`) to let go of.
  unpinGrid(id, keys) {
    return request(gridPath(id, 'unpin'), sendJson('POST', { keys }))
  },

  // direction: 'earlier' | 'later' (a swap with the neighbour on the server's order).
  moveGrid(id, direction) {
    return request(gridPath(id, 'move'), sendJson('POST', { direction }))
  },
}
