import { describe, it, expect } from 'vitest'
import { filterSessions, listSessions } from './agentBoard.js'
import { buildChatDirectory, folderOptions, folderSections } from './chatDirectory.js'
import { NO_WORKSPACE_VALUE, buildRegistryIndex } from './registryIndex.js'

const folder = (path) => [{ id: 1, path, is_primary: true, position: 0, exists: true }]
const project = (id, key, name, archived = false) => ({
  id, key, name, origin: 'seed', archived, primary_locked: false, folders: folder(`D:\\x\\${name}`),
})

const registry = buildRegistryIndex({
  seeded: null,
  workspaces: [
    { id: 1, key: 'Pessoal', name: 'Pessoal', origin: 'seed', archived: false, projects: [
      project(1, 'Pessoal/a', 'alfa'), project(2, 'Pessoal/b', 'beta'), project(4, 'Pessoal/old', 'old', true),
    ] },
    { id: 2, key: 'Estudos', name: 'Estudos', origin: 'user', archived: false, projects: [project(5, 'Estudos/x', 'xis')] },
    { id: 3, key: 'Velho', name: 'Velho', origin: 'user', archived: true, projects: [project(6, 'Velho/z', 'zeta')] },
  ],
})
const agents = [{ id: 'claude', nome: 'Claude', ia: 'claude' }, { id: 'codex', nome: 'Codex', ia: 'codex' }]

const persistedBase = {
  'Pessoal/a::claude': { display_name: 'Pix pago', needs_attention: false },
  'Pessoal/b::claude': { display_name: 'Ação de rotina', needs_attention: false },
  Pessoal: { display_name: 'Raiz', needs_attention: false },
  'Pessoal/lab::claude': { display_name: 'Lab', needs_attention: false },
  'Estudos/x::claude': { display_name: 'Estudo', needs_attention: false },
  'NewCo/x::claude': { display_name: 'Fora', needs_attention: false },
  'Pessoal/old::claude': { display_name: 'Chat antigo', needs_attention: false },
  'Velho/z::claude': { display_name: 'Chat velho', needs_attention: false },
}

function build({
  persisted = persistedBase, active = {}, updatedAtByKey = {}, showArchived = false, ...filters
} = {}) {
  const all = listSessions({ registry, agents, active, persisted })
  const rows = filterSessions(all, { showArchived })
  return buildChatDirectory({ rows, updatedAtByKey, ...filters })
}

const workspaceNames = (directory) => directory.workspaces.map((workspace) => workspace.name)
const workspaceOf = (directory, key) => directory.workspaces.find((workspace) => workspace.key === key)
const groupTitles = (workspace) => workspace.groups.map((group) => group.title)

describe('buildChatDirectory — structure', () => {
  it('groups workspace > project, with the registered projects as project groups', () => {
    const directory = build()
    const pessoal = workspaceOf(directory, 'Pessoal')
    expect(pessoal).toMatchObject({ name: 'Pessoal', archived: false, outside: false })
    const alfa = pessoal.groups.find((group) => group.id === 'Pessoal/a')
    expect(alfa).toMatchObject({ kind: 'project', title: 'alfa' })
    expect(alfa.rows.map((row) => row.title)).toEqual(['Pix pago'])
  })

  it('puts the root of a workspace under "Sem projeto" (kind root)', () => {
    const root = workspaceOf(build(), 'Pessoal').groups.find((group) => group.kind === 'root')
    expect(root).toMatchObject({ id: 'root:Pessoal', title: 'Sem pasta', project: null })
    expect(root.rows.map((row) => row.title)).toEqual(['Raiz'])
  })

  it('shows a folder that is not registered as its own group', () => {
    const lab = workspaceOf(build(), 'Pessoal').groups.find((group) => group.id === 'Pessoal/lab')
    expect(lab).toMatchObject({ kind: 'unregistered', title: 'lab (não cadastrada)' })
  })

  it('collects what lives outside any workspace under "Sem workspace"', () => {
    const outside = workspaceOf(build(), NO_WORKSPACE_VALUE)
    expect(outside).toMatchObject({ name: 'Sem projeto', outside: true })
    expect(outside.groups[0]).toMatchObject({ kind: 'outside', id: 'NewCo/x' })
  })

  it('sends a key the registry does not know to "Sem workspace" too', () => {
    const directory = build({ persisted: { '.w9/.p9::claude': { display_name: 'Perdido', needs_attention: false } } })
    expect(workspaceNames(directory)).toEqual(['Sem projeto'])
  })

  it('lists no workspace that has no chat', () => {
    const directory = build({ persisted: { 'Estudos/x::claude': { display_name: 'Estudo', needs_attention: false } } })
    expect(workspaceNames(directory)).toEqual(['Estudos'])
  })

  it('totals the workspace and counts the ones that wait', () => {
    const persisted = { ...persistedBase, 'Pessoal/a::claude': { display_name: 'Pix pago', needs_attention: true } }
    const pessoal = workspaceOf(build({ persisted }), 'Pessoal')
    expect(pessoal.total).toBe(4)
    expect(pessoal.waitingCount).toBe(1)
  })
})

describe('buildChatDirectory — order', () => {
  it('puts "Sem workspace" last even when it holds a chat that needs you', () => {
    const persisted = { ...persistedBase, 'NewCo/x::claude': { display_name: 'Fora', needs_attention: true } }
    const names = workspaceNames(build({ persisted }))
    expect(names[names.length - 1]).toBe('Sem projeto')
    expect(names[0]).not.toBe('Sem projeto')
  })

  it('orders workspaces by the best state, then the newest chat, then the name', () => {
    const persisted = { ...persistedBase, 'Estudos/x::claude': { display_name: 'Estudo', needs_attention: true } }
    expect(workspaceNames(build({ persisted }))[0]).toBe('Estudos')

    const byTime = build({ updatedAtByKey: { 'Estudos/x::claude': 500, 'Pessoal/a::claude': 100 } })
    expect(workspaceNames(byTime)[0]).toBe('Estudos')
  })

  it('breaks a state and activity tie between workspaces by name, whatever the input order', () => {
    const entries = [
      ['Pessoal/a::claude', { display_name: 'Pix pago', needs_attention: false }],
      ['Estudos/x::claude', { display_name: 'Estudo', needs_attention: false }],
    ]
    expect(workspaceNames(build({ persisted: Object.fromEntries(entries) }))).toEqual(['Estudos', 'Pessoal'])
    expect(workspaceNames(build({ persisted: Object.fromEntries([...entries].reverse()) }))).toEqual(['Estudos', 'Pessoal'])
  })

  it('puts "Sem projeto" after the project groups of the workspace', () => {
    const persisted = { ...persistedBase, Pessoal: { display_name: 'Raiz', needs_attention: true } }
    const titles = groupTitles(workspaceOf(build({ persisted }), 'Pessoal'))
    expect(titles[titles.length - 1]).toBe('Sem pasta')
  })

  it('orders the rows of a group in a fixed order: newest created first, a row without creation time last', () => {
    const persisted = {
      'Pessoal/a::claude': { display_name: 'Velho', needs_attention: false },
      'Pessoal/a::codex': { display_name: 'Sem horario', needs_attention: false },
      'Pessoal/a::claude::2': { display_name: 'Novo', needs_attention: false },
      'Pessoal/a::claude::3': { display_name: 'Espera', needs_attention: true },
    }
    const createdAtByKey = { 'Pessoal/a::claude': 10, 'Pessoal/a::claude::2': 99, 'Pessoal/a::claude::3': 50 }
    const titles = (options) => workspaceOf(build({ persisted, createdAtByKey, ...options }), 'Pessoal').groups[0]
      .rows.map((row) => row.title)
    expect(titles()).toEqual(['Novo', 'Espera', 'Velho', 'Sem horario'])
    // Activity and state never move a row: the oldest chat gets a message and another one starts running.
    const busy = titles({
      updatedAtByKey: { 'Pessoal/a::claude': 9999 },
      active: { 'Pessoal/a::claude::2': { status: 'running' } },
    })
    expect(busy).toEqual(['Novo', 'Espera', 'Velho', 'Sem horario'])
  })

  it('orders the folders and the projects by name, whatever their activity', () => {
    const quiet = build()
    const busy = build({ updatedAtByKey: Object.fromEntries(Object.keys(persistedBase).map((key, index) => [key, 1000 - index])) })
    const order = (directory) => directory.workspaces.map((workspace) => [workspace.name, workspace.groups.map((group) => group.id)])
    expect(order(busy)).toEqual(order(quiet))
  })
})

describe('buildChatDirectory — filters', () => {
  const running = { 'Pessoal/a::claude': { status: 'running' } }

  it('filters by state', () => {
    const directory = build({ active: running, state: 'running' })
    expect(directory.total).toBe(1)
    expect(workspaceNames(directory)).toEqual(['Pessoal'])
  })

  it('keeps "stopped" for live sessions that are not running, and lists "free" only under all', () => {
    const active = { 'Pessoal/a::claude': { status: 'idle' } }
    expect(build({ active, state: 'stopped' }).total).toBe(1)
    expect(build({ active, state: 'all' }).total).toBe(6) // the archived ones are hidden
  })

  it('filters by recency: only activity inside the last 12 or 24 hours, limits included', () => {
    const now = 1_000_000
    const updatedAtByKey = {
      'Pessoal/a::claude': now - 12 * 3600,
      'Pessoal/b::claude': now - 12 * 3600 - 1,
      'Estudos/x::claude': now - 24 * 3600,
      'Pessoal/lab::claude': now - 24 * 3600 - 1,
    }
    expect(build({ updatedAtByKey, now, recent: '12h' }).total).toBe(1)
    expect(build({ updatedAtByKey, now, recent: '24h' }).total).toBe(3)
    expect(build({ updatedAtByKey, now, recent: 'all' }).total).toBe(6)
  })

  it('leaves a row with no time out of any recency filter', () => {
    const persisted = {
      'Pessoal/a::claude': { display_name: 'Com horario', needs_attention: false },
      'Pessoal/a::codex': { display_name: 'Sem horario', needs_attention: false },
    }
    const updatedAtByKey = { 'Pessoal/a::claude': 100 }
    for (const recent of ['12h', '24h']) {
      const directory = build({ persisted, updatedAtByKey, now: 100, recent })
      const rows = directory.workspaces.flatMap((workspace) => workspace.groups).flatMap((group) => group.rows)
      expect(rows.map((row) => row.title)).toEqual(['Com horario'])
    }
  })

  it('searches ignoring case and accents, over title, agent, group and workspace', () => {
    expect(build({ query: 'acao' }).total).toBe(1)
    expect(build({ query: 'PIX' }).total).toBe(1)
    expect(build({ query: 'estudos' }).total).toBe(1) // workspace name
    expect(build({ query: 'xis' }).total).toBe(1) // project name
    expect(build({ query: 'claude' }).total).toBe(5) // agent name; the root session has no known agent
    expect(build({ query: 'nada disso' }).total).toBe(0)
  })

  it('counts the chips over the search and recency filters but not over the state filter', () => {
    const active = { 'Pessoal/a::claude': { status: 'running' } }
    const persisted = { ...persistedBase, 'Pessoal/b::claude': { display_name: 'Ação de rotina', needs_attention: true } }
    const all = build({ persisted, active })
    const narrowed = build({ persisted, active, state: 'running' })
    expect(narrowed.counts).toEqual(all.counts)
    expect(all.counts).toMatchObject({ needs_you: 1, running: 1, stopped: 0 })
    expect(all.counts.all).toBe(all.total)

    const searched = build({ persisted, active, query: 'pix' })
    expect(searched.counts).toMatchObject({ all: 1, running: 1, needs_you: 0 })
  })

  it('reports the number of chats before any filter', () => {
    expect(build({ query: 'nada disso' }).overall).toBe(6)
  })

  it('reports the number of chats that wait for you before any filter', () => {
    const persisted = { ...persistedBase, 'Pessoal/a::claude': { display_name: 'Pix pago', needs_attention: true } }
    expect(build({ persisted }).overallWaiting).toBe(1)
    expect(build({ persisted, query: 'nada disso' }).overallWaiting).toBe(1)
    expect(build({ persisted, state: 'running', recent: '12h', now: 100 }).overallWaiting).toBe(1)
  })
})

describe('buildChatDirectory — archived', () => {
  it('hides an archived workspace and project unless asked, except a chat that needs you', () => {
    expect(workspaceNames(build())).not.toContain('Velho')
    const persisted = { ...persistedBase, 'Velho/z::claude': { display_name: 'Chat velho', needs_attention: true } }
    expect(workspaceNames(build({ persisted }))).toContain('Velho')
    const pessoal = workspaceOf(build({ persisted: { ...persistedBase, 'Pessoal/old::claude': { display_name: 'Chat antigo', needs_attention: true } } }), 'Pessoal')
    expect(pessoal.groups.some((group) => group.id === 'Pessoal/old')).toBe(true)
  })

  it('shows archived ones with showArchived and flags the workspace', () => {
    const directory = build({ showArchived: true })
    expect(workspaceOf(directory, 'Velho')).toMatchObject({ archived: true })
  })
})

describe('buildChatDirectory — folder filter', () => {
  it('keeps only the chosen folder and reflects it in the counts', () => {
    const directory = build({ folder: 'Pessoal/a' })
    expect(directory.total).toBe(1)
    expect(directory.counts.all).toBe(1)
    expect(workspaceOf(directory, 'Pessoal').groups.map((group) => group.id)).toEqual(['Pessoal/a'])
    expect(directory.overall).toBe(6)
  })

  it('shows nothing for a folder that no row has, and everything for an empty folder id', () => {
    expect(build({ folder: 'nowhere' }).total).toBe(0)
    expect(build({ folder: '' }).total).toBe(6)
  })

  it('combines with the search, which then looks only inside the folder', () => {
    expect(build({ folder: 'Pessoal/a', query: 'acao' }).total).toBe(0)
    expect(build({ folder: 'Pessoal/b', query: 'acao' }).total).toBe(1)
  })

  it('lists the pinned row whatever the folder says', () => {
    const directory = build({ folder: 'Pessoal/a', pinnedKey: 'Estudos/x::claude' })
    expect(directory.total).toBe(2)
  })
})

describe('folderSections', () => {
  it('flattens workspace > folder into folders, in the order of the directory', () => {
    const sections = folderSections(build(), { withProjectLabel: true })
    expect(sections.map((section) => section.id)).toEqual(
      build().workspaces.flatMap((workspace) => workspace.groups.map((group) => group.id)),
    )
    const alfa = sections.find((section) => section.id === 'Pessoal/a')
    expect(alfa).toMatchObject({
      title: 'alfa', projectLabel: 'Pessoal', kind: 'project', workspaceKey: 'Pessoal', workspaceArchived: false, waitingCount: 0,
    })
    expect(alfa.rows.map((row) => row.title)).toEqual(['Pix pago'])
  })

  it('leaves the project label out unless asked and counts who waits in the folder', () => {
    const persisted = { ...persistedBase, 'Pessoal/a::claude': { display_name: 'Pix pago', needs_attention: true } }
    const sections = folderSections(build({ persisted }))
    const alfa = sections.find((section) => section.id === 'Pessoal/a')
    expect(alfa.projectLabel).toBeNull()
    expect(alfa.waitingCount).toBe(1)
  })
})

describe('folderOptions', () => {
  const rowsOf = ({ showArchived = false, persisted = persistedBase } = {}) =>
    filterSessions(listSessions({ registry, agents, active: {}, persisted }), { showArchived })

  it('has one option per folder with a chat, with its project and how many chats', () => {
    const options = folderOptions(rowsOf())
    const alfa = options.find((option) => option.id === 'Pessoal/a')
    expect(alfa).toEqual({ id: 'Pessoal/a', title: 'alfa', projectLabel: 'Pessoal', total: 1 })
    expect(options.every((option) => option.total > 0)).toBe(true)
  })

  it('respects "Mostrar arquivados"', () => {
    expect(folderOptions(rowsOf()).some((option) => option.id === 'Pessoal/old')).toBe(false)
    expect(folderOptions(rowsOf({ showArchived: true })).some((option) => option.id === 'Pessoal/old')).toBe(true)
  })

  it('does not depend on a search, a state chip or a folder (it takes rows, not filters)', () => {
    expect(folderOptions(rowsOf()).length).toBe(folderSections(build()).length)
  })
})
