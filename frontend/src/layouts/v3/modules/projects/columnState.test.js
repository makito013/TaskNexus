import { describe, it, expect } from 'vitest'
import { DEFAULT_COLUMN_STATE, mergeColumnState, toggleCollapsed } from './columnState.js'

describe('columnState', () => {
  it('starts empty: no search, every state, nothing collapsed, scrolled to the top', () => {
    expect(DEFAULT_COLUMN_STATE).toEqual({ query: '', state: 'all', collapsed: [], scrollTop: 0 })
  })

  it('merges a patch into the defaults without touching the other fields', () => {
    const next = mergeColumnState(undefined, { query: 'pix' })
    expect(next).toEqual({ query: 'pix', state: 'all', collapsed: [], scrollTop: 0 })
    expect(mergeColumnState(next, { scrollTop: 123 })).toEqual({ query: 'pix', state: 'all', collapsed: [], scrollTop: 123 })
  })

  it('never mutates the state it was given', () => {
    const current = { query: 'a', state: 'all', collapsed: ['x'], scrollTop: 0 }
    mergeColumnState(current, { collapsed: [] })
    expect(current.collapsed).toEqual(['x'])
  })

  it('toggles a group id in and out of the collapsed list, keeping the others', () => {
    expect(toggleCollapsed([], 'a')).toEqual(['a'])
    expect(toggleCollapsed(['a', 'b'], 'a')).toEqual(['b'])
  })
})
