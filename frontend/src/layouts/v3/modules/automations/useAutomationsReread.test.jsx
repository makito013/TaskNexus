import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, renderHook } from '@testing-library/react'

vi.mock('../../../../services/automationsApi.js', () => ({
  automationsApi: { fetchAutomations: vi.fn(), createAutomation: vi.fn(), updateAutomation: vi.fn(), setEnabled: vi.fn(), deleteAutomation: vi.fn(), runNow: vi.fn() },
}))
const { automationsApi } = await import('../../../../services/automationsApi.js')
const { AFTER_FIRE_REREAD_SECONDS, useAutomations } = await import('./useAutomations.js')
const { scheduleAutomation } = await import('./automationsFixtures.js')
const { noteServerNow, resetServerClock } = await import('./serverClock.js')

const T0 = 1797178018
const armed = (id, nextFireAt, extra = {}) => scheduleAutomation('daily', { id, enabled: true, schedule: { next_fire_at: nextFireAt }, ...extra })
const flush = async () => { await act(async () => { await Promise.resolve(); await Promise.resolve() }) }

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(new Date(T0 * 1000))
  Object.values(automationsApi).forEach((fn) => fn.mockReset())
})
afterEach(() => {
  resetServerClock()
  vi.useRealTimers()
})

async function mount(list) {
  automationsApi.fetchAutomations.mockResolvedValue(list)
  const hook = renderHook(() => useAutomations())
  await flush()
  return hook
}

describe('useAutomations: the re-read after an armed fire (C77)', () => {
  it('reads again once, 20 s after the earliest armed fire, not before', async () => {
    await mount([armed(1, T0 + 300), armed(2, T0 + 900)])
    expect(automationsApi.fetchAutomations).toHaveBeenCalledTimes(1)
    await act(async () => { vi.advanceTimersByTime((300 + AFTER_FIRE_REREAD_SECONDS) * 1000 - 1) })
    expect(automationsApi.fetchAutomations).toHaveBeenCalledTimes(1)
    await act(async () => { vi.advanceTimersByTime(2) })
    expect(automationsApi.fetchAutomations).toHaveBeenCalledTimes(2)
  })

  it('does not poll: with the same list after the re-read there is no second timer for an instant already past', async () => {
    await mount([armed(1, T0 + 60)])
    automationsApi.fetchAutomations.mockResolvedValue([armed(1, T0 + 60)])
    await act(async () => { vi.advanceTimersByTime(81 * 1000) })
    await flush()
    const calls = automationsApi.fetchAutomations.mock.calls.length
    await act(async () => { vi.advanceTimersByTime(10 * 60 * 1000) })
    expect(automationsApi.fetchAutomations.mock.calls.length).toBe(calls)
  })

  it('arms the next timer from the list the re-read brought', async () => {
    await mount([armed(1, T0 + 60)])
    automationsApi.fetchAutomations.mockResolvedValue([armed(1, T0 + 3600)])
    await act(async () => { vi.advanceTimersByTime(81 * 1000) })
    await flush()
    expect(automationsApi.fetchAutomations).toHaveBeenCalledTimes(2)
    await act(async () => { vi.advanceTimersByTime(3600 * 1000) })
    expect(automationsApi.fetchAutomations.mock.calls.length).toBeGreaterThanOrEqual(3)
  })

  it('schedules nothing for a due time that is already long past', async () => {
    await mount([armed(1, T0 - 3600)])
    await act(async () => { vi.advanceTimersByTime(24 * 3600 * 1000) })
    expect(automationsApi.fetchAutomations).toHaveBeenCalledTimes(1)
  })

  it('ignores paused, done and problem schedules and the other trigger types', async () => {
    await mount([
      scheduleAutomation('daily', { id: 1, enabled: false, schedule: { state: 'paused', next_fire_at: T0 + 60 } }),
      scheduleAutomation('once', { id: 2, enabled: true, schedule: { state: 'done', next_fire_at: T0 + 60 } }),
      scheduleAutomation('daily', { id: 3, enabled: true, schedule: { state: 'problem', next_fire_at: T0 + 60 } }),
    ])
    await act(async () => { vi.advanceTimersByTime(3600 * 1000) })
    expect(automationsApi.fetchAutomations).toHaveBeenCalledTimes(1)
  })

  it('does not set a timer for an armed schedule without next_fire_at', async () => {
    await mount([armed(1, null)])
    await act(async () => { vi.advanceTimersByTime(3600 * 1000) })
    expect(automationsApi.fetchAutomations).toHaveBeenCalledTimes(1)
  })

  it('counts the wait on the server clock: a device two hours ahead does not fire the re-read early', async () => {
    // The server says it is T0 while the device says T0 + 2 h.
    vi.setSystemTime(new Date((T0 + 7200) * 1000))
    noteServerNow(T0)
    await mount([armed(1, T0 + 600)])
    await act(async () => { vi.advanceTimersByTime(600 * 1000) })
    expect(automationsApi.fetchAutomations).toHaveBeenCalledTimes(1)
    await act(async () => { vi.advanceTimersByTime((AFTER_FIRE_REREAD_SECONDS + 1) * 1000) })
    expect(automationsApi.fetchAutomations).toHaveBeenCalledTimes(2)
  })

  it('an armed fire overdue by more than 20 s does not keep the others from arming the timer', async () => {
    // The server still answers `armed` for up to 120 s after a fire before it calls it overdue.
    await mount([armed(1, T0 - 60), armed(2, T0 + 300)])
    await act(async () => { vi.advanceTimersByTime((300 + AFTER_FIRE_REREAD_SECONDS) * 1000 - 1) })
    expect(automationsApi.fetchAutomations).toHaveBeenCalledTimes(1)
    await act(async () => { vi.advanceTimersByTime(2) })
    expect(automationsApi.fetchAutomations).toHaveBeenCalledTimes(2)
  })

  it('a list that answered before the server clock is measured again once the offset arrives', async () => {
    // The device is two hours ahead; the list comes first, then an answer that carries the server's time.
    vi.setSystemTime(new Date((T0 + 7200) * 1000))
    await mount([armed(1, T0 + 600)])
    await act(async () => { noteServerNow(T0) })
    await act(async () => { vi.advanceTimersByTime(600 * 1000) })
    expect(automationsApi.fetchAutomations).toHaveBeenCalledTimes(1)
    await act(async () => { vi.advanceTimersByTime((AFTER_FIRE_REREAD_SECONDS + 1) * 1000) })
    expect(automationsApi.fetchAutomations).toHaveBeenCalledTimes(2)
  })

  it('splits a wait longer than an hour into hops and still reads at the end', async () => {
    await mount([armed(1, T0 + 5 * 3600)])
    await act(async () => { vi.advanceTimersByTime(3600 * 1000) })
    expect(automationsApi.fetchAutomations).toHaveBeenCalledTimes(1)
    // One hop per hour: each hop re-arms the next from a fresh render, as the real clock would.
    for (let hop = 0; hop < 4; hop += 1) await act(async () => { vi.advanceTimersByTime(3600 * 1000) })
    await act(async () => { vi.advanceTimersByTime(25 * 1000) })
    expect(automationsApi.fetchAutomations.mock.calls.length).toBeGreaterThanOrEqual(2)
  })

  it('reads again when the tab comes back, not when it is hidden', async () => {
    await mount([armed(1, T0 + 99999)])
    const set = (state) => Object.defineProperty(document, 'visibilityState', { value: state, configurable: true })
    set('hidden')
    await act(async () => { document.dispatchEvent(new Event('visibilitychange')) })
    expect(automationsApi.fetchAutomations).toHaveBeenCalledTimes(1)
    set('visible')
    await act(async () => { document.dispatchEvent(new Event('visibilitychange')) })
    expect(automationsApi.fetchAutomations).toHaveBeenCalledTimes(2)
  })

  it('a failed re-read keeps the list that is on screen', async () => {
    const { result } = await mount([armed(1, T0 + 60)])
    automationsApi.fetchAutomations.mockRejectedValue(new Error('down'))
    await act(async () => { vi.advanceTimersByTime(81 * 1000) })
    await flush()
    expect(result.current.status).toBe('ready')
    expect(result.current.automations).toHaveLength(1)
  })

  it('stops the timer and the listener on unmount', async () => {
    const { unmount } = await mount([armed(1, T0 + 60)])
    unmount()
    await act(async () => { vi.advanceTimersByTime(3600 * 1000) })
    document.dispatchEvent(new Event('visibilitychange'))
    expect(automationsApi.fetchAutomations).toHaveBeenCalledTimes(1)
  })
})
