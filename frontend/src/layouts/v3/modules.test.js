import { describe, it, expect } from 'vitest'
import {
  MODULES,
  DEFAULT_MODULE_ID,
  PET_NAMES,
  colleaguesOf,
  moduleById,
  moduleForPath,
  petOf,
} from './modules.js'

describe('modules', () => {
  it('lists the eight modules in rail order, settings last', () => {
    expect(MODULES.map((module) => module.id)).toEqual(['home', 'tasks', 'finance', 'projects', 'board', 'automations', 'artifacts', 'settings'])
    expect(MODULES.map((module) => module.pet)).toEqual(['bit', 'tiq', 'fin', 'kan', 'navi', 'volt', 'arti', null])
    expect(MODULES.map((module) => module.path)).toEqual([
      '/home', '/tasks', '/finance', '/projects', '/board', '/automations', '/artifacts', '/settings',
    ])
  })

  it('Ajustes has no pet of its own: a gear on the rail and Bit on the island', () => {
    const module = moduleById('settings')
    expect(module.pet).toBeNull()
    expect(module.icon).toBe('gear')
    expect(petOf(module)).toBe('bit')
    expect(module.ariaLabel).toContain(module.label)
  })

  it('Automações has its own pet, Volt, on the rail and on the island', () => {
    const module = moduleById('automations')
    expect(module.pet).toBe('volt')
    expect(module.icon).toBeUndefined()
    expect(module.islandPet).toBeUndefined()
    expect(petOf(module)).toBe('volt')
    expect(petOf(moduleById('board'))).toBe('navi')
    expect(module.ready).toBe(true)
  })

  it('resolves a path to its module and null for unknown paths', () => {
    expect(moduleForPath('/finance').id).toBe('finance')
    expect(moduleForPath('/finance/').id).toBe('finance')
    expect(moduleForPath('/')).toBeNull()
    expect(moduleForPath('/tarefas')).toBeNull()
    expect(moduleForPath('/dev/gallery')).toBeNull()
  })

  it('only tasks, projects, board, automations, artifacts and settings are ready, and tasks is the default module', () => {
    expect(MODULES.filter((module) => module.ready).map((module) => module.id)).toEqual(['tasks', 'projects', 'board', 'automations', 'artifacts', 'settings'])
    expect(DEFAULT_MODULE_ID).toBe('tasks')
    expect(moduleById(DEFAULT_MODULE_ID).ready).toBe(true)
  })

  it('every module that is not ready has coming-soon copy and an accessible name that says so', () => {
    for (const module of MODULES.filter((entry) => !entry.ready)) {
      expect(module.comingSoonCopy).toBeTruthy()
      expect(module.ariaLabel.toLowerCase()).toContain('em breve')
      expect(module.ariaLabel).toContain(module.label)
    }
  })

  it('colleaguesOf excludes the active module and keeps rail order', () => {
    expect(colleaguesOf('tasks').map((module) => module.id)).toEqual(['home', 'finance', 'projects', 'board', 'automations', 'artifacts', 'settings'])
    expect(colleaguesOf('board').map((module) => module.id)).toEqual(['home', 'tasks', 'finance', 'projects', 'automations', 'artifacts', 'settings'])
  })

  it('names the seven pets', () => {
    expect(PET_NAMES).toEqual({ bit: 'Bit', tiq: 'Tiq', fin: 'Fin', kan: 'Kan', navi: 'Navi', arti: 'Arti', volt: 'Volt' })
  })
})
