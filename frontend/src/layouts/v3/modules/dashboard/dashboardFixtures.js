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
  return server
}

// Puts the server behind the client: `vi.spyOn` of each route. -> the spies by name.
export function installServer(vi, client, server) {
  return Object.fromEntries(['fetchGrids', 'createGrid', 'deleteGrid', 'moveGrid'].map((route) => (
    [route, vi.spyOn(client, route).mockImplementation((...args) => server[route](...args))]
  )))
}
