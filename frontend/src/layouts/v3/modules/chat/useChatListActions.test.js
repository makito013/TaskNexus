import { describe, it, expect, vi, afterEach } from 'vitest'
import { renderHook, act } from '@testing-library/react'
import { chatApi } from '../../../../services/chatApi.js'
import { BULK_BUSY, useChatListActions } from './useChatListActions.js'

afterEach(() => vi.restoreAllMocks())

describe('useChatListActions.endChats ("Limpar conversas")', () => {
  it('ends every key one after the other, refreshes once and resolves to no failure', async () => {
    const order = []
    let inFlight = 0
    vi.spyOn(chatApi, 'terminateSession').mockImplementation(async (key) => {
      inFlight += 1
      expect(inFlight).toBe(1)
      order.push(key)
      await Promise.resolve()
      inFlight -= 1
      return { status: 'terminated' }
    })
    const onChanged = vi.fn()
    const { result } = renderHook(() => useChatListActions({ onChanged }))
    let failed
    await act(async () => { failed = await result.current.endChats(['a', 'b', 'c']) })
    expect(order).toEqual(['a', 'b', 'c'])
    expect(failed).toEqual([])
    expect(onChanged).toHaveBeenCalledTimes(1)
    expect(result.current.busyKey).toBeNull()
  })

  it('keeps going past a failure and resolves to the keys that could not be ended', async () => {
    vi.spyOn(chatApi, 'terminateSession').mockImplementation(async (key) => {
      if (key === 'b') throw new Error('500')
      return { status: 'terminated' }
    })
    const onChanged = vi.fn()
    const { result } = renderHook(() => useChatListActions({ onChanged }))
    let failed
    await act(async () => { failed = await result.current.endChats(['a', 'b', 'c']) })
    expect(failed).toEqual(['b'])
    expect(chatApi.terminateSession).toHaveBeenCalledTimes(3)
    expect(onChanged).toHaveBeenCalledTimes(1)
  })

  it('does not refresh when nothing was ended, and is busy with BULK_BUSY meanwhile', async () => {
    let release
    vi.spyOn(chatApi, 'terminateSession').mockImplementation(() => new Promise((_, reject) => { release = () => reject(new Error('x')) }))
    const onChanged = vi.fn()
    const { result } = renderHook(() => useChatListActions({ onChanged }))
    let pending
    act(() => { pending = result.current.endChats(['a']) })
    expect(result.current.busyKey).toBe(BULK_BUSY)
    let failed
    await act(async () => { release(); failed = await pending })
    expect(failed).toEqual(['a'])
    expect(onChanged).not.toHaveBeenCalled()
  })
})
