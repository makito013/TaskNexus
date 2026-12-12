import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { renderHook, act, waitFor } from '@testing-library/react'

vi.mock('../../../../services/automationsApi.js', () => ({
  automationsApi: { fetchRuns: vi.fn(), cancelRun: vi.fn(), retryNow: vi.fn(), switchAgent: vi.fn(), ackRun: vi.fn() },
}))
const { automationsApi } = await import('../../../../services/automationsApi.js')
const { useRuns, RUNS_POLL_MS } = await import('./useRuns.js')

const run = (id, extra = {}) => ({ id, status: 'running', queued_at: 1, ...extra })

function setVisibility(state) {
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => state })
}

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: false })
  setVisibility('visible')
  automationsApi.fetchRuns.mockReset()
  automationsApi.cancelRun.mockReset()
  automationsApi.retryNow.mockReset()
  automationsApi.switchAgent.mockReset()
  automationsApi.ackRun.mockReset()
})
afterEach(() => {
  vi.useRealTimers()
  setVisibility('visible')
})

describe('useRuns', () => {
  it('reads the newest page at once and again every 3 s while the tab is visible', async () => {
    automationsApi.fetchRuns.mockResolvedValue({ runs: [run('a')], next_before: null })
    const { result } = renderHook(() => useRuns())
    await act(async () => {})
    expect(result.current.status).toBe('ready')
    expect(result.current.runs.map((item) => item.id)).toEqual(['a'])
    expect(automationsApi.fetchRuns).toHaveBeenCalledTimes(1)
    expect(automationsApi.fetchRuns).toHaveBeenCalledWith({ limit: 50 })
    await act(async () => { await vi.advanceTimersByTimeAsync(RUNS_POLL_MS) })
    expect(automationsApi.fetchRuns).toHaveBeenCalledTimes(2)
    await act(async () => { await vi.advanceTimersByTimeAsync(RUNS_POLL_MS * 2) })
    expect(automationsApi.fetchRuns).toHaveBeenCalledTimes(4)
  })

  it('does not poll while the tab is hidden, and reads at once when it comes back', async () => {
    automationsApi.fetchRuns.mockResolvedValue({ runs: [], next_before: null })
    renderHook(() => useRuns())
    await act(async () => {})
    setVisibility('hidden')
    await act(async () => { await vi.advanceTimersByTimeAsync(RUNS_POLL_MS * 5) })
    expect(automationsApi.fetchRuns).toHaveBeenCalledTimes(1)
    setVisibility('visible')
    await act(async () => { document.dispatchEvent(new Event('visibilitychange')) })
    expect(automationsApi.fetchRuns).toHaveBeenCalledTimes(2)
  })

  it('stops polling on unmount', async () => {
    automationsApi.fetchRuns.mockResolvedValue({ runs: [], next_before: null })
    const { unmount } = renderHook(() => useRuns())
    await act(async () => {})
    unmount()
    await act(async () => { await vi.advanceTimersByTimeAsync(RUNS_POLL_MS * 3) })
    expect(automationsApi.fetchRuns).toHaveBeenCalledTimes(1)
  })

  it('does not start a read while another is out', async () => {
    let release
    automationsApi.fetchRuns.mockReturnValue(new Promise((resolve) => { release = resolve }))
    renderHook(() => useRuns())
    await act(async () => { await vi.advanceTimersByTimeAsync(RUNS_POLL_MS * 3) })
    expect(automationsApi.fetchRuns).toHaveBeenCalledTimes(1)
    await act(async () => { release({ runs: [], next_before: null }) })
  })

  it('fails the screen only on the first read; a later failure keeps the runs and tells the error', async () => {
    automationsApi.fetchRuns.mockResolvedValueOnce({ runs: [run('a')], next_before: null })
    const { result } = renderHook(() => useRuns())
    await act(async () => {})
    automationsApi.fetchRuns.mockRejectedValueOnce(new Error('offline'))
    await act(async () => { await vi.advanceTimersByTimeAsync(RUNS_POLL_MS) })
    expect(result.current.status).toBe('ready')
    expect(result.current.runs).toHaveLength(1)
    expect(result.current.error).toBeTruthy()
  })

  it('a first read that fails is "failed" and "Tentar de novo" reads again', async () => {
    automationsApi.fetchRuns.mockRejectedValueOnce(new Error('offline'))
    const { result } = renderHook(() => useRuns())
    await act(async () => {})
    expect(result.current.status).toBe('failed')
    automationsApi.fetchRuns.mockResolvedValue({ runs: [run('b')], next_before: null })
    await act(async () => { await result.current.refetch() })
    expect(result.current.status).toBe('ready')
    expect(result.current.runs[0].id).toBe('b')
  })

  it('loads older pages by the cursor and keeps them across the polling', async () => {
    automationsApi.fetchRuns.mockResolvedValueOnce({ runs: [run('a')], next_before: 5 })
    const { result } = renderHook(() => useRuns())
    await act(async () => {})
    expect(result.current.hasMore).toBe(true)
    automationsApi.fetchRuns.mockResolvedValueOnce({ runs: [run('old')], next_before: null })
    await act(async () => { await result.current.loadMore() })
    expect(automationsApi.fetchRuns).toHaveBeenLastCalledWith({ limit: 50, before: 5 })
    expect(result.current.runs.map((item) => item.id)).toEqual(['a', 'old'])
    expect(result.current.hasMore).toBe(false)
    automationsApi.fetchRuns.mockResolvedValue({ runs: [run('a', { status: 'succeeded' })], next_before: 5 })
    await act(async () => { await vi.advanceTimersByTimeAsync(RUNS_POLL_MS) })
    expect(result.current.runs.map((item) => item.id)).toEqual(['a', 'old'])
    expect(result.current.runs[0].status).toBe('succeeded')
    expect(result.current.hasMore).toBe(false)
  })

  it('cancel asks the server and reads again', async () => {
    automationsApi.fetchRuns.mockResolvedValue({ runs: [run('a')], next_before: null })
    automationsApi.cancelRun.mockResolvedValue({ status: 'running' })
    const { result } = renderHook(() => useRuns())
    await act(async () => {})
    await act(async () => { await result.current.cancel('a') })
    expect(automationsApi.cancelRun).toHaveBeenCalledWith('a')
    expect(automationsApi.fetchRuns).toHaveBeenCalledTimes(2)
  })

  it('actions call api and refresh', async () => {
    automationsApi.fetchRuns.mockResolvedValue({ runs: [run('a', { status: 'waiting_retry' })], next_before: null })
    automationsApi.retryNow.mockResolvedValue({ id: 'a', status: 'queued' })
    automationsApi.switchAgent.mockResolvedValue({ id: 'a' })
    automationsApi.ackRun.mockResolvedValue(null)
    const { result } = renderHook(() => useRuns())
    await act(async () => {})
    const calls = () => automationsApi.fetchRuns.mock.calls.length
    let before = calls()
    await act(async () => { await result.current.retryNow('a') })
    expect(automationsApi.retryNow).toHaveBeenCalledWith('a')
    expect(calls()).toBe(before + 1)
    before = calls()
    await act(async () => { await result.current.switchAgent('a', 'claude-podesubir') })
    expect(automationsApi.switchAgent).toHaveBeenCalledWith('a', 'claude-podesubir')
    expect(calls()).toBe(before + 1)
    before = calls()
    await act(async () => { await result.current.ack('a') })
    expect(automationsApi.ackRun).toHaveBeenCalledWith('a')
    expect(calls()).toBe(before + 1)
  })

  it('reads the list again after a 409 and still rejects with the error', async () => {
    automationsApi.fetchRuns.mockResolvedValue({ runs: [run('a', { status: 'waiting_retry' })], next_before: null })
    const conflict = Object.assign(new Error('conflict'), { status: 409, code: 'run_not_waiting' })
    automationsApi.retryNow.mockRejectedValue(conflict)
    const { result } = renderHook(() => useRuns())
    await act(async () => {})
    const before = automationsApi.fetchRuns.mock.calls.length
    await act(async () => { await expect(result.current.retryNow('a')).rejects.toBe(conflict) })
    expect(automationsApi.fetchRuns.mock.calls.length).toBe(before + 1)
  })

  it('does not read again after a failure that is not a conflict', async () => {
    automationsApi.fetchRuns.mockResolvedValue({ runs: [], next_before: null })
    automationsApi.ackRun.mockRejectedValue(new TypeError('Failed to fetch'))
    const { result } = renderHook(() => useRuns())
    await act(async () => {})
    const before = automationsApi.fetchRuns.mock.calls.length
    await act(async () => { await expect(result.current.ack('a')).rejects.toThrow('Failed to fetch') })
    expect(automationsApi.fetchRuns.mock.calls.length).toBe(before)
  })
})
