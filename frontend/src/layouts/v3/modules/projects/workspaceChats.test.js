import { describe, it, expect } from 'vitest'
import { filterSessions, listSessions } from './agentBoard.js'
import { NO_WORKSPACE_VALUE, buildRegistryIndex } from './registryIndex.js'
import { applyChatFilters, buildWorkspaceChats } from './workspaceChats.js'

const folder = (path) => [{ id: 1, path, is_primary: true, position: 0, exists: true }]
const project = (id, key, name, archived = false) => ({ id, key, name, origin: 'seed', archived, primary_locked: false, folders: folder(`D:\\x\\${name}`) })

const response = {
  seeded: null,
  workspaces: [
    { id: 1, key: 'Pessoal', name: 'Pessoal', origin: 'seed', archived: false, projects: [
      project(1, 'Pessoal/a', 'alfa'), project(2, 'Pessoal/b', 'beta'), project(3, 'Pessoal/quiet', 'quiet'), project(4, 'Pessoal/old', 'old', true),
    ] },
    { id: 2, key: 'Estudos', name: 'Estudos', origin: 'user', archived: false, projects: [] },
  ],
}
const agents = [{ id: 'claude', nome: 'Claude', ia: 'claude' }, { id: 'codex', nome: 'Codex', ia: 'codex' }]
const registry = buildRegistryIndex(response)

const persisted = {
  'Pessoal/a::claude': { display_name: 'Alfa chat', needs_attention: false },
  'Pessoal/b::claude': { display_name: 'Beta chat', needs_attention: false },
  'Pessoal/b::codex': { display_name: 'Beta terminal', needs_attention: false },
  'Pessoal': { display_name: 'Root', needs_attention: false },
  'Pessoal/lab::claude': { display_name: 'Lab', needs_attention: false },
  'NewCo/x::claude': { display_name: 'Outside', needs_attention: false },
  'Pessoal/old::claude': { display_name: 'Old chat', needs_attention: false },
}
const active = {}

function build({ workspaceKey = 'Pessoal', updatedAtByKey = {}, showArchived = false, onlyWaiting = false, overridePersisted, overrideActive } = {}) {
  const all = listSessions({ registry, agents, active: overrideActive ?? active, persisted: overridePersisted ?? persisted })
  const rows = filterSessions(all, { workspaceKey, onlyWaiting, showArchived })
  return buildWorkspaceChats({ rows, registry, workspaceKey, updatedAtByKey, showArchived })
}

describe('buildWorkspaceChats', () => {
  it('groups the rows by project, the workspace root under "Sem projeto"', () => {
    const { groups, total } = build()
    const byId = Object.fromEntries(groups.map((group) => [group.id, group]))
    expect(byId['Pessoal/a']).toMatchObject({ kind: 'project', title: 'alfa' })
    expect(byId['Pessoal/b'].rows.map((row) => row.title).sort()).toEqual(['Beta chat', 'Beta terminal'])
    expect(byId['root:Pessoal']).toMatchObject({ kind: 'root', title: 'Sem pasta', project: null })
    expect(total).toBe(5)
  })

  it('gives a folder that is not registered its own group with the "(não cadastrada)" title', () => {
    const { groups } = build()
    const lab = groups.find((group) => group.id === 'Pessoal/lab')
    expect(lab).toMatchObject({ kind: 'unregistered', title: 'lab (não cadastrada)' })
  })

  it('lists, in the "Sem workspace" scope, one group per raw key titled by its location', () => {
    const { groups, idleProjects } = build({ workspaceKey: NO_WORKSPACE_VALUE })
    expect(groups).toHaveLength(1)
    expect(groups[0]).toMatchObject({ kind: 'outside', id: 'NewCo/x', title: 'Sem projeto › NewCo/x' })
    expect(idleProjects).toEqual([])
  })

  it('with every scope at once (no route) makes a group per key titled by its location and offers no idle projects', () => {
    const { groups, idleProjects } = build({ workspaceKey: '' })
    const titles = groups.map((group) => group.title)
    expect(titles).toContain('Pessoal › alfa')
    expect(titles).toContain('Sem projeto › NewCo/x')
    expect(groups.find((group) => group.id === 'NewCo/x').kind).toBe('outside')
    expect(groups.find((group) => group.id === 'Pessoal').kind).toBe('root')
    expect(idleProjects).toEqual([])
  })

  it('orders the groups by name, "Sem projeto" last, whatever their state or activity', () => {
    // by name (pt-BR collation): "alfa" before "beta" before "lab (não cadastrada)"
    const names = build().groups.map((group) => group.title)
    expect(names.indexOf('alfa')).toBeLessThan(names.indexOf('beta'))
    expect(names.indexOf('beta')).toBeLessThan(names.indexOf('lab (não cadastrada)'))
    const ids = build().groups.map((group) => group.id)
    // a group that waits for you, or that just had activity, stays where it was
    const waiting = { ...persisted, 'Pessoal/b::claude': { display_name: 'Beta chat', needs_attention: true } }
    expect(build({ overridePersisted: waiting }).groups.map((group) => group.id)).toEqual(ids)
    expect(build({ updatedAtByKey: { 'Pessoal/a::claude': 100, 'Pessoal/lab::claude': 900 } }).groups.map((group) => group.id)).toEqual(ids)
  })

  it('orders the rows in a fixed order: the newest chat created first, sessions with no creation time after them', () => {
    const { groups } = build({ updatedAtByKey: { 'Pessoal/b::claude': 500 } })
    const beta = groups.find((group) => group.id === 'Pessoal/b')
    expect(beta.rows.map((row) => row.key)).toEqual(['Pessoal/b::claude', 'Pessoal/b::codex'])
    expect(beta.rows[0].updatedAt).toBe(500)
    expect(beta.rows[1].updatedAt).toBeNull()
    // the terminal waiting for you does not jump above the chat
    const waiting = { ...persisted, 'Pessoal/b::codex': { display_name: 'Beta terminal', needs_attention: true } }
    const second = build({ overridePersisted: waiting }).groups.find((group) => group.id === 'Pessoal/b')
    expect(second.rows.map((row) => row.key)).toEqual(['Pessoal/b::claude', 'Pessoal/b::codex'])
  })

  it('carries the row fields the tab shows', () => {
    const row = build().groups.find((group) => group.id === 'Pessoal/a').rows[0]
    expect(row).toMatchObject({ key: 'Pessoal/a::claude', title: 'Alfa chat', agentName: 'Claude', agentKind: 'claude', state: 'free' })
    expect(row.item.key).toBe('Pessoal/a::claude')
  })

  it('lists the projects with no session as idle, without the archived ones unless asked', () => {
    expect(build().idleProjects.map((p) => p.name)).toEqual(['quiet'])
    // the archived project has a (hidden) chat: it is not idle either way
    const noChats = { 'Pessoal/a::claude': persisted['Pessoal/a::claude'] }
    expect(build({ overridePersisted: noChats }).idleProjects.map((p) => p.name)).toEqual(['beta', 'quiet'])
    expect(build({ overridePersisted: noChats, showArchived: true }).idleProjects.map((p) => p.name)).toEqual(['beta', 'quiet', 'old'])
  })

  it('has no idle project and no group for a workspace without sessions or projects', () => {
    expect(build({ workspaceKey: 'Estudos' })).toEqual({ groups: [], idleProjects: [], total: 0 })
  })

  it('hides the chats of an archived project unless asked, but never one that needs you', () => {
    expect(build().groups.some((group) => group.id === 'Pessoal/old')).toBe(false)
    expect(build({ showArchived: true }).groups.some((group) => group.id === 'Pessoal/old')).toBe(true)
    const waiting = { ...persisted, 'Pessoal/old::claude': { display_name: 'Old chat', needs_attention: true } }
    const group = build({ overridePersisted: waiting }).groups.find((g) => g.id === 'Pessoal/old')
    expect(group.rows[0]).toMatchObject({ state: 'needs_you' })
    expect(group.rows[0].item.archived).toBe(true)
  })

  it('keeps only the rows it is given (the "only who waits" filter applies before)', () => {
    const waiting = { ...persisted, 'Pessoal/a::claude': { display_name: 'Alfa chat', needs_attention: true } }
    const { groups, total } = build({ onlyWaiting: true, overridePersisted: waiting })
    expect(groups.map((group) => group.id)).toEqual(['Pessoal/a'])
    expect(total).toBe(1)
  })

  it('ignores a time that is not a finite number', () => {
    const { groups } = build({ updatedAtByKey: { 'Pessoal/a::claude': 'soon', 'Pessoal/b::claude': NaN } })
    expect(groups.flatMap((group) => group.rows).every((row) => row.updatedAt === null)).toBe(true)
  })

  it('puts "Sem projeto" after every project group, even when it holds the freshest or the waiting chat', () => {
    const rootFirst = build({ updatedAtByKey: { Pessoal: 999 } })
    const ids = rootFirst.groups.map((group) => group.id)
    expect(ids[ids.length - 1]).toBe('root:Pessoal')

    const waiting = { ...persisted, Pessoal: { display_name: 'Root', needs_attention: true } }
    const waitingRoot = build({ overridePersisted: waiting }).groups.map((group) => group.id)
    expect(waitingRoot[waitingRoot.length - 1]).toBe('root:Pessoal')
  })
})

describe('applyChatFilters', () => {
  const sessionRows = () => {
    const all = listSessions({ registry, agents, active, persisted })
    const rows = filterSessions(all, { workspaceKey: 'Pessoal', showArchived: false })
    // alfa: running + live, beta (claude): needs you + saved, beta (codex): stopped + saved, the rest free
    const patch = {
      'Pessoal/a::claude': { state: 'running', live: true },
      'Pessoal/b::claude': { state: 'needs_you', live: false },
      'Pessoal/b::codex': { state: 'stopped', live: false },
    }
    return rows.map((row) => ({ ...row, ...patch[row.key] }))
  }
  const keysOf = (rows) => rows.map((row) => row.key).sort()

  it('keeps every row, and counts them by state, when no filter is set', () => {
    const { shown, counts } = applyChatFilters(sessionRows(), 'Pessoal', { q: '', state: 'all', live: 'all' })
    expect(shown).toHaveLength(5)
    expect(counts).toEqual({ all: 5, needs_you: 1, running: 1, stopped: 1 })
  })

  it('filters by state, but the counts ignore the state chip being pressed', () => {
    const { shown, counts } = applyChatFilters(sessionRows(), 'Pessoal', { q: '', state: 'needs_you', live: 'all' })
    expect(keysOf(shown)).toEqual(['Pessoal/b::claude'])
    expect(counts).toEqual({ all: 5, needs_you: 1, running: 1, stopped: 1 })
  })

  it('separates the live chats from the saved ones', () => {
    const rows = sessionRows()
    expect(keysOf(applyChatFilters(rows, 'Pessoal', { q: '', state: 'all', live: 'active' }).shown)).toEqual(['Pessoal/a::claude'])
    expect(applyChatFilters(rows, 'Pessoal', { q: '', state: 'all', live: 'saved' }).shown).toHaveLength(4)
  })

  it('searches the title, the agent and the group, ignoring case and accents', () => {
    const rows = sessionRows()
    expect(keysOf(applyChatFilters(rows, 'Pessoal', { q: 'ALFA', state: 'all', live: 'all' }).shown)).toEqual(['Pessoal/a::claude'])
    expect(keysOf(applyChatFilters(rows, 'Pessoal', { q: 'codex', state: 'all', live: 'all' }).shown)).toEqual(['Pessoal/b::codex'])
    expect(keysOf(applyChatFilters(rows, 'Pessoal', { q: 'nao cadastrada', state: 'all', live: 'all' }).shown)).toEqual(['Pessoal/lab::claude'])
    expect(applyChatFilters(rows, 'Pessoal', { q: 'zzz', state: 'all', live: 'all' }).shown).toEqual([])
  })

  it('counts over the search and the live filter', () => {
    const { counts } = applyChatFilters(sessionRows(), 'Pessoal', { q: '', state: 'all', live: 'saved' })
    expect(counts).toEqual({ all: 4, needs_you: 1, running: 0, stopped: 1 })
  })
})
