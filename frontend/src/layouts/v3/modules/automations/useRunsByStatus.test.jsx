import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, renderHook } from '@testing-library/react'

vi.mock('../../../../services/automationsApi.js', () => ({ automationsApi: { fetchRuns: vi.fn() } }))
const { automationsApi } = await import('../../../../services/automationsApi.js')
const { RUNS_BY_STATUS_PAGE, useRunsByStatus } = await import('./useRuns.js')

const run = (id) => ({ id, status: 'skipped', queued_at: 1 })
const flush = async () => { await act(async () => { await Promise.resolve(); await Promise.resolve() }) }
const setVisibility = (state) => Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => state })

beforeEach(() => {
  vi.useFakeTimers()
  setVisibility('visible')
  automationsApi.fetchRuns.mockReset()
})
afterEach(() => {
  vi.useRealTimers()
  setVisibility('visible')
})

describe('useRunsByStatus (the filters "Puladas" and "Em espera" ask the server)', () => {
  it('asks nothing without a status and sits idle', async () => {
    const { result } = renderHook(() => useRunsByStatus({ status: null }))
    await flush()
    expect(automationsApi.fetchRuns).not.toHaveBeenCalled()
    expect(result.current.state).toBe('idle')
  })

  it('asks for the status with the page size and the automation, and shows what the server answered', async () => {
    automationsApi.fetchRuns.mockResolvedValue({ runs: [run('a')], next_before: null })
    const { result } = renderHook(() => useRunsByStatus({ status: 'skipped', automationId: '9' }))
    expect(result.current.state).toBe('loading')
    await flush()
    expect(automationsApi.fetchRuns).toHaveBeenCalledWith({ status: 'skipped', automationId: '9', limit: RUNS_BY_STATUS_PAGE })
    expect(result.current.state).toBe('ready')
    expect(result.current.runs.map((item) => item.id)).toEqual(['a'])
    expect(result.current.full).toBe(false)
  })

  it('sends no automation id when none is chosen', async () => {
    automationsApi.fetchRuns.mockResolvedValue({ runs: [], next_before: null })
    renderHook(() => useRunsByStatus({ status: 'waiting_retry', automationId: null }))
    await flush()
    expect(automationsApi.fetchRuns).toHaveBeenCalledWith({ status: 'waiting_retry', automationId: undefined, limit: RUNS_BY_STATUS_PAGE })
  })

  it('says the answer filled the page (older ones exist)', async () => {
    automationsApi.fetchRuns.mockResolvedValue({ runs: Array.from({ length: RUNS_BY_STATUS_PAGE }, (_, index) => run(`r${index}`)), next_before: 'x' })
    const { result } = renderHook(() => useRunsByStatus({ status: 'skipped' }))
    await flush()
    expect(result.current.full).toBe(true)
  })

  it('a failed first read fails the filter; it can be retried', async () => {
    automationsApi.fetchRuns.mockRejectedValueOnce(new Error('down'))
    const { result } = renderHook(() => useRunsByStatus({ status: 'skipped' }))
    await flush()
    expect(result.current.state).toBe('failed')
    automationsApi.fetchRuns.mockResolvedValue({ runs: [run('a')], next_before: null })
    await act(async () => { result.current.refetch() })
    await flush()
    expect(result.current.state).toBe('ready')
  })

  it('a failed poll after a good read keeps the list on screen', async () => {
    automationsApi.fetchRuns.mockResolvedValueOnce({ runs: [run('a')], next_before: null })
    const { result } = renderHook(() => useRunsByStatus({ status: 'skipped' }))
    await flush()
    automationsApi.fetchRuns.mockRejectedValue(new Error('down'))
    await act(async () => { vi.advanceTimersByTime(3000) })
    await flush()
    expect(result.current.state).toBe('ready')
    expect(result.current.runs).toHaveLength(1)
  })

  it('does not poll while the tab is hidden', async () => {
    automationsApi.fetchRuns.mockResolvedValue({ runs: [], next_before: null })
    renderHook(() => useRunsByStatus({ status: 'skipped' }))
    await flush()
    setVisibility('hidden')
    await act(async () => { vi.advanceTimersByTime(30000) })
    expect(automationsApi.fetchRuns).toHaveBeenCalledTimes(1)
  })

  it('drops an answer that comes back after the status changed', async () => {
    let resolveSkipped
    automationsApi.fetchRuns.mockImplementation(({ status }) => (status === 'skipped'
      ? new Promise((resolve) => { resolveSkipped = resolve })
      : Promise.resolve({ runs: [{ ...run('w'), status: 'waiting_retry' }], next_before: null })))
    const { result, rerender } = renderHook(({ status }) => useRunsByStatus({ status }), { initialProps: { status: 'skipped' } })
    rerender({ status: 'waiting_retry' })
    await flush()
    expect(result.current.runs.map((item) => item.id)).toEqual(['w'])
    await act(async () => { resolveSkipped({ runs: [run('late')], next_before: null }) })
    expect(result.current.runs.map((item) => item.id)).toEqual(['w'])
  })

  it('goes back to idle and empty when the filter is left', async () => {
    automationsApi.fetchRuns.mockResolvedValue({ runs: [run('a')], next_before: null })
    const { result, rerender } = renderHook(({ status }) => useRunsByStatus({ status }), { initialProps: { status: 'skipped' } })
    await flush()
    rerender({ status: null })
    await flush()
    expect(result.current).toMatchObject({ state: 'idle', runs: [] })
  })
})
