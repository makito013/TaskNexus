import { describe, expect, it, vi } from 'vitest'
import { ALL_SCOPE_COLUMN_KEY, DEFAULT_COLUMN_STATE } from '../projects/columnState.js'
import { NO_WORKSPACE_VALUE } from '../projects/registryIndex.js'
import { dropSeed, ownFilter, panelSeedFrom } from './panelSeed.js'

const viewOf = ({ filters = {}, folds = {} } = {}) => ({
  getChatsFilters: vi.fn((key) => ({ q: '', state: 'all', recent: 'all', folder: '', ...filters[key] })),
  getColumnState: vi.fn((key) => ({ ...DEFAULT_COLUMN_STATE, collapsed: folds[key] ?? [] })),
})

describe('panelSeedFrom', () => {
  it.each([
    ['"Todos"', '', ALL_SCOPE_COLUMN_KEY],
    ['one project', 'acme', 'acme'],
    ['"Sem projeto"', NO_WORKSPACE_VALUE, NO_WORKSPACE_VALUE],
  ])('copies the search, the chips and the folds of %s', (_name, scope, foldKey) => {
    const view = viewOf({
      filters: { [scope]: { q: 'deploy', state: 'running', recent: '24h' } },
      folds: { [foldKey]: ['acme/lab'] },
    })
    expect(panelSeedFrom(scope, view)).toEqual({
      query: 'deploy', state: 'running', recent: '24h', collapsed: ['acme/lab'], seeded: ['query', 'state', 'recent'],
    })
  })

  it('never takes the folder filter nor "Só quem espera você"', () => {
    const view = { ...viewOf({ filters: { '': { folder: 'acme/site' } } }), getOnlyWaiting: vi.fn(() => true) }
    const seed = panelSeedFrom('', view)
    expect(Object.keys(seed).sort()).toEqual(['collapsed', 'query', 'recent', 'seeded', 'state'])
    expect(JSON.stringify(seed)).not.toContain('acme/site')
    expect(view.getOnlyWaiting).not.toHaveBeenCalled()
  })

  it('hands out its own list of folds', () => {
    const folds = ['acme/lab']
    expect(panelSeedFrom('acme', viewOf({ folds: { acme: folds } })).collapsed).not.toBe(folds)
  })
})

describe('what stays when the panel is reached from another screen', () => {
  it('drops the copied filters nobody touched', () => {
    expect(dropSeed({ query: 'deploy', state: 'running', recent: '24h', seeded: ['query', 'state', 'recent'] }))
      .toEqual({ query: '', state: 'all', recent: 'all', seeded: [] })
  })

  it('keeps the one changed in the panel', () => {
    const column = { query: 'deploy', state: 'running', recent: 'all', seeded: ['query', 'state', 'recent'] }
    const patch = ownFilter(column, { query: 'mine' })
    expect(patch).toEqual({ query: 'mine', seeded: ['state', 'recent'] })
    expect(dropSeed({ ...column, ...patch })).toEqual({ state: 'all', recent: 'all', seeded: [] })
  })

  it('has nothing to drop when nothing was copied', () => {
    expect(dropSeed({ query: 'mine' })).toBeNull()
    expect(dropSeed({ query: 'mine', seeded: [] })).toBeNull()
    expect(ownFilter({}, { query: 'mine' })).toEqual({ query: 'mine', seeded: [] })
  })
})
