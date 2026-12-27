import { describe, it, expect, vi, afterEach } from 'vitest'
import { RUNS_SEEN_KEY, readSeenAt, subscribeSeenAt, writeSeenAt } from './runsSeen.js'

const storageEvent = (key) => window.dispatchEvent(new StorageEvent('storage', { key }))

describe('subscribeSeenAt', () => {
  const stops = []
  const subscribe = () => {
    const listener = vi.fn()
    stops.push(subscribeSeenAt(listener))
    return listener
  }

  afterEach(() => {
    for (const stop of stops.splice(0)) stop()
    vi.restoreAllMocks()
    window.localStorage.clear()
  })

  it('tells the listeners of this tab the value written', () => {
    const listener = subscribe()
    writeSeenAt(42)
    expect(listener).toHaveBeenCalledWith(42)
    expect(readSeenAt()).toBe(42)
  })

  it('tells them even when the storage fails', () => {
    const listener = subscribe()
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('quota') })
    writeSeenAt(43)
    expect(listener).toHaveBeenCalledWith(43)
  })

  it('reads the mark again when another tab writes it or clears the storage', () => {
    const listener = subscribe()
    window.localStorage.setItem(RUNS_SEEN_KEY, '77')
    storageEvent(RUNS_SEEN_KEY)
    expect(listener).toHaveBeenLastCalledWith(77)
    window.localStorage.clear()
    storageEvent(null)
    expect(listener).toHaveBeenLastCalledWith(0)
    storageEvent('another.key')
    expect(listener).toHaveBeenCalledTimes(2)
  })

  it('stops telling a listener that left', () => {
    const listener = vi.fn()
    subscribeSeenAt(listener)()
    writeSeenAt(44)
    storageEvent(RUNS_SEEN_KEY)
    expect(listener).not.toHaveBeenCalled()
  })
})
