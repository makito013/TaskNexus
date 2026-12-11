// Client of the monitor REST (contract C4 of the automations plan): the activity of a source and the pinned panels of
// a grid. Only the v3 monitor imports it: useActivity.js reads, useMonitorLayout.js is the one writer of a layout
// (see monitorWriteGuard.test.js).
//
// A failed call rejects with an Error that carries `status`, `code` and `field` of the server's `{ code, detail, field }`
// (a body that is not JSON leaves `code` null).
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
    throw error
  }
  return response.json()
}

// source: 'automations' | 'project' (with `workspaceKey`). -> { rows, generated_at }
function activityPath(source, workspaceKey) {
  const search = new URLSearchParams({ source })
  if (source === 'project') search.set('workspace_key', workspaceKey ?? '')
  return `/api/monitor/activity?${search.toString()}`
}

const layoutPath = (layoutId) => `/api/monitor/layouts/${encodeURIComponent(layoutId)}`

export const monitorApi = {
  fetchActivity({ source, workspaceKey } = {}, options) {
    return request(activityPath(source, workspaceKey), {}, options)
  },

  // The layout is created empty on its first read. -> { id, source, workspace_key, panels, updated_at }
  fetchLayout(layoutId) {
    return request(layoutPath(layoutId))
  },

  // panels: [{ kind: 'chat' | 'terminal', ref }]. 422 `too_many_panels` / `too_many_terminal_panels`.
  putLayout(layoutId, panels) {
    return request(layoutPath(layoutId), {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ panels }),
    })
  },
}
