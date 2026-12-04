import { describe, it, expect } from 'vitest'
import { buildRegistryIndex } from '../projects/registryIndex.js'
import { chatColumnScope, groupChatsByProject, singleProjectColumn } from './groupChatsByProject.js'

const folder = [{ id: 1, path: 'D:\\x', is_primary: true, position: 0, exists: true }]
const project = (id, key, name, archived = false) => ({
  id, key, name, origin: 'seed', archived, primary_locked: false, folders: folder,
})
const registryIndex = buildRegistryIndex({
  seeded: null,
  workspaces: [
    { id: 1, key: 'Pessoal', name: 'Pessoal', origin: 'seed', archived: false, projects: [
      project(1, 'Pessoal/a', 'alfa'), project(2, 'Pessoal/b', 'beta'), project(3, 'Pessoal/old', 'velho', true),
    ] },
    { id: 2, key: 'Estudos', name: 'Estudos', origin: 'user', archived: false, projects: [project(5, 'Estudos/x', 'xis')] },
  ],
})
const agents = [{ id: 'claude', nome: 'Claude', ia: 'claude' }]

const chat = (projectRef, suffix, extra = {}) => ({
  session_key: `${projectRef}::claude::${suffix}`,
  project_ref: projectRef,
  agent_id: 'claude',
  display_name: `Chat ${suffix}`,
  live_status: null,
  needs_attention: false,
  pending_permissions: 0,
  updated_at: 100,
  ...extra,
})

const CHATS = [
  chat('Pessoal/a', 'a1', { updated_at: 300 }),
  chat('Pessoal/a', 'a2', { updated_at: 200 }),
  chat('Pessoal/b', 'b1', { updated_at: 100 }),
  chat('Pessoal', 'r1'),
  chat('Estudos/x', 'x1'),
  chat('Pessoal/old', 'o1'),
  chat('NewCo/z', 'z1'),
]

const run = (overrides = {}) => groupChatsByProject({
  chats: CHATS,
  liveByKey: {},
  registryIndex,
  agents,
  scope: { kind: 'workspace', workspaceKey: 'Pessoal' },
  filters: { q: '', state: 'all', live: 'all' },
  showArchived: false,
  activeKey: null,
  ...overrides,
})
const titles = (column) => column.groups.map((group) => group.title)
const names = (group) => group.chats.map((entry) => entry.display_name)

describe('groupChatsByProject: the workspace scope', () => {
  it('groups the chats of ONE workspace by project and leaves the other workspaces out', () => {
    const column = run()
    expect(column.groups.map((group) => group.id)).toEqual(['Pessoal/a', 'Pessoal/b', 'root:Pessoal'])
    expect(names(column.groups[0])).toEqual(['Chat a1', 'Chat a2'])
    expect(column.groups.flatMap((group) => group.chats).some((entry) => entry.project_ref === 'Estudos/x')).toBe(false)
  })

  it('puts the root of the workspace under "Sem projeto", after the projects', () => {
    const column = run()
    expect(titles(column)).toEqual(['alfa', 'beta', 'Sem projeto'])
    expect(column.groups[2]).toMatchObject({ kind: 'root', workspaceLabel: null })
  })

  it('returns the raw chat rows of the API, untouched', () => {
    expect(run().groups[0].chats[0]).toBe(CHATS[0])
  })

  it('hides an archived project until "mostrar arquivados", but never the open chat', () => {
    expect(run().groups.map((group) => group.id)).not.toContain('Pessoal/old')
    expect(run({ showArchived: true }).groups.map((group) => group.id)).toContain('Pessoal/old')
    const open = run({ activeKey: 'Pessoal/old::claude::o1' })
    expect(open.groups.map((group) => group.id)).toContain('Pessoal/old')
  })

  it('counts the chats of the scope for the chips, before the state filter', () => {
    const chats = [chat('Pessoal/a', 'a1', { needs_attention: true }), chat('Pessoal/a', 'a2'), chat('Pessoal/b', 'b1', { live_status: 'running' })]
    const column = run({ chats, filters: { q: '', state: 'needs_you', live: 'all' } })
    expect(column.counts).toEqual({ all: 3, needs_you: 1, running: 1, stopped: 0 })
    expect(column.groups.flatMap((group) => names(group))).toEqual(['Chat a1'])
  })

  it('filters by the search text (accent-blind) and by Ativas / Salvas', () => {
    const chats = [chat('Pessoal/a', 'a1', { display_name: 'Ação de rotina' }), chat('Pessoal/a', 'a2', { live_status: 'idle' })]
    expect(run({ chats, filters: { q: 'acao', state: 'all', live: 'all' } }).total).toBe(1)
    expect(run({ chats, filters: { q: '', state: 'all', live: 'active' } }).total).toBe(1)
    expect(run({ chats, filters: { q: '', state: 'all', live: 'saved' } }).total).toBe(1)
  })

  it('keeps the open chat under a search, a state chip and Ativas / Salvas that exclude it, filtering the others', () => {
    const chats = [chat('Pessoal/a', 'a1', { display_name: 'Deploy' }), chat('Pessoal/a', 'a2', { display_name: 'Rotina', live_status: 'running' }), chat('Pessoal/b', 'b1', { display_name: 'Rotina b' })]
    const activeKey = 'Pessoal/a::claude::a1'
    const flat = (column) => column.groups.flatMap((group) => names(group)).sort()

    expect(flat(run({ chats, activeKey, filters: { q: 'rotina', state: 'all', live: 'all' } }))).toEqual(['Deploy', 'Rotina', 'Rotina b'])
    expect(flat(run({ chats, activeKey, filters: { q: '', state: 'running', live: 'all' } }))).toEqual(['Deploy', 'Rotina'])
    expect(flat(run({ chats, activeKey, filters: { q: '', state: 'all', live: 'active' } }))).toEqual(['Deploy', 'Rotina'])
    expect(flat(run({ chats, activeKey: 'Pessoal/a::claude::a2', filters: { q: '', state: 'all', live: 'saved' } }))).toEqual(['Deploy', 'Rotina', 'Rotina b'])
    expect(flat(run({ chats, activeKey: null, filters: { q: '', state: 'all', live: 'saved' } }))).toEqual(['Deploy', 'Rotina b'])
    expect(flat(run({ chats, activeKey: null, filters: { q: 'zzzz', state: 'all', live: 'all' } }))).toEqual([])
  })

  it('does not count the open chat that the filters would have excluded in the chips', () => {
    const chats = [chat('Pessoal/a', 'a1', { display_name: 'Deploy' }), chat('Pessoal/a', 'a2', { display_name: 'Rotina' })]
    const column = run({ chats, activeKey: 'Pessoal/a::claude::a1', filters: { q: 'rotina', state: 'all', live: 'all' } })
    expect(column.counts.all).toBe(1)
    expect(column.others).toBe(1)
    expect(run({ chats, activeKey: 'Pessoal/a::claude::a1', filters: { q: 'zzzz', state: 'all', live: 'all' } }).others).toBe(0)
  })

  it('tells "no chat" from "no chat for these filters"', () => {
    const none = run({ chats: [] })
    expect(none).toMatchObject({ total: 0, overall: 0 })
    const filtered = run({ filters: { q: 'zzzz', state: 'all', live: 'all' } })
    expect(filtered.total).toBe(0)
    expect(filtered.overall).toBe(3 + 1 + 0)
  })
})

describe('groupChatsByProject: the "all chats" scope', () => {
  it('lists every workspace, each group carrying the name of its workspace', () => {
    const column = run({ scope: { kind: 'all' } })
    expect(column.groups.map((group) => `${group.workspaceLabel}/${group.title}`)).toEqual([
      'Pessoal/alfa', 'Pessoal/beta', 'Pessoal/Sem projeto', 'Estudos/xis', 'Sem workspace/Sem workspace › NewCo/z',
    ])
  })

  it('keeps a group id unique across workspaces', () => {
    const ids = run({ scope: { kind: 'all' } }).groups.map((group) => group.id)
    expect(new Set(ids).size).toBe(ids.length)
  })
})

describe('groupChatsByProject: the project scope', () => {
  it('shows only the chats of one project', () => {
    const column = run({ scope: { kind: 'project', projectRef: 'Pessoal/a' } })
    expect(column.groups.map((group) => group.id)).toEqual(['Pessoal/a'])
    expect(column.total).toBe(2)
  })
})

describe('singleProjectColumn (registry not read yet)', () => {
  it('is one group with the chats of the project, named after it, with the id the registry will give it', () => {
    const column = singleProjectColumn({ chats: CHATS, projectRef: 'Pessoal/a', projectName: 'alfa' })
    expect(column.groups).toHaveLength(1)
    expect(column.groups[0]).toMatchObject({ id: 'Pessoal/a', title: 'alfa', kind: 'project', workspaceLabel: null })
    expect(names(column.groups[0])).toEqual(['Chat a1', 'Chat a2'])
    const later = run({ scope: { kind: 'workspace', workspaceKey: 'Pessoal' } }).groups.find((group) => group.id === 'Pessoal/a')
    expect(later.id).toBe(column.groups[0].id)
  })
})

describe('chatColumnScope: where the list comes from', () => {
  const ready = { status: 'ready', workspace: { key: 'Pessoal', name: 'Pessoal' } }
  const open = 'Pessoal/a'

  it('a chat opened from a workspace, or by a direct link, lists the workspace of the chat', () => {
    expect(chatColumnScope({ fromAllChats: false, place: ready, projectRef: open }))
      .toEqual({ kind: 'workspace', workspaceKey: 'Pessoal' })
  })

  it('a chat opened from "Todos os chats" lists everything', () => {
    expect(chatColumnScope({ fromAllChats: true, place: ready, projectRef: open })).toEqual({ kind: 'all' })
  })

  it('"all" wins even when the chat has no workspace', () => {
    expect(chatColumnScope({ fromAllChats: true, place: { status: 'ready', workspace: null }, projectRef: open })).toEqual({ kind: 'all' })
  })

  it('no workspace known: only the chats of the same project', () => {
    expect(chatColumnScope({ fromAllChats: false, place: { status: 'ready', workspace: null }, projectRef: open }))
      .toEqual({ kind: 'project', projectRef: open })
  })

  it('registry loading or failed: only the project, whatever the origin', () => {
    for (const status of ['loading', 'failed']) {
      expect(chatColumnScope({ fromAllChats: true, place: { status, workspace: null }, projectRef: open }))
        .toEqual({ kind: 'project', projectRef: open })
    }
  })
})
