import { describe, it, expect } from 'vitest'
import { locationToRemember, moduleEntryTarget } from './moduleMemory.js'
import { routeForPath } from './modules.js'

const place = (path, search = '') => ({ route: routeForPath(path), path, search })

describe('locationToRemember', () => {
  it('remembers the path of a screen, with its query string', () => {
    expect(locationToRemember(place('/board'))).toBe('/board')
    expect(locationToRemember(place('/projects/w/Pessoal', '?x=1'))).toBe('/projects/w/Pessoal?x=1')
    expect(locationToRemember(place('/projects'))).toBe('/projects')
    expect(locationToRemember(place('/projects/unassigned'))).toBe('/projects/unassigned')
  })

  it('never remembers a chat', () => {
    expect(locationToRemember(place('/projects/chat/abc'))).toBeNull()
  })

  it('never remembers an address that is no route', () => {
    expect(locationToRemember(place('/nowhere'))).toBeNull()
    expect(locationToRemember(place('/'))).toBeNull()
    expect(locationToRemember(place('/browser'))).toBeNull()
  })
})

describe('moduleEntryTarget', () => {
  it('restores the remembered location of the module', () => {
    const memory = { projects: '/projects/w/Pessoal?x=1', board: '/board' }
    expect(moduleEntryTarget({ moduleId: 'projects', memory })).toEqual({ to: '/projects/w/Pessoal?x=1', arrival: 'restore' })
    expect(moduleEntryTarget({ moduleId: 'board', memory })).toEqual({ to: '/board', arrival: 'restore' })
  })

  it('opens the entry of a module nobody has left yet', () => {
    expect(moduleEntryTarget({ moduleId: 'projects', memory: {} })).toEqual({ to: '/projects', arrival: 'entry' })
    expect(moduleEntryTarget({ moduleId: 'tasks', memory: undefined })).toEqual({ to: '/tasks', arrival: 'entry' })
  })

  it('does not leak the memory of one module into another', () => {
    const memory = { projects: '/projects/w/Pessoal' }
    expect(moduleEntryTarget({ moduleId: 'board', memory })).toEqual({ to: '/board', arrival: 'entry' })
  })

  it('is null for a module that does not exist', () => {
    expect(moduleEntryTarget({ moduleId: 'nope', memory: {} })).toBeNull()
  })
})
