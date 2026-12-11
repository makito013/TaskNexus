import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { renderHook, act } from '@testing-library/react'

vi.mock('../../../../services/automationsApi.js', () => ({
  automationsApi: { fetchCardOptions: vi.fn() },
}))
const { automationsApi } = await import('../../../../services/automationsApi.js')
const { useCardOptions, CARD_SEARCH_DEBOUNCE_MS } = await import('./useCardOptions.js')

beforeEach(() => {
  vi.useFakeTimers()
  automationsApi.fetchCardOptions.mockReset()
  automationsApi.fetchCardOptions.mockResolvedValue([{ id: 1, title: 'A', column: 'Todo' }])
})
afterEach(() => vi.useRealTimers())

describe('useCardOptions', () => {
  it('does nothing while disabled', async () => {
    renderHook(() => useCardOptions({ query: '', enabled: false }))
    await act(async () => { await vi.advanceTimersByTimeAsync(1000) })
    expect(automationsApi.fetchCardOptions).not.toHaveBeenCalled()
  })

  it('without text asks for the 10 most recent, always with a limit', async () => {
    const { result } = renderHook(() => useCardOptions({ query: '', enabled: true }))
    await act(async () => { await vi.advanceTimersByTimeAsync(0) })
    expect(automationsApi.fetchCardOptions).toHaveBeenCalledTimes(1)
    expect(automationsApi.fetchCardOptions.mock.calls[0][0]).toEqual({ q: '', limit: 10 })
    expect(result.current.status).toBe('ready')
    expect(result.current.options).toHaveLength(1)
  })

  it('waits 250 ms of quiet before searching, then asks for at most 20', async () => {
    const { rerender } = renderHook(({ query }) => useCardOptions({ query, enabled: true }), { initialProps: { query: '' } })
    await act(async () => { await vi.advanceTimersByTimeAsync(0) })
    automationsApi.fetchCardOptions.mockClear()
    rerender({ query: 'lo' })
    await act(async () => { await vi.advanceTimersByTimeAsync(CARD_SEARCH_DEBOUNCE_MS - 50) })
    rerender({ query: 'log' })
    await act(async () => { await vi.advanceTimersByTimeAsync(CARD_SEARCH_DEBOUNCE_MS - 50) })
    expect(automationsApi.fetchCardOptions).not.toHaveBeenCalled()
    await act(async () => { await vi.advanceTimersByTimeAsync(60) })
    expect(automationsApi.fetchCardOptions).toHaveBeenCalledTimes(1)
    expect(automationsApi.fetchCardOptions.mock.calls[0][0]).toEqual({ q: 'log', limit: 20 })
  })

  it('aborts the request of the text that was replaced and drops its answer', async () => {
    let signalOfFirst
    automationsApi.fetchCardOptions.mockImplementationOnce((_args, { signal }) => {
      signalOfFirst = signal
      return new Promise(() => {})
    })
    const { rerender } = renderHook(({ query }) => useCardOptions({ query, enabled: true }), { initialProps: { query: '' } })
    await act(async () => { await vi.advanceTimersByTimeAsync(0) })
    rerender({ query: 'x' })
    expect(signalOfFirst.aborted).toBe(true)
  })

  it('a failure is "failed" and retry asks again', async () => {
    automationsApi.fetchCardOptions.mockRejectedValueOnce(new Error('offline'))
    const { result } = renderHook(() => useCardOptions({ query: '', enabled: true }))
    await act(async () => { await vi.advanceTimersByTimeAsync(0) })
    expect(result.current.status).toBe('failed')
    act(() => { result.current.retry() })
    await act(async () => { await vi.advanceTimersByTimeAsync(300) })
    expect(result.current.status).toBe('ready')
  })
})
