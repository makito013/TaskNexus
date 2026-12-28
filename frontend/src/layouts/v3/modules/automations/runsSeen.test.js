import { describe, it, expect, vi, afterEach } from 'vitest'
import {
  RUNS_SEEN_BY_ID_KEY, RUNS_SEEN_KEY, countUnseenErrors, markRunSeen, readSeenAt, readSeenById, subscribeSeenAt, writeSeenAt,
} from './runsSeen.js'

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

describe('the marks run by run', () => {
  const stops = []

  afterEach(() => {
    for (const stop of stops.splice(0)) stop()
    vi.restoreAllMocks()
    window.localStorage.clear()
  })

  it('keeps the end of each marked run and tells the listeners', () => {
    const listener = vi.fn()
    stops.push(subscribeSeenAt(listener))
    markRunSeen('a', 10)
    markRunSeen('b', 20)
    markRunSeen('a', 30)
    expect(readSeenById()).toEqual({ a: 30, b: 20 })
    expect(listener).toHaveBeenCalledTimes(3)
    expect(readSeenAt()).toBe(0)
  })

  it.each([undefined, null, Number.NaN, '10'])('ignores an end that is %s', (endedAt) => {
    markRunSeen('a', endedAt)
    expect(window.localStorage.getItem(RUNS_SEEN_BY_ID_KEY)).toBeNull()
  })

  it('keeps only the 200 newest', () => {
    for (let index = 1; index <= 201; index += 1) markRunSeen(`r${index}`, index)
    const ids = Object.keys(readSeenById())
    expect(ids).toHaveLength(200)
    expect(ids).not.toContain('r1')
    expect(ids).toContain('r201')
  })

  it.each(['not json', '[1,2]', 'null', '7'])('reads the stored value %s as no mark', (value) => {
    window.localStorage.setItem(RUNS_SEEN_BY_ID_KEY, value)
    expect(readSeenById()).toEqual({})
  })

  it('drops the entries that are not a number', () => {
    window.localStorage.setItem(RUNS_SEEN_BY_ID_KEY, JSON.stringify({ a: 1, b: 'x', c: null }))
    expect(readSeenById()).toEqual({ a: 1 })
  })

  it('holds the mark in memory while the storage refuses it', () => {
    const refused = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('quota') })
    markRunSeen('a', 10)
    markRunSeen('b', 20)
    expect(readSeenById()).toEqual({ a: 10, b: 20 })
    refused.mockRestore()
    markRunSeen('c', 30)
    expect(JSON.parse(window.localStorage.getItem(RUNS_SEEN_BY_ID_KEY))).toEqual({ a: 10, b: 20, c: 30 })
  })

  it('tells the listeners when another tab changes the marks', () => {
    const listener = vi.fn()
    stops.push(subscribeSeenAt(listener))
    storageEvent(RUNS_SEEN_BY_ID_KEY)
    expect(listener).toHaveBeenCalledTimes(1)
  })

  it('leaves a marked failure out of the unseen count until it fails again', () => {
    const failure = { id: 'a', status: 'failed', ended_at: 10 }
    markRunSeen('a', 10)
    const seen = { at: 0, byId: readSeenById() }
    expect(countUnseenErrors([failure], seen)).toBe(0)
    expect(countUnseenErrors([{ ...failure, ended_at: 11 }], seen)).toBe(1)
  })
})
