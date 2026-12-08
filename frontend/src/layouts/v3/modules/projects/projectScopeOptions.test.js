import { describe, it, expect } from 'vitest'
import { buildRegistryIndex } from './registryIndex.js'
import {
  ALL_SCOPE,
  NEW_PROJECT_ACTION,
  NO_PROJECT_SCOPE,
  buildProjectScopeGroups,
  countWaitingByScope,
  resolveProjectScope,
} from './projectScopeOptions.js'

const index = buildRegistryIndex({
  workspaces: [
    { id: 1, key: 'Pessoal', name: 'Pessoal', archived: false, projects: [] },
    { id: 2, key: 'Old', name: 'Old', archived: true, projects: [] },
  ],
})
const values = (groups) => groups.flatMap((group) => group.options.map((option) => option.value))

describe('buildProjectScopeGroups', () => {
  it('offers only "Todos" and "Novo projeto" with no project registered', () => {
    const groups = buildProjectScopeGroups({ index: buildRegistryIndex({ workspaces: [] }) })
    expect(values(groups)).toEqual([ALL_SCOPE, NEW_PROJECT_ACTION])
    expect(groups.map((group) => [group.label, group.kind])).toEqual([['Projetos', 'choice'], ['Ações', 'action']])
  })

  it('hides archived projects unless they are being shown', () => {
    expect(values(buildProjectScopeGroups({ index }))).toEqual([ALL_SCOPE, 'Pessoal', NEW_PROJECT_ACTION])
    expect(values(buildProjectScopeGroups({ index, showArchived: true }))).toEqual([ALL_SCOPE, 'Pessoal', 'Old', NEW_PROJECT_ACTION])
  })

  it('offers "Sem projeto" when something lives outside, or while it is selected', () => {
    expect(values(buildProjectScopeGroups({ index, hasUnassigned: true }))).toContain(NO_PROJECT_SCOPE)
    expect(values(buildProjectScopeGroups({ index, selected: NO_PROJECT_SCOPE }))).toContain(NO_PROJECT_SCOPE)
    expect(values(buildProjectScopeGroups({ index, hasUnassigned: false }))).not.toContain(NO_PROJECT_SCOPE)
  })

  it('writes the waiting count in text and in the accessible name', () => {
    const [{ options }] = buildProjectScopeGroups({ index, waitingByScope: new Map([['Pessoal', 2]]) })
    expect(options[1]).toMatchObject({ badge: '2 esperando você', accessibleName: 'Pessoal, 2 esperando você' })
    expect(options[0].badge).toBeUndefined()
  })
})

describe('buildProjectScopeGroups in field mode', () => {
  it('has no "Todos", lists only the active projects and always offers "Sem projeto"', () => {
    const groups = buildProjectScopeGroups({ index, mode: 'field' })
    expect(values(groups)).toEqual(['Pessoal', NO_PROJECT_SCOPE, NEW_PROJECT_ACTION])
  })

  it('does not list an archived project even when it is the selected or shown one', () => {
    expect(values(buildProjectScopeGroups({ index, mode: 'field', selected: 'Old', showArchived: true }))).not.toContain('Old')
  })

  it('still writes the waiting count on the options', () => {
    const [{ options }] = buildProjectScopeGroups({ index, mode: 'field', waitingByScope: new Map([['Pessoal', 1]]) })
    expect(options[0]).toMatchObject({ accessibleName: 'Pessoal, 1 esperando você' })
  })
})

describe('resolveProjectScope', () => {
  const resolve = (input) => resolveProjectScope({ index, ...input })

  it('starts on "Todos" when nothing was chosen', () => {
    expect(resolve({ saved: null })).toEqual({ value: ALL_SCOPE, pending: false, fellBack: false })
  })

  it('is pending while the registry is not there', () => {
    expect(resolveProjectScope({ saved: 'Pessoal', index: null })).toEqual({ value: 'Pessoal', pending: true, fellBack: false })
  })

  it('keeps a saved "Sem projeto" pending until something answers, and falls back on "no"', () => {
    expect(resolve({ saved: NO_PROJECT_SCOPE })).toMatchObject({ value: NO_PROJECT_SCOPE, pending: true })
    expect(resolve({ saved: NO_PROJECT_SCOPE, hasUnassigned: true })).toMatchObject({ value: NO_PROJECT_SCOPE, pending: false })
    expect(resolve({ saved: NO_PROJECT_SCOPE, hasUnassigned: false })).toMatchObject({ value: ALL_SCOPE, fellBack: true })
  })

  it('falls back for a removed project and for a hidden archived one', () => {
    expect(resolve({ saved: 'Gone' })).toMatchObject({ value: ALL_SCOPE, fellBack: true })
    expect(resolve({ saved: 'Old' })).toMatchObject({ value: ALL_SCOPE, fellBack: true })
    expect(resolve({ saved: 'Old', showArchived: true })).toMatchObject({ value: 'Old', fellBack: false })
  })

  it('treats a just created project the index does not carry yet as pending', () => {
    expect(resolve({ saved: '.w9', createdKey: '.w9' })).toEqual({ value: '.w9', pending: true, fellBack: false })
  })
})

describe('countWaitingByScope', () => {
  it('counts only the sessions that need the person, per scope', () => {
    const rows = [
      { scope: 'Pessoal', state: 'needs_you' },
      { scope: 'Pessoal', state: 'needs_you' },
      { scope: 'Pessoal', state: 'running' },
      { scope: NO_PROJECT_SCOPE, state: 'needs_you' },
    ]
    expect(countWaitingByScope(rows)).toEqual(new Map([['Pessoal', 2], [NO_PROJECT_SCOPE, 1]]))
  })
})
