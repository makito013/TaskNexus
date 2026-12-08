import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { act, cleanup, renderHook } from '@testing-library/react'
import {
  readChatPanelOpen,
  resetChatPanelMemoryForTests,
  useChatPanelOpen,
  writeChatPanelOpen,
} from './chatPanelStorage.js'

const KEY = 'tasknexus.v3.chatPanel.open'
const reset = () => {
  localStorage.clear()
  resetChatPanelMemoryForTests()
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

describe('chatPanelStorage', () => {
  it('is open by default', () => {
    expect(readChatPanelOpen()).toBe(true)
  })

  it('writes "1" and "0" under its own key', () => {
    writeChatPanelOpen(false)
    expect(localStorage.getItem(KEY)).toBe('0')
    expect(readChatPanelOpen()).toBe(false)
    writeChatPanelOpen(true)
    expect(localStorage.getItem(KEY)).toBe('1')
    expect(readChatPanelOpen()).toBe(true)
  })

  it.each(['true', 'false', '2', '', ' 0'])('reads the stored value %j as the default (open)', (value) => {
    localStorage.setItem(KEY, value)
    expect(readChatPanelOpen()).toBe(true)
  })

  it('does not write while only reading', () => {
    const setItem = vi.spyOn(Storage.prototype, 'setItem')
    readChatPanelOpen()
    renderHook(() => useChatPanelOpen())
    expect(setItem).not.toHaveBeenCalled()
  })

  it('reads the default when the storage throws on read', () => {
    throwOn('getItem')
    expect(readChatPanelOpen()).toBe(true)
  })

  it('keeps the choice in memory when the storage throws on write', () => {
    throwOn('setItem')
    expect(() => writeChatPanelOpen(false)).not.toThrow()
    vi.restoreAllMocks()
    expect(readChatPanelOpen()).toBe(false)
  })

  it('survives a remount through the memory when the storage is unavailable', () => {
    throwOn('setItem')
    throwOn('getItem')
    const first = renderHook(() => useChatPanelOpen())
    act(() => first.result.current[1](false))
    expect(first.result.current[0]).toBe(false)
    first.unmount()
    const second = renderHook(() => useChatPanelOpen())
    expect(second.result.current[0]).toBe(false)
  })

  it('the hook writes and returns the new value', () => {
    const view = renderHook(() => useChatPanelOpen())
    expect(view.result.current[0]).toBe(true)
    act(() => view.result.current[1](false))
    expect(view.result.current[0]).toBe(false)
    expect(localStorage.getItem(KEY)).toBe('0')
    view.unmount()
    expect(renderHook(() => useChatPanelOpen()).result.current[0]).toBe(false)
  })
})
