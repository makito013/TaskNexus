import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { renderHook, act } from '@testing-library/react'

vi.mock('../../../../services/automationsApi.js', () => ({
  automationsApi: { fetchRuns: vi.fn(), cancelRun: vi.fn(), retryNow: vi.fn(), switchAgent: vi.fn(), ackRun: vi.fn() },
}))
const { automationsApi } = await import('../../../../services/automationsApi.js')
const { useRuns, RUNS_POLL_MS } = await import('./useRuns.js')

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: false })
  for (const fn of Object.values(automationsApi)) fn.mockReset()
})
afterEach(() => vi.useRealTimers())

describe('QA phase 2 useRuns', () => {
  it('reads again after an action even when a poll that started before the action is still in flight', async () => {
    const waiting = { id: 'a', status: 'waiting_retry', queued_at: 1 }
    let releasePoll
    automationsApi.fetchRuns
      .mockResolvedValueOnce({ runs: [waiting], next_before: null })
      .mockImplementationOnce(() => new Promise((resolve) => { releasePoll = resolve }))
      .mockResolvedValue({ runs: [{ ...waiting, status: 'queued' }], next_before: null })
    automationsApi.retryNow.mockResolvedValue({})
    const { result } = renderHook(() => useRuns())
    await act(async () => {})
    await act(async () => { await vi.advanceTimersByTimeAsync(RUNS_POLL_MS) })
    await act(async () => { await result.current.retryNow('a') })
    await act(async () => { releasePoll({ runs: [waiting], next_before: null }) })
    await act(async () => {})
    expect(result.current.runs[0].status).toBe('queued')
  })

  it('rejects with the server error and still reads again after a 409', async () => {
    automationsApi.fetchRuns.mockResolvedValue({ runs: [], next_before: null })
    automationsApi.cancelRun.mockRejectedValue(Object.assign(new Error('x'), { status: 409 }))
    const { result } = renderHook(() => useRuns())
    await act(async () => {})
    await act(async () => { await expect(result.current.cancel('a')).rejects.toMatchObject({ status: 409 }) })
    expect(automationsApi.fetchRuns).toHaveBeenCalledTimes(2)
  })
})
