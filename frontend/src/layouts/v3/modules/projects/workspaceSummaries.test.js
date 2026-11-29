import { describe, it, expect } from 'vitest'
import { buildAgentBoard, listSessions } from './agentBoard.js'
import { buildRegistryIndex } from './registryIndex.js'
import { CLIENT_DOT, buildWorkspaceSummaries } from './workspaceSummaries.js'

const folder = (path) => [{ id: 1, path, is_primary: true, position: 0, exists: true }]
const project = (id, key, name, archived = false) => ({ id, key, name, origin: 'seed', archived, primary_locked: false, folders: folder(`D:\\x\\${name}`) })

const response = {
  seeded: null,
  workspaces: [
    { id: 1, key: 'Pessoal', name: 'Pessoal', origin: 'seed', archived: false, projects: [
      project(1, 'Pessoal/a', 'a'), project(2, 'Pessoal/b', 'b'), project(3, 'Pessoal/c', 'c'),
      project(4, 'Pessoal/d', 'd'), project(5, 'Pessoal/e', 'e'), project(6, 'Pessoal/old', 'old', true),
    ] },
    { id: 2, key: 'Estudos', name: 'Estudos', origin: 'user', archived: false, projects: [project(7, 'Estudos/x', 'x')] },
    { id: 3, key: 'Velho', name: 'Velho', origin: 'user', archived: true, projects: [] },
  ],
}
const agents = [{ id: 'claude', nome: 'Claude', ia: 'claude' }, { id: 'codex', nome: 'Codex', ia: 'codex' }]

function build({ active = {}, persisted = {}, updatedAtByKey = {}, showArchived = false, hasUnassigned = false } = {}) {
  const registry = buildRegistryIndex(response)
  const board = buildAgentBoard({ registry, agents, active, persisted })
  const rows = listSessions({ registry, agents, active, persisted })
  return buildWorkspaceSummaries({ board, rows, updatedAtByKey, showArchived, hasUnassigned })
}

const byKey = (summary) => Object.fromEntries(summary.items.map((item) => [item.key, item]))

describe('buildWorkspaceSummaries', () => {
  const active = {
    'Pessoal/a::claude': { status: 'running', connected: true, needs_attention: false },
    'Pessoal/b::codex': { status: 'idle', connected: true, needs_attention: true },
    'Estudos/x::claude': { status: 'idle', connected: true, needs_attention: false },
  }
  const persisted = {
    'Pessoal/a::claude': { display_name: 'A', needs_attention: false },
    'Pessoal/b::codex': { display_name: 'B', needs_attention: true },
    'Pessoal/c::claude': { display_name: 'C', needs_attention: false },
    'Estudos/x::claude': { display_name: 'X', needs_attention: false },
  }

  it('counts sessions (terminal and chat), running and waiting rows per workspace', () => {
    const items = byKey(build({ active, persisted }))
    expect(items.Pessoal).toMatchObject({ chatCount: 3, runningCount: 1, waitingCount: 1, projectCount: 5 })
    expect(items.Estudos).toMatchObject({ chatCount: 1, runningCount: 0, waitingCount: 0, projectCount: 1 })
  })

  it('counts waiting as the needs_you ROWS, not the aggregated cards', () => {
    // two sessions of the same project and agent are ONE card but two rows
    const twin = {
      'Pessoal/a::claude': { display_name: 'one', needs_attention: true },
      'Pessoal/a::claude::2': { display_name: 'two', needs_attention: true },
    }
    const summary = build({ persisted: twin })
    expect(byKey(summary).Pessoal.waitingCount).toBe(2)
    expect(summary.totals.waiting).toBe(2)
  })

  it('keeps the order of the board groups: who waits first, then by name', () => {
    const summary = build({ active, persisted })
    expect(summary.items.map((item) => item.key)).toEqual(['Pessoal', 'Estudos'])
  })

  it('hides archived workspaces and shows them on request', () => {
    expect(build({}).items.map((item) => item.key)).not.toContain('Velho')
    const shown = build({ showArchived: true })
    expect(shown.items.map((item) => item.key)).toContain('Velho')
    expect(byKey(shown).Velho.archived).toBe(true)
  })

  it('keeps an archived workspace with someone waiting visible even with the toggle off', () => {
    const waitingInOld = { 'Velho/z::claude': { display_name: 'Esperando', needs_attention: true } }
    const registryWithProject = {
      seeded: null,
      workspaces: [
        ...response.workspaces.slice(0, 2),
        { id: 3, key: 'Velho', name: 'Velho', origin: 'user', archived: true, projects: [project(9, 'Velho/z', 'z')] },
      ],
    }
    const registry = buildRegistryIndex(registryWithProject)
    const board = buildAgentBoard({ registry, agents, active: {}, persisted: waitingInOld })
    const rows = listSessions({ registry, agents, active: {}, persisted: waitingInOld })
    const summary = buildWorkspaceSummaries({ board, rows, showArchived: false })
    expect(summary.items.map((item) => item.key)).toContain('Velho')
    expect(byKey(summary).Velho).toMatchObject({ archived: true, waitingCount: 1, chatCount: 1 })
    expect(summary.totals.waiting).toBe(1)
    // nobody waiting in it: still hidden
    const quiet = buildWorkspaceSummaries({
      board: buildAgentBoard({ registry, agents, active: {}, persisted: {} }),
      rows: listSessions({ registry, agents, active: {}, persisted: {} }),
      showArchived: false,
    })
    expect(quiet.items.map((item) => item.key)).not.toContain('Velho')
  })

  it('counts archived projects only when archived rows are shown', () => {
    expect(byKey(build({})).Pessoal.projectCount).toBe(5)
    expect(byKey(build({ showArchived: true })).Pessoal.projectCount).toBe(6)
  })

  it('adds "Sem workspace" last, only when something lives outside any workspace', () => {
    const outside = { 'NewCo/x::claude': { display_name: 'Fora', needs_attention: true } }
    const without = build({ persisted: outside })
    expect(without.items.some((item) => item.unassigned)).toBe(false)
    const withIt = build({ persisted: outside, hasUnassigned: true })
    const last = withIt.items[withIt.items.length - 1]
    expect(last).toMatchObject({
      key: '__none', unassigned: true, name: 'Sem workspace', path: '/projects/unassigned', chatCount: 1, waitingCount: 1, projectCount: 0, projectTags: [],
    })
  })

  it('takes lastActivity from the latest updated_at and ignores terminal sessions', () => {
    const items = byKey(build({
      active,
      persisted,
      updatedAtByKey: { 'Pessoal/a::claude': 100, 'Pessoal/c::claude': 300 },
    }))
    expect(items.Pessoal.lastActivity).toBe(300)
    // Estudos has a row but no time for it (a terminal session): no activity registered
    expect(items.Estudos.lastActivity).toBeNull()
  })

  it('shows up to 4 project tags and a "+N" for the rest, never an archived project name', () => {
    const items = byKey(build({}))
    expect(items.Pessoal.projectTags).toEqual(['a', 'b', 'c', 'd', '+1'])
    expect(items.Estudos.projectTags).toEqual(['x'])
  })

  it('links each workspace by its encoded key and dots it with the DS colour or the faint ink', () => {
    const items = byKey(build({}))
    expect(items.Pessoal.path).toBe('/projects/w/Pessoal')
    expect(items.Pessoal.dot).toBe(CLIENT_DOT.Pessoal)
    expect(items.Estudos.dot).toBe('--v3-ink-faint')
  })

  it('totals workspaces, chats and waiting', () => {
    const summary = build({ active, persisted })
    expect(summary.totals).toEqual({ workspaces: 2, chats: 4, waiting: 1 })
  })

  it('keeps a "needs you" row of an archived project in the count (never hidden by tidying)', () => {
    const summary = build({ persisted: { 'Pessoal/old::claude': { display_name: 'Velho', needs_attention: true } } })
    expect(byKey(summary).Pessoal.waitingCount).toBe(1)
  })
})
