import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { renderHook, cleanup, act } from '@testing-library/react'
import { automationsApi } from '../../../../services/automationsApi.js'
import { POLL_INTERVAL_MS } from '../../sessions/sessionsPoll.js'
import { run } from './automationsFixtures.js'
import { useAttentionRuns } from './useAttentionRuns.js'

const head = (runs, attention) => ({ runs, next_before: null, ...(attention === undefined ? {} : { summary: { attention } }) })
const failed = run({ id: 'f', status: 'failed', ended_at: 5 })
const warned = run({ id: 'w', status: 'succeeded_with_warnings' })

const settle = () => act(() => vi.advanceTimersByTimeAsync(0))
const nextTick = () => act(() => vi.advanceTimersByTimeAsync(POLL_INTERVAL_MS))
let hidden = false

beforeEach(() => {
  vi.useFakeTimers()
  hidden = false
  vi.spyOn(document, 'hidden', 'get').mockImplementation(() => hidden)
  vi.spyOn(automationsApi, 'fetchRuns').mockResolvedValue(head([failed], 0))
})

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.useRealTimers()
})

describe('useAttentionRuns', () => {
  it('reads the newest runs, and again every 7 s', async () => {
    const { result } = renderHook(() => useAttentionRuns())
    expect(result.current).toEqual({ status: 'loading', runs: [] })
    await settle()
    expect(result.current).toEqual({ status: 'ready', runs: [failed] })
    expect(automationsApi.fetchRuns).toHaveBeenCalledWith({ limit: 50, summary: 1 })
    await nextTick()
    expect(automationsApi.fetchRuns).toHaveBeenCalledTimes(2)
  })

  it('reads the queue of attention only when the summary counts more than the newest runs hold', async () => {
    const newer = { ...warned, warnings: ['newer'] }
    automationsApi.fetchRuns.mockImplementation(async ({ view }) => (view ? head([newer, run({ id: 'old' })]) : head([failed, warned], 2)))
    const { result } = renderHook(() => useAttentionRuns())
    await settle()
    expect(automationsApi.fetchRuns).toHaveBeenLastCalledWith({ view: 'attention', limit: 200 })
    expect(result.current.runs.map((item) => item.id)).toEqual(['f', 'w', 'old'])
    expect(result.current.runs[1]).toBe(newer)
  })

  it.each([['counted by the summary', 1], ['with no summary', undefined]])('reads once when what waits is %s', async (_label, attention) => {
    automationsApi.fetchRuns.mockResolvedValue(head([warned], attention))
    const { result } = renderHook(() => useAttentionRuns())
    await settle()
    expect(result.current.status).toBe('ready')
    expect(automationsApi.fetchRuns).toHaveBeenCalledTimes(1)
  })

  it('keeps the last good runs when a read fails, and says so', async () => {
    const { result } = renderHook(() => useAttentionRuns())
    await settle()
    automationsApi.fetchRuns.mockRejectedValue(new Error('down'))
    await nextTick()
    expect(result.current).toEqual({ status: 'failed', runs: [failed] })
    automationsApi.fetchRuns.mockResolvedValue({ nothing: true })
    await nextTick()
    expect(result.current).toEqual({ status: 'failed', runs: [failed] })
  })

  it('applies nothing of a cycle whose second read fails', async () => {
    const { result } = renderHook(() => useAttentionRuns())
    await settle()
    automationsApi.fetchRuns.mockImplementation(async ({ view }) => {
      if (view) throw new Error('down')
      return head([warned], 9)
    })
    await nextTick()
    expect(result.current).toEqual({ status: 'failed', runs: [failed] })
  })

  it('tells a first failure apart from an empty answer', async () => {
    automationsApi.fetchRuns.mockRejectedValue(new Error('down'))
    const { result } = renderHook(() => useAttentionRuns())
    await settle()
    expect(result.current).toEqual({ status: 'failed', runs: [] })
  })

  it('does not read while the tab is hidden', async () => {
    hidden = true
    const { result } = renderHook(() => useAttentionRuns())
    await nextTick()
    expect(automationsApi.fetchRuns).not.toHaveBeenCalled()
    expect(result.current.status).toBe('loading')
    hidden = false
    await act(async () => {
      document.dispatchEvent(new Event('visibilitychange'))
      await vi.advanceTimersByTimeAsync(0)
    })
    expect(result.current.status).toBe('ready')
  })

  it('stops reading after the unmount', async () => {
    const { unmount } = renderHook(() => useAttentionRuns())
    await settle()
    unmount()
    await nextTick()
    expect(automationsApi.fetchRuns).toHaveBeenCalledTimes(1)
  })
})

describe('useAttentionRuns, old paused runs (card 465)', () => {
  it('reads the active runs when the summary counts more than the newest runs hold', async () => {
    const old = run({ id: 'p', status: 'waiting_answers' })
    automationsApi.fetchRuns.mockImplementation(async ({ view }) => (view === 'active' ? head([old]) : { ...head([failed]), summary: { attention: 0, active: 1 } }))
    const { result } = renderHook(() => useAttentionRuns())
    await settle()
    expect(automationsApi.fetchRuns).toHaveBeenLastCalledWith({ view: 'active', limit: 200 })
    expect(result.current.runs.map((item) => item.id)).toEqual(['f', 'p'])
  })
})
