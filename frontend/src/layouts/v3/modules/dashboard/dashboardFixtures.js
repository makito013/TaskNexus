// The widgets of the Dashboard for the tests: rows in the shape of GET /api/monitor/grids?source=dashboard and a server
// in memory with the rules of the real one (order, revision, limit, refusals).
export const DASHBOARD_LIMITS = { max_layouts: 8, max_panels: 12, max_terminal_panels: 6, max_name_length: 24 }

export function widget(id, extra = {}) {
  return {
    id, name: `Grade ${id}`, source: 'dashboard', workspace_key: null, position: 0, revision: 1, persisted: true,
    panels: [], updated_at: 1, kind: 'chat_grid', auto: null, removed_keys: [], ...extra,
  }
}

export const waitingWidget = (id = 'w', extra = {}) => widget(id, { name: 'Esperando você', kind: 'waiting', ...extra })

export function refusal(status, code, body = {}) {
  return Object.assign(new Error(code), { status, code, field: null, body: { code, ...body } })
}

export const noAnswer = () => new TypeError('Failed to fetch')

const copy = (value) => JSON.parse(JSON.stringify(value))

// `server.rows` is the stored list: a test changes it to play the other device. The four functions stand in for the
// ones of monitorApi (see `installServer`).
export function createDashboardServer(...rows) {
  let nextId = 1
  const server = { rows: rows.map((row, position) => ({ ...row, position })) }
  const renumber = () => { server.rows = server.rows.map((row, position) => ({ ...row, position })) }
  const written = (row) => copy({ layout: row, layouts: server.rows })
  const indexOf = (id) => {
    const index = server.rows.findIndex((row) => row.id === id)
    if (index < 0) throw refusal(404, 'layout_not_found')
    return index
  }

  server.fetchActivity = async () => ({ rows: [], grids: [], generated_at: 1 })
  server.saved = []
  const savedLeft = () => copy({ grids: server.saved })
  server.fetchSavedGrids = async () => savedLeft()
  server.discardSavedGrids = async (grids) => {
    server.saved = server.saved.filter((grid) => !grids.some((seen) => seen.id === grid.id && seen.revision === grid.revision))
    return savedLeft()
  }
  server.importSavedGrids = async (ids) => {
    const room = DASHBOARD_LIMITS.max_layouts - server.rows.length
    const created = server.saved.filter((grid) => ids.includes(grid.id)).slice(0, room)
    server.saved = server.saved.filter((grid) => !created.includes(grid))
    server.rows.push(...created.map((grid) => widget(`from-${grid.id}`, { name: grid.name })))
    renumber()
    return { ...savedLeft(), created: copy(created), layouts: copy(server.rows) }
  }
  server.fetchGrids = async () => copy({ source: 'dashboard', workspace_key: null, layouts: server.rows, limits: DASHBOARD_LIMITS })
  server.createGrid = async ({ name, kind = 'chat_grid', panels = [], index, auto = null, removedKeys = [] }) => {
    if (server.rows.length >= DASHBOARD_LIMITS.max_layouts) throw refusal(409, 'too_many_layouts')
    const id = `new${nextId}`
    nextId += 1
    const position = index === undefined ? server.rows.length : Math.min(index, server.rows.length)
    server.rows.splice(position, 0, widget(id, { name, kind, panels, auto, removed_keys: removedKeys }))
    renumber()
    return written(server.rows[position])
  }
  server.deleteGrid = async (id, revision) => {
    const index = indexOf(id)
    const row = server.rows[index]
    if (row.revision !== revision) throw refusal(409, 'layout_conflict', { layout: copy(row) })
    server.rows.splice(index, 1)
    renumber()
    return written(row)
  }
  server.moveGrid = async (id, direction) => {
    const index = indexOf(id)
    const target = direction === 'earlier' ? index - 1 : index + 1
    if (target >= 0 && target < server.rows.length) {
      [server.rows[index], server.rows[target]] = [server.rows[target], server.rows[index]]
      renumber()
    }
    return written(server.rows[indexOf(id)])
  }
  server.pinGrid = async (id, panels) => {
    const row = server.rows[indexOf(id)]
    const keys = panels.map(keyOf)
    row.panels = [...row.panels, ...copy(panels).filter((panel) => !row.panels.some((stored) => keyOf(stored) === keyOf(panel)))]
    row.removed_keys = row.removed_keys.filter((key) => !keys.includes(key))
    row.revision += 1
    return written(row)
  }
  server.unpinGrid = async (id, keys) => {
    const row = server.rows[indexOf(id)]
    row.panels = row.panels.filter((panel) => !keys.includes(keyOf(panel)))
    row.removed_keys = [...new Set([...row.removed_keys, ...keys])]
    row.revision += 1
    return written(row)
  }
  server.swapGrid = async (id, incoming, outgoing) => {
    const row = server.rows[indexOf(id)]
    const chat = (key) => ({ kind: 'chat', ref: { chat_session_key: key } })
    row.panels = [...row.panels.filter((panel) => keyOf(panel) !== outgoing && keyOf(panel) !== incoming), chat(incoming), chat(outgoing)]
    row.revision += 1
    return written(row)
  }
  server.updateGrid = async (id, { name, auto }) => {
    const row = server.rows[indexOf(id)]
    if (name !== undefined) row.name = name
    if (auto !== undefined) {
      row.auto = auto && {
        origins: Object.fromEntries(auto.origins.map((origin) => [origin, row.auto?.origins[origin] ?? 100])),
        workspace_keys: auto.workspace_keys ?? null,
      }
    }
    row.revision += 1
    return written(row)
  }
  return server
}

const keyOf = ({ ref }) => ref.run_id ?? ref.chat_session_key ?? ref.pty_session_key

// Puts the server behind the client: `vi.spyOn` of each route. -> the spies by name.
export function installServer(vi, client, server) {
  return Object.fromEntries(['fetchActivity', 'fetchGrids', 'createGrid', 'deleteGrid', 'moveGrid', 'pinGrid', 'unpinGrid', 'swapGrid', 'updateGrid', 'fetchSavedGrids', 'importSavedGrids', 'discardSavedGrids'].map((route) => (
    [route, vi.spyOn(client, route).mockImplementation((...args) => server[route](...args))]
  )))
}
