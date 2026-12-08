import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { act, cleanup, renderHook } from '@testing-library/react'
import {
  boardScopeOwner,
  readProjectScope,
  resetProjectScopeMemoryForTests,
  useStoredProjectScope,
  writeProjectScope,
} from './projectScopeStorage.js'

const OWNER = boardScopeOwner('default')
const KEY = 'tasknexus.v3.projectScope.board.default'
const reset = () => {
  localStorage.clear()
  resetProjectScopeMemoryForTests()
}

beforeEach(reset)
afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  reset()
})

const throwOn = (method) => vi.spyOn(Storage.prototype, method).mockImplementation(() => {
  throw new Error('blocked')
})

describe('projectScopeStorage', () => {
  it('writes under one key per screen', () => {
    writeProjectScope(OWNER, 'Pessoal')
    expect(localStorage.getItem(KEY)).toBe('Pessoal')
    expect(readProjectScope(OWNER)).toBe('Pessoal')
    expect(readProjectScope('projects')).toBeNull()
    expect(readProjectScope('artifacts')).toBeNull()
  })

  it.each(['', '__none', '.w12'])('accepts the scope %j', (value) => {
    writeProjectScope(OWNER, value)
    expect(readProjectScope(OWNER)).toBe(value)
  })

  it.each(['a/b', '..', 'a?b', 'x'.repeat(600)])('reads an unusable stored value as nothing (%s)', (value) => {
    localStorage.setItem(KEY, value)
    expect(readProjectScope(OWNER)).toBeNull()
  })

  it('refuses an owner outside the closed list', () => {
    expect(() => readProjectScope('bord')).toThrow(/Unknown project scope owner/)
    expect(() => writeProjectScope('board.', 'x')).toThrow(/Unknown project scope owner/)
  })

  it('does not throw when reading fails and falls back to the memory', () => {
    writeProjectScope(OWNER, 'Pessoal')
    throwOn('getItem')
    expect(readProjectScope(OWNER)).toBe('Pessoal')
    expect(readProjectScope('projects')).toBeNull()
  })

  it('keeps the choice in memory when writing fails, over a stale stored value', () => {
    localStorage.setItem(KEY, 'Old')
    throwOn('setItem')
    writeProjectScope(OWNER, 'Pessoal')
    expect(readProjectScope(OWNER)).toBe('Pessoal')
  })

  it('the hook survives a remount', () => {
    throwOn('setItem')
    const first = renderHook(() => useStoredProjectScope(OWNER))
    expect(first.result.current[0]).toBeNull()
    act(() => first.result.current[1]('Pessoal'))
    expect(first.result.current[0]).toBe('Pessoal')
    first.unmount()
    const second = renderHook(() => useStoredProjectScope(OWNER))
    expect(second.result.current[0]).toBe('Pessoal')
  })
})
