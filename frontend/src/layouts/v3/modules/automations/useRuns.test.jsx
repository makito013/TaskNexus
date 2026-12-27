import { StrictMode } from 'react'
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { renderHook, act, waitFor } from '@testing-library/react'

vi.mock('../../../../services/automationsApi.js', () => ({
  automationsApi: { fetchRuns: vi.fn(), cancelRun: vi.fn(), retryNow: vi.fn(), switchAgent: vi.fn(), ackRun: vi.fn(), triageRun: vi.fn(), untriageRun: vi.fn() },
}))
const { automationsApi } = await import('../../../../services/automationsApi.js')
const { useRuns, RUNS_POLL_MS } = await import('./useRuns.js')
const { readSeenById } = await import('./runsSeen.js')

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
  automationsApi.triageRun.mockReset()
  automationsApi.untriageRun.mockReset()
  window.localStorage.clear()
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
    expect(automationsApi.fetchRuns).toHaveBeenCalledWith({ limit: 50, summary: 1 })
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

  it('arrives under StrictMode too, which mounts the hook twice', async () => {
    automationsApi.fetchRuns.mockResolvedValue({ runs: [run('a')], next_before: null })
    const { result } = renderHook(() => useRuns(), { wrapper: StrictMode })
    await act(async () => {})
    expect(result.current.status).toBe('ready')
  })

  it('exposes the counts of the server, null until they arrive', async () => {
    const summary = { attention: 3, attention_capped: false, active: 2 }
    automationsApi.fetchRuns.mockResolvedValue({ runs: [run('a')], next_before: null, summary })
    const { result } = renderHook(() => useRuns())
    expect(result.current.summary).toBeNull()
    await act(async () => {})
    expect(result.current.summary).toEqual(summary)
  })

  it('triage and untriage call the api once and answer the run with the summary read afterwards', async () => {
    const counts = (attention) => ({ attention, attention_capped: false, active: 0 })
    automationsApi.fetchRuns.mockResolvedValueOnce({ runs: [], next_before: null, summary: counts(2) })
    const { result } = renderHook(() => useRuns())
    await act(async () => {})
    automationsApi.triageRun.mockResolvedValue({ id: 'a', triage: 'done' })
    automationsApi.fetchRuns.mockResolvedValue({ runs: [], next_before: null, summary: counts(1) })
    let answer
    await act(async () => { answer = await result.current.triage('a', 'done') })
    expect(automationsApi.triageRun).toHaveBeenCalledTimes(1)
    expect(automationsApi.triageRun).toHaveBeenCalledWith('a', 'done')
    expect(answer.run).toEqual({ id: 'a', triage: 'done' })
    expect(await answer.summary).toEqual(counts(1))
    expect(result.current.summary.attention).toBe(1)
    automationsApi.untriageRun.mockResolvedValue({ id: 'a', triage: null })
    await act(async () => { await result.current.untriage('a') })
    expect(automationsApi.untriageRun).toHaveBeenCalledWith('a')
    expect(automationsApi.fetchRuns).toHaveBeenCalledTimes(3)
  })

  it('an undo waits for the triage of the same run that is still out, and not for one of another run', async () => {
    automationsApi.fetchRuns.mockResolvedValue({ runs: [], next_before: null })
    const { result } = renderHook(() => useRuns())
    await act(async () => {})
    let release
    const order = []
    automationsApi.triageRun.mockImplementation((id) => { order.push(`POST ${id}`); return id === 'a' ? new Promise((resolve) => { release = resolve }) : Promise.resolve({ id }) })
    automationsApi.untriageRun.mockImplementation(async (id) => { order.push(`DELETE ${id}`); return { id, triage: null } })
    await act(async () => { result.current.triage('a', 'done'); result.current.untriage('a'); result.current.triage('b', 'error') })
    expect(order).toEqual(['POST a', 'POST b'])
    await act(async () => { release({ id: 'a', triage: 'done' }) })
    expect(order).toEqual(['POST a', 'POST b', 'DELETE a'])
  })

  it('an undo still goes out when the triage before it failed', async () => {
    automationsApi.fetchRuns.mockResolvedValue({ runs: [], next_before: null })
    const { result } = renderHook(() => useRuns())
    await act(async () => {})
    automationsApi.triageRun.mockRejectedValue(new TypeError('Failed to fetch'))
    automationsApi.untriageRun.mockResolvedValue({ id: 'a', triage: null })
    await act(async () => {
      const failed = expect(result.current.triage('a', 'done')).rejects.toThrow('Failed to fetch')
      await result.current.untriage('a')
      await failed
    })
    expect(automationsApi.untriageRun).toHaveBeenCalledTimes(1)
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

  it('marks a failed run as seen once the server took the ack, before the read that follows', async () => {
    let answer
    automationsApi.ackRun.mockReturnValue(new Promise((resolve) => { answer = resolve }))
    const marksAtRead = []
    automationsApi.fetchRuns.mockImplementation(async () => {
      marksAtRead.push(readSeenById())
      return { runs: [], next_before: null }
    })
    const { result } = renderHook(() => useRuns())
    await act(async () => {})
    let done
    act(() => { done = result.current.ack('a', 50) })
    expect(readSeenById()).toEqual({})
    await act(async () => {
      answer(null)
      await done
    })
    expect(marksAtRead).toEqual([{}, { a: 50 }])
  })

  it('marks nothing when the ack fails', async () => {
    automationsApi.fetchRuns.mockResolvedValue({ runs: [], next_before: null })
    automationsApi.ackRun.mockRejectedValue(new TypeError('Failed to fetch'))
    const { result } = renderHook(() => useRuns())
    await act(async () => {})
    await act(async () => { await expect(result.current.ack('a', 50)).rejects.toThrow('Failed to fetch') })
    expect(readSeenById()).toEqual({})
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
