import { describe, it, expect } from 'vitest'
import { filterSessions, listSessions } from './agentBoard.js'
import { buildChatDirectory } from './chatDirectory.js'
import { buildRegistryIndex } from './registryIndex.js'

const registry = buildRegistryIndex({
  seeded: null,
  workspaces: [{ id: 1, key: 'Pessoal', name: 'Pessoal', origin: 'seed', archived: false, projects: [
    { id: 1, key: 'Pessoal/a', name: 'alfa', origin: 'seed', archived: false, primary_locked: false, folders: [{ id: 1, path: 'D:\\x', is_primary: true, position: 0, exists: true }] },
  ] }],
})
const agents = [{ id: 'claude', nome: 'Claude', ia: 'claude' }]
const rowsOf = (persisted, active = {}) => filterSessions(listSessions({ registry, agents, active, persisted }), { showArchived: false })

describe('buildChatDirectory edge cases (QA)', () => {
  it('returns an empty, well-formed directory for no rows', () => {
    expect(buildChatDirectory({ rows: [] })).toEqual({
      workspaces: [], total: 0, overall: 0, overallWaiting: 0, counts: { all: 0, needs_you: 0, running: 0, stopped: 0 },
    })
  })

  it('does not match the words "undefined" or "null" against a row that has no agent', () => {
    const rows = rowsOf({ Pessoal: { display_name: 'Raiz', needs_attention: false } })
    expect(buildChatDirectory({ rows, query: 'undefined' }).total).toBe(0)
    expect(buildChatDirectory({ rows, query: 'null' }).total).toBe(0)
  })

  it('keeps total, overall and the sum of the workspace totals consistent under filters', () => {
    const rows = rowsOf({
      'Pessoal/a::claude': { display_name: 'Um', needs_attention: true },
      'Pessoal/a::claude::2': { display_name: 'Dois', needs_attention: false },
    })
    const directory = buildChatDirectory({ rows, state: 'needs_you' })
    expect(directory.total).toBe(1)
    expect(directory.overall).toBe(2)
    expect(directory.workspaces.reduce((sum, workspace) => sum + workspace.total, 0)).toBe(directory.total)
  })

  it('treats a query made only of spaces as no search', () => {
    const rows = rowsOf({ 'Pessoal/a::claude': { display_name: 'Um', needs_attention: false } })
    expect(buildChatDirectory({ rows, query: '   ' }).total).toBe(1)
  })

  it('does not mutate the rows it receives', () => {
    const rows = rowsOf({
      'Pessoal/a::claude': { display_name: 'Um', needs_attention: false },
      'Pessoal/a::claude::2': { display_name: 'Dois', needs_attention: true },
    })
    const snapshot = JSON.stringify(rows)
    buildChatDirectory({ rows, query: 'um', state: 'all' })
    expect(JSON.stringify(rows)).toBe(snapshot)
  })
})
