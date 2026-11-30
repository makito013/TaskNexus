import { describe, it, expect } from 'vitest'
import { listSessions, filterSessions } from './agentBoard.js'
import { buildRegistryIndex } from './registryIndex.js'
import { buildWorkspaceChats, isRootProject, newChatProjects } from './workspaceChats.js'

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
