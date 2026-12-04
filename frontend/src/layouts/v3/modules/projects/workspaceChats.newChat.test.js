import { describe, it, expect } from 'vitest'
import { listSessions, filterSessions } from './agentBoard.js'
import { buildRegistryIndex } from './registryIndex.js'
import { buildChatDirectory } from './chatDirectory.js'
import { buildWorkspaceChats, isRootProject, newChatProjects, newChatWorkspaces } from './workspaceChats.js'

const folder = [{ id: 1, path: 'D:/x', is_primary: true, position: 0, exists: true }]
const project = (id, key, name, archived = false) => ({ id, key, name, origin: 'seed', archived, primary_locked: false, folders: folder })
const registry = buildRegistryIndex({
  seeded: null,
  workspaces: [
    { id: 1, key: 'RD', name: 'RD', origin: 'seed', archived: false, projects: [
      project(1, 'RD', 'RD'), project(2, 'RD/zeta', 'zeta'), project(3, 'RD/alfa', 'alfa'), project(4, 'RD/busy', 'busy'), project(5, 'RD/old', 'old', true),
    ] },
    { id: 2, key: 'Old', name: 'Old', origin: 'seed', archived: true, projects: [project(6, 'Old/a', 'a')] },
  ],
})
const agents = [{ id: 'claude', nome: 'Claude', ia: 'claude' }]
const persisted = {
  'RD::claude': { display_name: 'root chat', needs_attention: false },
  'RD/busy::claude': { display_name: 'busy chat', needs_attention: false },
}
const model = (workspaceKey = 'RD') => {
  const rows = filterSessions(listSessions({ registry, agents, active: {}, persisted }), { workspaceKey, onlyWaiting: false, showArchived: false })
  return buildWorkspaceChats({ rows, registry, workspaceKey, updatedAtByKey: {}, showArchived: false })
}

describe('root of a workspace registered as a project of the same key', () => {
  it('is recognised by its key', () => {
    expect(isRootProject(registry.projectByKey.get('RD'))).toBe(true)
    expect(isRootProject(registry.projectByKey.get('RD/busy'))).toBe(false)
  })

  it('has its chats in "Sem projeto" and is not an idle project', () => {
    const { groups, idleProjects } = model()
    expect(groups.map((group) => [group.kind, group.title])).toEqual([['project', 'busy'], ['root', 'Sem projeto']].sort())
    expect(idleProjects.map((p) => p.name).sort()).toEqual(['alfa', 'zeta'])
  })
})

describe('newChatProjects', () => {
  it('lists the projects with a chat first, then the others by name, without the root nor the archived', () => {
    const { groups } = model()
    expect(newChatProjects(registry.workspaceByKey.get('RD'), groups)).toEqual([
      { ref: 'RD/busy', name: 'busy' },
      { ref: 'RD/alfa', name: 'alfa' },
      { ref: 'RD/zeta', name: 'zeta' },
    ])
  })

  it('lists nothing for an archived workspace or a missing one', () => {
    expect(newChatProjects(registry.workspaceByKey.get('Old'), [])).toEqual([])
    expect(newChatProjects(null, [])).toEqual([])
  })
})

describe('newChatWorkspaces', () => {
  const reg = buildRegistryIndex({
    seeded: null,
    workspaces: [
      { id: 1, key: 'Zed', name: 'Zed', origin: 'seed', archived: false, projects: [project(1, 'Zed/z1', 'z1')] },
      { id: 2, key: 'Busy', name: 'Busy', origin: 'seed', archived: false, projects: [project(2, 'Busy', 'Busy'), project(3, 'Busy/b1', 'b1'), project(4, 'Busy/b2', 'b2')] },
      { id: 3, key: 'Alpha', name: 'Alpha', origin: 'seed', archived: false, projects: [project(5, 'Alpha/a1', 'a1'), project(6, 'Alpha/a2', 'a2', true)] },
      { id: 4, key: 'RootOnly', name: 'RootOnly', origin: 'seed', archived: false, projects: [project(7, 'RootOnly', 'RootOnly')] },
      { id: 5, key: 'Old', name: 'Old', origin: 'seed', archived: true, projects: [project(8, 'Old/o1', 'o1')] },
    ],
  })
  const directoryOf = (persistedSessions) => buildChatDirectory({
    rows: filterSessions(listSessions({ registry: reg, agents, active: {}, persisted: persistedSessions }), { showArchived: false }),
    updatedAtByKey: {},
  })

  it('lists workspaces with a chat first (directory order), then the rest by name, each with its usable projects', () => {
    const directory = directoryOf({ 'Busy/b2::claude': { display_name: 'x', needs_attention: false } })
    expect(newChatWorkspaces(reg, directory)).toEqual([
      { key: 'Busy', name: 'Busy', projects: [{ ref: 'Busy/b2', name: 'b2' }, { ref: 'Busy/b1', name: 'b1' }] },
      { key: 'Alpha', name: 'Alpha', projects: [{ ref: 'Alpha/a1', name: 'a1' }] },
      { key: 'Zed', name: 'Zed', projects: [{ ref: 'Zed/z1', name: 'z1' }] },
    ])
  })

  it('leaves out archived workspaces, "Sem workspace" and workspaces that only have the root', () => {
    const directory = directoryOf({
      'Old/o1::claude': { display_name: 'a', needs_attention: true },
      'Elsewhere/p::claude': { display_name: 'b', needs_attention: false },
      'RootOnly::claude': { display_name: 'c', needs_attention: false },
    })
    expect(newChatWorkspaces(reg, directory).map((workspace) => workspace.key)).toEqual(['Alpha', 'Busy', 'Zed'])
  })

  it('returns nothing without a registry', () => {
    expect(newChatWorkspaces(null, { workspaces: [] })).toEqual([])
  })
})
