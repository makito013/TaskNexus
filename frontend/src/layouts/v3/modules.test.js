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
  it('lists the seven modules in rail order', () => {
    expect(MODULES.map((module) => module.id)).toEqual(['home', 'tasks', 'finance', 'projects', 'board', 'automations', 'artifacts'])
    expect(MODULES.map((module) => module.pet)).toEqual(['bit', 'tiq', 'fin', 'kan', 'navi', null, 'arti'])
    expect(MODULES.map((module) => module.path)).toEqual([
      '/home', '/tasks', '/finance', '/projects', '/board', '/automations', '/artifacts',
    ])
  })

  it('Automações has no pet of its own: a rail icon and a borrowed island pet (interim)', () => {
    const module = moduleById('automations')
    expect(module.pet).toBeNull()
    expect(module.icon).toBe('bolt')
    expect(module.islandPet).toBe('kan')
    expect(petOf(module)).toBe('kan')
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

  it('only tasks, projects, board, automations and artifacts are ready, and tasks is the default module', () => {
    expect(MODULES.filter((module) => module.ready).map((module) => module.id)).toEqual(['tasks', 'projects', 'board', 'automations', 'artifacts'])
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
    expect(colleaguesOf('tasks').map((module) => module.id)).toEqual(['home', 'finance', 'projects', 'board', 'automations', 'artifacts'])
    expect(colleaguesOf('board').map((module) => module.id)).toEqual(['home', 'tasks', 'finance', 'projects', 'automations', 'artifacts'])
  })

  it('names the six pets', () => {
    expect(PET_NAMES).toEqual({ bit: 'Bit', tiq: 'Tiq', fin: 'Fin', kan: 'Kan', navi: 'Navi', arti: 'Arti' })
  })
})
