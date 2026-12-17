// The answers of GET /api/monitor/grids and of the grid writes, for the tests that mount the monitor with monitorApi
// spied (the screens must never fall into a real fetch).
export const GRID_LIMITS = { max_layouts: 8, max_panels: 12, max_terminal_panels: 6, max_name_length: 24 }

export function gridOf(panels = [], { id = 'automations', name = 'Grade 1', position = 0, revision = 1, source = 'automations', workspaceKey = null } = {}) {
  return { id, name, source, workspace_key: workspaceKey, position, revision, persisted: revision > 0, panels, updated_at: revision ? 1 : null }
}

export function gridListOf(...layouts) {
  return { source: layouts[0]?.source ?? 'automations', workspace_key: layouts[0]?.workspace_key ?? null, layouts, limits: GRID_LIMITS }
}

// The answer of a write: the grid it wrote and the whole list of the scope.
export function gridWritten(layout, ...others) {
  return { layout, layouts: [layout, ...others] }
}
