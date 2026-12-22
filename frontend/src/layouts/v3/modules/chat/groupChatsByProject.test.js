import { describe, it, expect, vi } from 'vitest'
import * as directory from '../projects/chatDirectory.js'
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
  filters: { q: '', state: 'all', recent: 'all' },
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
    expect(titles(column)).toEqual(['alfa', 'beta', 'Sem pasta'])
    expect(column.groups[2]).toMatchObject({ kind: 'root', project: null })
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
    const column = run({ chats, filters: { q: '', state: 'needs_you', recent: 'all' } })
    expect(column.counts).toEqual({ all: 3, needs_you: 1, running: 1, stopped: 0 })
    expect(column.groups.flatMap((group) => names(group))).toEqual(['Chat a1'])
  })

  it('filters by the search text (accent-blind) and by recency', () => {
    const now = 1_000_000
    const chats = [
      chat('Pessoal/a', 'a1', { display_name: 'Ação de rotina', updated_at: now - 3600 }),
      chat('Pessoal/a', 'a2', { updated_at: now - 18 * 3600 }),
      chat('Pessoal/a', 'a3', { updated_at: now - 30 * 3600 }),
    ]
    expect(run({ chats, filters: { q: 'acao', state: 'all', recent: 'all' } }).total).toBe(1)
    expect(run({ chats, filters: { q: '', state: 'all', recent: '12h', now } }).total).toBe(1)
    expect(run({ chats, filters: { q: '', state: 'all', recent: '24h', now } }).total).toBe(2)
  })

  it('keeps the open chat under a search, a state chip and a recency filter that exclude it, filtering the others', () => {
    const now = 1_000_000
    const old = now - 30 * 3600
    const chats = [
      chat('Pessoal/a', 'a1', { display_name: 'Deploy', updated_at: old }),
      chat('Pessoal/a', 'a2', { display_name: 'Rotina', live_status: 'running', updated_at: now }),
      chat('Pessoal/b', 'b1', { display_name: 'Rotina b', updated_at: old }),
    ]
    const activeKey = 'Pessoal/a::claude::a1'
    const flat = (column) => column.groups.flatMap((group) => names(group)).sort()

    expect(flat(run({ chats, activeKey, filters: { q: 'rotina', state: 'all', recent: 'all' } }))).toEqual(['Deploy', 'Rotina', 'Rotina b'])
    expect(flat(run({ chats, activeKey, filters: { q: '', state: 'running', recent: 'all' } }))).toEqual(['Deploy', 'Rotina'])
    expect(flat(run({ chats, activeKey, filters: { q: '', state: 'all', recent: '12h', now } }))).toEqual(['Deploy', 'Rotina'])
    expect(flat(run({ chats, activeKey: 'Pessoal/b::claude::b1', filters: { q: '', state: 'all', recent: '24h', now } }))).toEqual(['Rotina', 'Rotina b'])
    expect(flat(run({ chats, activeKey: null, filters: { q: '', state: 'all', recent: '24h', now } }))).toEqual(['Rotina'])
    expect(flat(run({ chats, activeKey: null, filters: { q: 'zzzz', state: 'all', recent: 'all' } }))).toEqual([])
  })

  it('does not count the open chat that the filters would have excluded in the chips', () => {
    const chats = [chat('Pessoal/a', 'a1', { display_name: 'Deploy' }), chat('Pessoal/a', 'a2', { display_name: 'Rotina' })]
    const column = run({ chats, activeKey: 'Pessoal/a::claude::a1', filters: { q: 'rotina', state: 'all', recent: 'all' } })
    expect(column.counts.all).toBe(1)
    expect(column.others).toBe(1)
    expect(run({ chats, activeKey: 'Pessoal/a::claude::a1', filters: { q: 'zzzz', state: 'all', recent: 'all' } }).others).toBe(0)
  })

  it('tells "no chat" from "no chat for these filters"', () => {
    const none = run({ chats: [] })
    expect(none).toMatchObject({ total: 0, overall: 0 })
    const filtered = run({ filters: { q: 'zzzz', state: 'all', recent: 'all' } })
    expect(filtered.total).toBe(0)
    expect(filtered.overall).toBe(3 + 1 + 0)
  })
})

describe('groupChatsByProject: waiting count and project of each group', () => {
  it('carries the registry project of a folder and the number of chats that need you', () => {
    const chats = [
      chat('Pessoal/a', 'a1', { needs_attention: true }),
      chat('Pessoal/a', 'a2', { pending_permissions: 1, needs_attention: true }),
      chat('Pessoal/b', 'b1'),
      chat('Pessoal', 'r1'),
    ]
    const column = run({ chats })
    const byId = Object.fromEntries(column.groups.map((group) => [group.id, group]))
    expect(byId['Pessoal/a'].waitingCount).toBe(2)
    expect(byId['Pessoal/a'].project).toMatchObject({ key: 'Pessoal/a', name: 'alfa' })
    expect(byId['Pessoal/b'].waitingCount).toBe(0)
    expect(byId['root:Pessoal']).toMatchObject({ project: null, waitingCount: 0 })
  })

  it('has no workspace label: the panel lists one project only', () => {
    expect(run().groups.every((group) => !('workspaceLabel' in group))).toBe(true)
  })
})

describe('groupChatsByProject: the project scope', () => {
  it('shows only the chats of one project', () => {
    const column = run({ scope: { kind: 'project', projectRef: 'Pessoal/a' } })
    expect(column.groups.map((group) => group.id)).toEqual(['Pessoal/a'])
    expect(column.total).toBe(2)
  })
})

describe('groupChatsByProject: the "all" scope', () => {
  it('lists the chats of every project, each folder carrying the name of its project', () => {
    const column = run({ scope: { kind: 'all' } })
    const labels = Object.fromEntries(column.groups.map((group) => [group.id, group.projectLabel]))
    expect(labels).toEqual({
      'Pessoal/a': 'Pessoal', 'Pessoal/b': 'Pessoal', 'root:Pessoal': 'Pessoal', 'Estudos/x': 'Estudos', 'NewCo/z': null,
    })
    expect(column.total).toBe(6) // the archived folder stays hidden
  })

  it('carries no project label outside the "all" scope', () => {
    expect(run().groups.every((group) => group.projectLabel === null)).toBe(true)
  })
})

describe('singleProjectColumn (registry not read yet)', () => {
  it('is one group with the chats of the project, named after it, with the id the registry will give it', () => {
    const column = singleProjectColumn({ chats: CHATS, projectRef: 'Pessoal/a', projectName: 'alfa' })
    expect(column.groups).toHaveLength(1)
    expect(column.groups[0]).toMatchObject({ id: 'Pessoal/a', title: 'alfa', kind: 'project', project: null, waitingCount: 0 })
    expect(names(column.groups[0])).toEqual(['Chat a1', 'Chat a2'])
    const later = run({ scope: { kind: 'workspace', workspaceKey: 'Pessoal' } }).groups.find((group) => group.id === 'Pessoal/a')
    expect(later.id).toBe(column.groups[0].id)
  })
})

describe('chatColumnScope: where the list comes from', () => {
  const ready = { status: 'ready', workspace: { key: 'Pessoal', name: 'Pessoal' } }
  const open = 'Pessoal/a'

  it('lists the workspace of the chat, wherever the chat was opened from', () => {
    expect(chatColumnScope({ place: ready, projectRef: open })).toEqual({ kind: 'workspace', workspaceKey: 'Pessoal' })
  })

  it('ignores an origin: there is no "all" scope any more', () => {
    expect(chatColumnScope({ fromAllChats: true, place: ready, projectRef: open })).toEqual({ kind: 'workspace', workspaceKey: 'Pessoal' })
    expect(chatColumnScope({ fromAllChats: true, place: { status: 'ready', workspace: null }, projectRef: open }))
      .toEqual({ kind: 'project', projectRef: open })
  })

  it('no workspace known: only the chats of the same project', () => {
    expect(chatColumnScope({ place: { status: 'ready', workspace: null }, projectRef: open }))
      .toEqual({ kind: 'project', projectRef: open })
  })

  it('registry loading or failed: only the project', () => {
    for (const status of ['loading', 'failed']) {
      expect(chatColumnScope({ place: { status, workspace: null }, projectRef: open }))
        .toEqual({ kind: 'project', projectRef: open })
    }
  })
})

describe('groupChatsByProject: a fixed order', () => {
  const chats = [
    chat('Pessoal/a', 'old', { created_at: 10, updated_at: 900 }),
    chat('Pessoal/a', 'new', { created_at: 50, updated_at: 100 }),
    chat('Pessoal/a', 'mid', { created_at: 30, updated_at: 100, needs_attention: true }),
  ]
  it('lists the chats of a folder by creation time, newest first, as the API gives it', () => {
    expect(names(run({ chats }).groups[0])).toEqual(['Chat new', 'Chat mid', 'Chat old'])
  })

  it('does not move a chat when it gets a message or starts running', () => {
    const busy = chats.map((entry) => (entry.display_name === 'Chat old' ? { ...entry, updated_at: 99999 } : entry))
    const liveByKey = { 'Pessoal/a::claude::new': { status: 'running' } }
    expect(names(run({ chats: busy, liveByKey }).groups[0])).toEqual(['Chat new', 'Chat mid', 'Chat old'])
  })
})

describe('hiddenKeys: automation chats in the column (card 413)', () => {
  const A1 = 'Pessoal/a::claude::a1'
  const A2 = 'Pessoal/a::claude::a2'
  const B1 = 'Pessoal/b::claude::b1'
  const keysOf = (column) => column.groups.flatMap((group) => group.chats).map((entry) => entry.session_key)

  it('leaves them out of the groups and of the counts', () => {
    const column = run({ hiddenKeys: new Set([A2, B1]) })
    expect(keysOf(column)).toEqual([A1, 'Pessoal::claude::r1'])
    expect(column.others).toBe(2)
    expect(column.counts.all).toBe(2)
  })

  it('keeps the open chat listed even when it is one of them', () => {
    const column = run({ hiddenKeys: new Set([A2, B1]), activeKey: A2 })
    expect(keysOf(column)).toEqual([A1, A2, 'Pessoal::claude::r1'])
  })

  it('draws the open chat that the list of the API no longer has', () => {
    const extraChat = chat('Pessoal/a', 'h9')
    const column = run({ hiddenKeys: new Set([extraChat.session_key]), extraChat, activeKey: extraChat.session_key })
    expect(column.groups[0].chats).toContain(extraChat)
  })

  it('does the same in the single project column', () => {
    const extraChat = chat('Pessoal/a', 'h9')
    const column = singleProjectColumn({
      chats: CHATS, projectRef: 'Pessoal/a', projectName: 'alfa', hiddenKeys: new Set([A1, extraChat.session_key]),
      activeKey: extraChat.session_key, extraChat,
    })
    expect(keysOf(column)).toEqual([A2, extraChat.session_key])
    expect(column.total).toBe(2)
  })
})

describe('numbering of the unnamed chats with a hidden one in between (card 413)', () => {
  const unnamed = (suffix, created_at) => chat('Pessoal/a', suffix, { display_name: null, created_at })
  const first = unnamed('m1', 1)
  const hiddenChat = unnamed('au', 2)
  const third = unnamed('m3', 3)
  // The column shows names through its own labelling: the same one `listSessions` gives the rows.
  const labelsOf = (overrides) => {
    const spy = vi.spyOn(directory, 'buildChatDirectory')
    run({ chats: [first, third], hiddenChats: [hiddenChat], hiddenKeys: new Set([hiddenChat.session_key]), ...overrides })
    const labels = spy.mock.calls.at(-1)[0].rows.map((row) => row.label)
    spy.mockRestore()
    return labels.sort()
  }

  it('keeps the gap while the hidden chat is closed', () => {
    expect(labelsOf()).toEqual(['Claude', 'Claude 3'])
  })

  it('keeps every number while the hidden chat is the open one', () => {
    expect(labelsOf({ activeKey: hiddenChat.session_key, extraChat: hiddenChat })).toEqual(['Claude', 'Claude 2', 'Claude 3'])
  })
})
