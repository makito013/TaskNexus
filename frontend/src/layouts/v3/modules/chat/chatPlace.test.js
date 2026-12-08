import { describe, it, expect } from 'vitest'
import { buildRegistryIndex } from '../projects/registryIndex.js'
import { resolveChatPlace } from './chatPlace.js'

function registry(workspaces) {
  return { seeded: true, workspaces }
}

function workspace(id, key, name, projects = [], archived = false) {
  return {
    id,
    key,
    name,
    origin: 'v3',
    archived,
    projects: projects.map((project, position) => ({
      id: id * 100 + position,
      key: project,
      name: project,
      origin: 'v3',
      archived: false,
      folders: [],
    })),
  }
}

const READY = (workspaces) => ({ status: 'ready', index: buildRegistryIndex(registry(workspaces)) })

describe('resolveChatPlace', () => {
  it('while the registry loads there is no workspace and the way back is the "Todos" scope of Projetos', () => {
    expect(resolveChatPlace('.w5/.p50', { status: 'loading', index: null })).toEqual({
      status: 'loading',
      workspace: null,
      path: '/projects',
      pendingName: '.w5',
    })
  })

  it.each([
    ['Pessoal/tn-sandbox', 'Pessoal'],
    ['podesubir', 'podesubir'],
    ['', null],
    [undefined, null],
  ])('while loading, the likely name of the workspace for %j is %j (room for the placeholder)', (projectRef, expected) => {
    expect(resolveChatPlace(projectRef, { status: 'loading', index: null }).pendingName ?? null).toBe(expected)
  })

  it('the likely name exists only while loading', () => {
    expect(resolveChatPlace('Pessoal/x', { status: 'failed', index: null })).not.toHaveProperty('pendingName')
    expect(resolveChatPlace('Pessoal/x', READY([]))).not.toHaveProperty('pendingName')
  })

  it('when the registry failed there is no workspace and the way back is the "Todos" scope of Projetos', () => {
    expect(resolveChatPlace('.w5/.p50', { status: 'failed', index: null })).toEqual({
      status: 'failed',
      workspace: null,
      path: '/projects',
    })
  })

  it('a project of a registered workspace leads to that workspace', () => {
    const place = resolveChatPlace('.w5/.p50', READY([workspace(5, '.w5', 'QA C4', ['.w5/.p50'])]))
    expect(place).toEqual({
      status: 'ready',
      workspace: { key: '.w5', name: 'QA C4' },
      path: '/projects/w/.w5',
    })
  })

  it('a key that is a workspace itself leads to that workspace', () => {
    const place = resolveChatPlace('.w5', READY([workspace(5, '.w5', 'QA C4')]))
    expect(place.workspace).toEqual({ key: '.w5', name: 'QA C4' })
    expect(place.path).toBe('/projects/w/.w5')
  })

  it('an unregistered project whose first segment is a workspace leads to that workspace', () => {
    const place = resolveChatPlace('Pessoal/legacy-app', READY([workspace(2, 'Pessoal', 'Pessoal')]))
    expect(place.workspace).toEqual({ key: 'Pessoal', name: 'Pessoal' })
    expect(place.path).toBe('/projects/w/Pessoal')
  })

  it('an archived workspace still leads to its screen', () => {
    const place = resolveChatPlace('.w9/.p90', READY([workspace(9, '.w9', 'Old stuff', ['.w9/.p90'], true)]))
    expect(place.workspace).toEqual({ key: '.w9', name: 'Old stuff' })
    expect(place.path).toBe('/projects/w/.w9')
  })

  it('a project outside every workspace falls back to the "Todos" scope of Projetos', () => {
    const place = resolveChatPlace('Loose/thing', READY([workspace(5, '.w5', 'QA C4')]))
    expect(place).toEqual({ status: 'ready', workspace: null, path: '/projects' })
  })

  it('a minted key that is not in the registry falls back to the "Todos" scope of Projetos', () => {
    const place = resolveChatPlace('.w5/.p99', READY([workspace(5, '.w5', 'QA C4', ['.w5/.p50'])]))
    expect(place).toEqual({ status: 'ready', workspace: null, path: '/projects' })
  })

  it('a workspace key that does not survive the route round trip falls back to the "Todos" scope of Projetos', () => {
    // "a/b" is two path segments once encoded into a route: the route table refuses it, so it is no workspace page.
    const place = resolveChatPlace('a/b/.p1', READY([workspace(7, 'a/b', 'Slashed', ['a/b/.p1'])]))
    expect(place).toEqual({ status: 'ready', workspace: null, path: '/projects' })
  })

  it('a key of a workspace whose name needs encoding still round-trips', () => {
    const place = resolveChatPlace('Meu espaço', READY([workspace(3, 'Meu espaço', 'Meu espaço')]))
    expect(place.path).toBe(`/projects/w/${encodeURIComponent('Meu espaço')}`)
    expect(place.workspace).toEqual({ key: 'Meu espaço', name: 'Meu espaço' })
  })

  it('an empty or non-string reference falls back instead of throwing', () => {
    const ready = READY([workspace(5, '.w5', 'QA C4')])
    for (const bad of ['', null, undefined, 42]) {
      expect(resolveChatPlace(bad, ready)).toEqual({ status: 'ready', workspace: null, path: '/projects' })
    }
  })

  it('a ready registry without an index is treated as a failure, not as a crash', () => {
    expect(resolveChatPlace('.w5/.p50', { status: 'ready', index: null })).toEqual({
      status: 'failed',
      workspace: null,
      path: '/projects',
    })
  })
})
