import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { LAYOUT_STORAGE_KEY, readLayoutChoice, switchLayout } from './layoutChoice.js'

function memoryStorage(initial = {}) {
  const data = new Map(Object.entries(initial))
  return {
    getItem: vi.fn((key) => (data.has(key) ? data.get(key) : null)),
    setItem: vi.fn((key, value) => data.set(key, String(value))),
    removeItem: vi.fn((key) => data.delete(key)),
    data,
  }
}

function throwingStorage() {
  const fail = () => {
    throw new Error('SecurityError')
  }
  return { getItem: fail, setItem: fail, removeItem: fail }
}

describe('readLayoutChoice', () => {
  it('uses the tasknexus.layout key', () => {
    expect(LAYOUT_STORAGE_KEY).toBe('tasknexus.layout')
  })

  it('defaults to v3 when nothing is stored', () => {
    expect(readLayoutChoice(memoryStorage())).toBe('v3')
  })

  it('returns v2 only when the tab stored v2', () => {
    expect(readLayoutChoice(memoryStorage({ [LAYOUT_STORAGE_KEY]: 'v2' }))).toBe('v2')
    expect(readLayoutChoice(memoryStorage({ [LAYOUT_STORAGE_KEY]: 'v1' }))).toBe('v3')
    expect(readLayoutChoice(memoryStorage({ [LAYOUT_STORAGE_KEY]: '' }))).toBe('v3')
  })

  it('boots v3 when storage is missing or throws', () => {
    expect(readLayoutChoice(null)).toBe('v3')
    expect(readLayoutChoice(throwingStorage())).toBe('v3')
  })

  it('reads the real sessionStorage by default', () => {
    window.sessionStorage.setItem(LAYOUT_STORAGE_KEY, 'v2')
    try {
      expect(readLayoutChoice()).toBe('v2')
    } finally {
      window.sessionStorage.removeItem(LAYOUT_STORAGE_KEY)
    }
    expect(readLayoutChoice()).toBe('v3')
  })
})

describe('switchLayout', () => {
  let warn
  beforeEach(() => {
    warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  })
  afterEach(() => {
    warn.mockRestore()
  })

  it('stores v2 for this tab and reloads at the root', () => {
    const storage = memoryStorage()
    const location = { assign: vi.fn() }
    expect(switchLayout('v2', { storage, location })).toBe(true)
    expect(storage.data.get(LAYOUT_STORAGE_KEY)).toBe('v2')
    expect(location.assign).toHaveBeenCalledWith('/')
  })

  it('going back to v3 removes the key instead of storing v3', () => {
    const storage = memoryStorage({ [LAYOUT_STORAGE_KEY]: 'v2' })
    const location = { assign: vi.fn() }
    expect(switchLayout('v3', { storage, location })).toBe(true)
    expect(storage.data.has(LAYOUT_STORAGE_KEY)).toBe(false)
    expect(storage.setItem).not.toHaveBeenCalled()
    expect(location.assign).toHaveBeenCalledWith('/')
  })

  it('still reloads, and reports it, when the choice cannot be stored', () => {
    const location = { assign: vi.fn() }
    expect(switchLayout('v2', { storage: throwingStorage(), location })).toBe(false)
    expect(switchLayout('v2', { storage: null, location })).toBe(false)
    expect(location.assign).toHaveBeenCalledTimes(2)
    expect(warn).toHaveBeenCalled()
  })

  it('round-trips with readLayoutChoice', () => {
    const storage = memoryStorage()
    const location = { assign: vi.fn() }
    switchLayout('v2', { storage, location })
    expect(readLayoutChoice(storage)).toBe('v2')
    switchLayout('v3', { storage, location })
    expect(readLayoutChoice(storage)).toBe('v3')
  })
})
