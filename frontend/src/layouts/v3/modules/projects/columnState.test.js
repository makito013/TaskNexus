import { describe, it, expect } from 'vitest'
import {
  ALL_SCOPE_COLUMN_KEY, DEFAULT_COLUMN_STATE, applyFoldAll, columnKeyForScope, foldAllState, mergeColumnState, toggleCollapsed,
} from './columnState.js'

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

describe('columnKeyForScope', () => {
  it('keeps the folds of "Todos" under their own key and those of a project under the project key', () => {
    expect(ALL_SCOPE_COLUMN_KEY).toBe('@all-chats')
    expect(columnKeyForScope('')).toBe('@all-chats')
    expect(columnKeyForScope('Pessoal')).toBe('Pessoal')
    expect(columnKeyForScope('__none')).toBe('__none')
  })
})

describe('foldAllState', () => {
  const none = new Set()
  it('is null with zero or one folder: there is nothing to fold', () => {
    expect(foldAllState({ ids: [], collapsed: [], forcedOpen: none })).toBeNull()
    expect(foldAllState({ ids: ['a'], collapsed: [], forcedOpen: none })).toBeNull()
    expect(foldAllState({ ids: ['a'], collapsed: [], forcedOpen: none, searching: true })).toBeNull()
  })

  it('is "disabled" while a search is on, with two folders or more', () => {
    expect(foldAllState({ ids: ['a', 'b'], collapsed: [], forcedOpen: none, searching: true })).toBe('disabled')
  })

  it('is "hide" when every folder is open and "show" when at least one is folded', () => {
    expect(foldAllState({ ids: ['a', 'b'], collapsed: [], forcedOpen: none })).toBe('hide')
    expect(foldAllState({ ids: ['a', 'b'], collapsed: ['b'], forcedOpen: none })).toBe('show')
    expect(foldAllState({ ids: ['a', 'b'], collapsed: ['a', 'b'], forcedOpen: none })).toBe('show')
  })

  it('ignores the ids that are not on screen when it looks for a folded one', () => {
    expect(foldAllState({ ids: ['a', 'b'], collapsed: ['gone'], forcedOpen: none })).toBe('hide')
  })

  it('does not count a forced-open folder', () => {
    expect(foldAllState({ ids: ['a', 'b'], collapsed: [], forcedOpen: new Set(['a']) })).toBeNull()
    expect(foldAllState({ ids: ['a', 'b', 'c'], collapsed: ['a'], forcedOpen: new Set(['a']) })).toBe('hide')
    expect(foldAllState({ ids: ['a', 'b', 'c'], collapsed: ['c'], forcedOpen: new Set(['a']) })).toBe('show')
  })
})

describe('applyFoldAll', () => {
  it('folds the ids on screen and keeps the ones already folded', () => {
    expect(applyFoldAll(['x'], ['a', 'b'], 'hide')).toEqual(['x', 'a', 'b'])
    expect(applyFoldAll(['a'], ['a', 'b'], 'hide')).toEqual(['a', 'b'])
  })

  it('opens the ids on screen and keeps what the filter hides folded', () => {
    expect(applyFoldAll(['x', 'a', 'b'], ['a', 'b'], 'show')).toEqual(['x'])
  })

  it('never mutates the list it was given and ignores an unknown action', () => {
    const current = ['a']
    applyFoldAll(current, ['b'], 'hide')
    expect(current).toEqual(['a'])
    expect(applyFoldAll(current, ['b'], 'noop')).toBe(current)
  })
})
