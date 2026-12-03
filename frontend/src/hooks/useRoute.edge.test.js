import { afterEach, describe, expect, it } from 'vitest'
import { act, cleanup, renderHook } from '@testing-library/react'
import { useRoute } from './useRoute.js'

afterEach(() => {
  cleanup()
  window.history.replaceState({}, '', '/')
})

describe('useRoute edge cases (QA)', () => {
  it('drops the hash from path and search but keeps it in the address', () => {
    const { result } = renderHook(() => useRoute())
    act(() => result.current[1]('/projects/chats?state=running#top'))
    expect(result.current[0]).toBe('/projects/chats')
    expect(result.current[3]).toBe('?state=running')
    expect(window.location.hash).toBe('#top')
  })

  it('clears the search when replace targets a path without a query', () => {
    window.history.replaceState({}, '', '/projects/chats?q=pix')
    const { result } = renderHook(() => useRoute())
    expect(result.current[3]).toBe('?q=pix')
    act(() => result.current[2]('/tasks'))
    expect(result.current[0]).toBe('/tasks')
    expect(result.current[3]).toBe('')
  })

  it('keeps the first two elements usable by a caller that destructures only two', () => {
    const { result } = renderHook(() => useRoute())
    const [path, navigate] = result.current
    expect(typeof path).toBe('string')
    act(() => navigate('/chat?x=1'))
    expect(result.current[0]).toBe('/chat')
  })

  it('updates both path and search on popstate after several navigations', () => {
    const { result } = renderHook(() => useRoute())
    act(() => result.current[1]('/a?x=1'))
    act(() => result.current[1]('/b?y=2'))
    act(() => {
      window.history.replaceState({}, '', '/c?z=3')
      window.dispatchEvent(new PopStateEvent('popstate'))
    })
    expect(result.current[0]).toBe('/c')
    expect(result.current[3]).toBe('?z=3')
  })

  it('keeps the same navigate and replace identity across renders', () => {
    const { result, rerender } = renderHook(() => useRoute())
    const [, navigate, replace] = result.current
    act(() => navigate('/a?x=1'))
    rerender()
    expect(result.current[1]).toBe(navigate)
    expect(result.current[2]).toBe(replace)
  })
})
