import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import {
  ARTIFACTS_SEEN_KEY,
  ERRORS_SEEN_KEY,
  markArtifactsSeenAt,
  markErrorsSeen,
  readArtifactsSeenAt,
  readErrorsSeen,
  subscribeRailSeen,
} from './railSeen.js'

const refuse = () => vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('denied') })
// Also drops what a refused storage left in memory.
const clearAll = () => {
  window.localStorage.clear()
  const stop = subscribeRailSeen(() => {})
  window.dispatchEvent(new StorageEvent('storage', { key: null }))
  stop()
}
const listener = vi.fn()
let stop

beforeEach(() => {
  clearAll()
  listener.mockClear()
  stop = subscribeRailSeen(listener)
})
afterEach(() => {
  stop()
  vi.restoreAllMocks()
  clearAll()
})

describe('the errors seen on the rail', () => {
  it('keeps the newest instant of each run', () => {
    markErrorsSeen([{ runId: 'r1', at: 50 }, { runId: 'r2', at: 10 }])
    markErrorsSeen([{ runId: 'r1', at: 40 }, { runId: 'r2', at: 20 }])
    expect(readErrorsSeen()).toEqual({ r1: 50, r2: 20 })
  })

  it('writes and tells nobody when nothing changed', () => {
    markErrorsSeen([{ runId: 'r1', at: 50 }])
    markErrorsSeen([{ runId: 'r1', at: 50 }])
    markErrorsSeen([])
    expect(listener).toHaveBeenCalledTimes(1)
  })

  it.each(['nope', 'null', '[1]', '7'])('reads a broken value as no mark: %s', (raw) => {
    window.localStorage.setItem(ERRORS_SEEN_KEY, raw)
    expect(readErrorsSeen()).toEqual({})
  })

  it('never drops the ones being marked, and fills the limit with the newest of the others', () => {
    markErrorsSeen(Array.from({ length: 400 }, (_, index) => ({ runId: `old${index}`, at: 1000 + index })))
    markErrorsSeen(Array.from({ length: 250 }, (_, index) => ({ runId: `now${index}`, at: index })))
    const seen = readErrorsSeen()
    expect(Object.keys(seen)).toHaveLength(500)
    expect(seen.now0).toBe(0)
    expect(seen.old399).toBe(1399)
    expect(seen.old0).toBeUndefined()
  })

  it('holds the marks in memory while the storage refuses them', () => {
    const denied = refuse()
    markErrorsSeen([{ runId: 'r1', at: 50 }])
    expect(readErrorsSeen()).toEqual({ r1: 50 })
    denied.mockRestore()
    markErrorsSeen([{ runId: 'r2', at: 60 }])
    expect(JSON.parse(window.localStorage.getItem(ERRORS_SEEN_KEY))).toEqual({ r1: 50, r2: 60 })
  })
})

describe('the artifacts seen on the rail', () => {
  it('tells a missing baseline from an empty one', () => {
    expect(readArtifactsSeenAt()).toBeNull()
    markArtifactsSeenAt(0)
    expect(readArtifactsSeenAt()).toBe(0)
    expect(listener).toHaveBeenCalledTimes(1)
  })

  it('only goes up, and says nothing when it does not move', () => {
    markArtifactsSeenAt(100)
    markArtifactsSeenAt(100)
    markArtifactsSeenAt(90)
    expect(readArtifactsSeenAt()).toBe(100)
    expect(listener).toHaveBeenCalledTimes(1)
  })

  it.each(['', 'nope', '-1'])('reads a broken value as no baseline: "%s"', (raw) => {
    window.localStorage.setItem(ARTIFACTS_SEEN_KEY, raw)
    expect(readArtifactsSeenAt()).toBeNull()
  })

  it('holds the mark in memory while the storage refuses it', () => {
    refuse()
    markArtifactsSeenAt(100)
    expect(readArtifactsSeenAt()).toBe(100)
  })
})

describe('changes of another tab', () => {
  it.each([ERRORS_SEEN_KEY, ARTIFACTS_SEEN_KEY, null])('are heard for %s, and no other key', (key) => {
    window.dispatchEvent(new StorageEvent('storage', { key }))
    window.dispatchEvent(new StorageEvent('storage', { key: 'other' }))
    expect(listener).toHaveBeenCalledTimes(1)
  })
})
