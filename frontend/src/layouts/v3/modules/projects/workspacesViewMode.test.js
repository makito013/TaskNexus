import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { renderHook, act } from '@testing-library/react'
import { VIEW_MODE_STORAGE_KEY, useWorkspacesViewMode } from './workspacesViewMode.js'

describe('useWorkspacesViewMode', () => {
  beforeEach(() => {
    window.localStorage.clear()
  })
  afterEach(() => {
    vi.restoreAllMocks()
    window.localStorage.clear()
  })

  it('defaults to cards', () => {
    const { result } = renderHook(() => useWorkspacesViewMode())
    expect(result.current[0]).toBe('cards')
  })

  it('persists the choice and a remount reads it back', () => {
    const first = renderHook(() => useWorkspacesViewMode())
    act(() => first.result.current[1]('list'))
    expect(first.result.current[0]).toBe('list')
    expect(window.localStorage.getItem(VIEW_MODE_STORAGE_KEY)).toBe('list')
    first.unmount()

    const second = renderHook(() => useWorkspacesViewMode())
    expect(second.result.current[0]).toBe('list')
  })

  it('treats an unknown stored value as cards', () => {
    window.localStorage.setItem(VIEW_MODE_STORAGE_KEY, 'grid-of-doom')
    const { result } = renderHook(() => useWorkspacesViewMode())
    expect(result.current[0]).toBe('cards')
  })

  it('normalizes an unknown value passed to the setter', () => {
    const { result } = renderHook(() => useWorkspacesViewMode())
    act(() => result.current[1]('list'))
    act(() => result.current[1]('whatever'))
    expect(result.current[0]).toBe('cards')
    expect(window.localStorage.getItem(VIEW_MODE_STORAGE_KEY)).toBe('cards')
  })

  it('keeps working in memory when reading storage throws', () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('blocked')
    })
    const { result } = renderHook(() => useWorkspacesViewMode())
    expect(result.current[0]).toBe('cards')
    act(() => result.current[1]('list'))
    expect(result.current[0]).toBe('list')
  })

  it('keeps toggling in memory when writing storage throws, and nothing leaks', () => {
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('quota')
    })
    const { result } = renderHook(() => useWorkspacesViewMode())
    expect(() => act(() => result.current[1]('list'))).not.toThrow()
    expect(result.current[0]).toBe('list')
    act(() => result.current[1]('cards'))
    expect(result.current[0]).toBe('cards')
  })
})
