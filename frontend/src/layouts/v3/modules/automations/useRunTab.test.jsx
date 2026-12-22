import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, renderHook } from '@testing-library/react'

vi.mock('../../../../services/automationsApi.js', () => ({ automationsApi: { fetchRuns: vi.fn(), fetchRun: vi.fn() } }))
const { automationsApi } = await import('../../../../services/automationsApi.js')
const { RUNS_POLL_MS, useRunById, useRunTab } = await import('./useRuns.js')

const setVisibility = (state) => Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => state })
const flush = () => act(async () => {})
const poll = () => act(async () => { await vi.advanceTimersByTimeAsync(RUNS_POLL_MS) })
const deferred = () => {
  let resolve
  let reject
  const promise = new Promise((yes, no) => { resolve = yes; reject = no })
  return { promise, resolve, reject }
}

const failed = (id, sortAt, extra = {}) => ({ id, status: 'failed', triage: null, attention_at: null, sort_at: sortAt, ...extra })
const warned = (id, extra = {}) => ({ id, status: 'succeeded_with_warnings', triage: null, attention_at: null, ...extra })
// A page of the history as the server answers it: the cursor is its last row.
const page = (runs, more = false) => ({ runs, next_before: more ? runs.at(-1).sort_at : null, next_before_id: more ? runs.at(-1).id : null })
const idsOf = (result) => result.current.runs.map((run) => run.id)
const mount = (props) => renderHook((next) => useRunTab(next), { initialProps: props })

beforeEach(() => {
  vi.useFakeTimers()
  setVisibility('visible')
  automationsApi.fetchRuns.mockReset()
  automationsApi.fetchRun.mockReset()
})
afterEach(() => {
  vi.useRealTimers()
  setVisibility('visible')
})

describe('useRunTab: reading', () => {
  it.each([['active', 200], ['attention', 200], ['errors', 50], ['done', 50]])('asks the server for the tab %s with its limit (%i)', async (view, limit) => {
    automationsApi.fetchRuns.mockResolvedValue(page([]))
    const { result } = mount({ view, automationId: '9' })
    expect(result.current.state).toBe('loading')
    await flush()
    expect(automationsApi.fetchRuns).toHaveBeenCalledWith({ view, automationId: '9', limit })
    expect(result.current.state).toBe('ready')
  })

  it('reads nothing without a view', async () => {
    const { result } = mount({ view: null })
    await poll()
    expect(automationsApi.fetchRuns).not.toHaveBeenCalled()
    expect(result.current.state).toBe('idle')
  })

  it('polls while the document is visible, and at once when it comes back', async () => {
    automationsApi.fetchRuns.mockResolvedValue(page([]))
    mount({ view: 'active' })
    await flush()
    await poll()
    expect(automationsApi.fetchRuns).toHaveBeenCalledTimes(2)
    setVisibility('hidden')
    await poll()
    expect(automationsApi.fetchRuns).toHaveBeenCalledTimes(2)
    setVisibility('visible')
    await act(async () => { document.dispatchEvent(new Event('visibilitychange')) })
    expect(automationsApi.fetchRuns).toHaveBeenCalledTimes(3)
  })

  it('a failed first read fails the tab and can be tried again; a failed poll keeps the list', async () => {
    automationsApi.fetchRuns.mockRejectedValueOnce(new Error('down'))
    const { result } = mount({ view: 'errors' })
    await flush()
    expect(result.current.state).toBe('failed')
    automationsApi.fetchRuns.mockResolvedValueOnce(page([failed('a', 1)]))
    await act(async () => { await result.current.refetch() })
    expect(result.current.state).toBe('ready')
    automationsApi.fetchRuns.mockRejectedValueOnce(new Error('down'))
    await poll()
    expect(result.current.state).toBe('ready')
    expect(result.current.error).toBeTruthy()
    expect(idsOf(result)).toEqual(['a'])
  })

  it('drops a run that does not belong to the tab', async () => {
    automationsApi.fetchRuns.mockResolvedValue(page([failed('a', 2), warned('w')]))
    const { result } = mount({ view: 'errors' })
    await flush()
    expect(idsOf(result)).toEqual(['a'])
  })

  it('drops the late answer of a tab that was left, and shows a known tab at once on the way back', async () => {
    const late = deferred()
    automationsApi.fetchRuns.mockImplementation(({ view }) => (view === 'errors' ? late.promise : Promise.resolve(page([warned('w')]))))
    const { result, rerender } = mount({ view: 'errors' })
    rerender({ view: 'attention' })
    await flush()
    expect(idsOf(result)).toEqual(['w'])
    await act(async () => { late.resolve(page([failed('late', 1)])) })
    expect(idsOf(result)).toEqual(['w'])
    rerender({ view: 'errors' })
    expect(result.current.state).toBe('loading')
    rerender({ view: 'attention' })
    expect(result.current.state).toBe('ready')
    expect(idsOf(result)).toEqual(['w'])
  })

  it('the queues are replaced whole, and say when the server has more', async () => {
    automationsApi.fetchRuns.mockResolvedValueOnce({ runs: [warned('a'), warned('b')], next_before: 5, next_before_id: 'b' })
    const { result } = mount({ view: 'attention' })
    await flush()
    expect(result.current.truncated).toBe(true)
    expect(result.current.hasMore).toBe(false)
    automationsApi.fetchRuns.mockResolvedValue(page([warned('b')]))
    await poll()
    expect(idsOf(result)).toEqual(['b'])
    expect(result.current.truncated).toBe(false)
  })
})

describe('useRunTab: older pages', () => {
  const open = async () => {
    automationsApi.fetchRuns.mockResolvedValueOnce(page([failed('d', 40), failed('c', 30)], true))
    const view = mount({ view: 'errors', automationId: '9' })
    await flush()
    return view
  }

  it('asks with the cursor of the last row, and stops at the end', async () => {
    const { result } = await open()
    expect(result.current.hasMore).toBe(true)
    automationsApi.fetchRuns.mockResolvedValueOnce(page([failed('b', 30), failed('a', 10)]))
    let added
    await act(async () => { added = await result.current.loadMore() })
    expect(automationsApi.fetchRuns).toHaveBeenLastCalledWith({ view: 'errors', automationId: '9', limit: 50, before: 30, beforeId: 'c' })
    expect(added).toEqual(['b', 'a'])
    expect(idsOf(result)).toEqual(['d', 'c', 'b', 'a'])
    expect(result.current).toMatchObject({ hasMore: false, reachedEnd: true })
  })

  it('new runs after "load more": nothing vanishes, repeats, or moves the cursor', async () => {
    const { result } = await open()
    automationsApi.fetchRuns.mockResolvedValueOnce(page([failed('b', 20), failed('a', 10)], true))
    await act(async () => { await result.current.loadMore() })
    automationsApi.fetchRuns.mockResolvedValueOnce(page([failed('e', 50), failed('d', 40)], true))
    await poll()
    expect(idsOf(result)).toEqual(['e', 'd', 'c', 'b', 'a'])
    automationsApi.fetchRuns.mockResolvedValueOnce(page([]))
    await act(async () => { await result.current.loadMore() })
    expect(automationsApi.fetchRuns).toHaveBeenLastCalledWith(expect.objectContaining({ before: 10, beforeId: 'a' }))
  })

  it('new runs before any "load more": the next page starts after the rows kept, not after the fresh page', async () => {
    const { result } = await open()
    automationsApi.fetchRuns.mockResolvedValueOnce(page([failed('e', 50), failed('d', 40)], true))
    await poll()
    expect(idsOf(result)).toEqual(['e', 'd', 'c'])
    automationsApi.fetchRuns.mockResolvedValueOnce(page([failed('b', 20)]))
    await act(async () => { await result.current.loadMore() })
    expect(automationsApi.fetchRuns).toHaveBeenLastCalledWith(expect.objectContaining({ before: 30, beforeId: 'c' }))
    expect(idsOf(result)).toEqual(['e', 'd', 'c', 'b'])
  })

  it('a run that left the tab in another window leaves the first page', async () => {
    const { result } = await open()
    automationsApi.fetchRuns.mockResolvedValueOnce(page([failed('c', 30), failed('b', 20)], true))
    await poll()
    expect(idsOf(result)).toEqual(['c', 'b'])
  })

  it('starts over when more than a page of new runs arrived, instead of hiding the gap', async () => {
    const { result } = await open()
    automationsApi.fetchRuns.mockResolvedValueOnce(page([failed('b', 20), failed('a', 10)]))
    await act(async () => { await result.current.loadMore() })
    automationsApi.fetchRuns.mockResolvedValueOnce(page([failed('z', 90), failed('y', 80)], true))
    await poll()
    expect(idsOf(result)).toEqual(['z', 'y'])
    automationsApi.fetchRuns.mockResolvedValueOnce(page([]))
    await act(async () => { await result.current.loadMore() })
    expect(automationsApi.fetchRuns).toHaveBeenLastCalledWith(expect.objectContaining({ before: 80, beforeId: 'y' }))
  })

  it('starts over too when the only rows in common are old ones that moved to the top', async () => {
    const { result } = await open()
    automationsApi.fetchRuns.mockResolvedValueOnce(page([failed('b', 20), failed('a', 10)], true))
    await act(async () => { await result.current.loadMore() })
    // 'c' and 'a' failed again: they are in the fresh page by their new time, and say nothing about what lies between.
    automationsApi.fetchRuns.mockResolvedValueOnce(page([failed('c', 95), failed('z', 90), failed('a', 85), failed('y', 80)], true))
    await poll()
    expect(idsOf(result)).toEqual(['c', 'z', 'a', 'y'])
    automationsApi.fetchRuns.mockResolvedValueOnce(page([failed('x', 70), failed('d', 40), failed('b', 20)]))
    await act(async () => { await result.current.loadMore() })
    expect(automationsApi.fetchRuns).toHaveBeenLastCalledWith(expect.objectContaining({ before: 80, beforeId: 'y' }))
    expect(idsOf(result)).toEqual(['c', 'z', 'a', 'y', 'x', 'd', 'b'])
  })

  it('keeps the older rows when some moved but another one is still in its place', async () => {
    const { result } = await open()
    automationsApi.fetchRuns.mockResolvedValueOnce(page([failed('b', 20), failed('a', 10)], true))
    await act(async () => { await result.current.loadMore() })
    automationsApi.fetchRuns.mockResolvedValueOnce(page([failed('b', 60), failed('e', 50), failed('d', 40)], true))
    await poll()
    expect(idsOf(result)).toEqual(['b', 'e', 'd', 'c', 'a'])
    automationsApi.fetchRuns.mockResolvedValueOnce(page([]))
    await act(async () => { await result.current.loadMore() })
    expect(automationsApi.fetchRuns).toHaveBeenLastCalledWith(expect.objectContaining({ before: 10, beforeId: 'a' }))
  })

  it('a failure to load more keeps the list and can be tried again', async () => {
    const { result } = await open()
    automationsApi.fetchRuns.mockRejectedValueOnce(new Error('down'))
    let added
    await act(async () => { added = await result.current.loadMore() })
    expect(added).toBeNull()
    expect(result.current.moreError).toBeTruthy()
    expect(idsOf(result)).toEqual(['d', 'c'])
    automationsApi.fetchRuns.mockResolvedValueOnce(page([failed('a', 1)]))
    await act(async () => { await result.current.loadMore() })
    expect(result.current.moreError).toBeNull()
    expect(idsOf(result)).toEqual(['d', 'c', 'a'])
  })
})

describe('useRunTab: deciding on a run', () => {
  const open = async () => {
    automationsApi.fetchRuns.mockResolvedValueOnce(page([warned('a'), warned('b')]))
    const view = mount({ view: 'attention' })
    await flush()
    return view
  }

  it('takes the run out at once, before the server answers', async () => {
    const { result } = await open()
    const answer = deferred()
    act(() => { result.current.decide('a', 'done', () => answer.promise) })
    expect(idsOf(result)).toEqual(['b'])
    automationsApi.fetchRuns.mockResolvedValue(page([warned('b')]))
    await act(async () => { answer.resolve({ run: warned('a', { triage: 'done' }) }) })
    expect(idsOf(result)).toEqual(['b'])
  })

  it('puts it back and rejects when the server refuses', async () => {
    const { result } = await open()
    automationsApi.fetchRuns.mockResolvedValue(page([warned('a'), warned('b')]))
    await act(async () => { await expect(result.current.decide('a', 'done', () => Promise.reject(new Error('down')))).rejects.toThrow('down') })
    expect(idsOf(result)).toEqual(['a', 'b'])
  })

  it('a poll that left before the decision and answers after it does not paint the run back', async () => {
    const { result } = await open()
    const stale = deferred()
    automationsApi.fetchRuns.mockReturnValueOnce(stale.promise)
    await poll()
    const fresh = deferred()
    automationsApi.fetchRuns.mockReturnValueOnce(fresh.promise)
    await act(async () => { await result.current.decide('a', 'done', async () => ({ run: { id: 'a' } })) })
    await act(async () => { stale.resolve(page([warned('a'), warned('b')])) })
    expect(idsOf(result)).toEqual(['b'])
    await act(async () => { fresh.resolve(page([warned('b')])) })
    expect(idsOf(result)).toEqual(['b'])
  })

  it('an undone run does not come back to the list of the history from memory', async () => {
    const first = page([warned('d', { triage: 'error', sort_at: 40 }), failed('c', 30)], true)
    automationsApi.fetchRuns.mockResolvedValueOnce(first)
    const { result } = mount({ view: 'errors' })
    await flush()
    automationsApi.fetchRuns.mockResolvedValueOnce(page([warned('b', { triage: 'error', sort_at: 20 }), failed('a', 10)]))
    await act(async () => { await result.current.loadMore() })
    automationsApi.fetchRuns.mockResolvedValue(first)
    await act(async () => { await result.current.decide('b', null, async () => ({ run: warned('b', { sort_at: 20 }) })) })
    await poll()
    expect(idsOf(result)).toEqual(['d', 'c', 'a'])
  })

  it('decide and undo in a row: the run is on screen until the last answer, whatever the first one says', async () => {
    const { result } = await open()
    const post = deferred()
    const del = deferred()
    act(() => { result.current.decide('a', 'done', () => post.promise) })
    act(() => { result.current.decide('a', null, () => del.promise) })
    expect(idsOf(result)).toEqual(['a', 'b'])
    await act(async () => { post.resolve({ run: warned('a', { triage: 'done' }) }) })
    expect(idsOf(result)).toEqual(['a', 'b'])
    automationsApi.fetchRuns.mockResolvedValue(page([warned('a'), warned('b')]))
    await act(async () => { del.resolve({ run: warned('a') }) })
    expect(idsOf(result)).toEqual(['a', 'b'])
  })
})

describe('useRunById', () => {
  it('is idle without an id, and reads the one it gets', async () => {
    automationsApi.fetchRun.mockResolvedValue(failed('a', 1))
    const { result, rerender } = renderHook(({ id }) => useRunById(id), { initialProps: { id: null } })
    expect(result.current.state).toBe('idle')
    rerender({ id: 'a' })
    expect(result.current.state).toBe('loading')
    await flush()
    expect(result.current).toMatchObject({ state: 'ready', run: { id: 'a' } })
    await poll()
    expect(automationsApi.fetchRun).toHaveBeenCalledTimes(1)
  })

  it('tells a run that does not exist from a read that failed, which can be tried again', async () => {
    automationsApi.fetchRun.mockRejectedValueOnce(Object.assign(new Error('gone'), { status: 404 }))
    const { result, rerender } = renderHook(({ id }) => useRunById(id), { initialProps: { id: 'x' } })
    await flush()
    expect(result.current.state).toBe('missing')
    automationsApi.fetchRun.mockRejectedValueOnce(new TypeError('Failed to fetch'))
    rerender({ id: 'y' })
    await flush()
    expect(result.current.state).toBe('failed')
    automationsApi.fetchRun.mockResolvedValue(failed('y', 1))
    await act(async () => { await result.current.refetch() })
    expect(result.current.state).toBe('ready')
  })

  it('reads an active run again until it ends', async () => {
    automationsApi.fetchRun.mockResolvedValueOnce({ id: 'a', status: 'running' }).mockResolvedValue(failed('a', 1))
    const { result } = renderHook(() => useRunById('a'))
    await flush()
    await poll()
    expect(result.current.run.status).toBe('failed')
    await poll()
    expect(automationsApi.fetchRun).toHaveBeenCalledTimes(2)
  })

  it('takes what an action answered for its own run only', async () => {
    automationsApi.fetchRun.mockResolvedValue(warned('a'))
    const { result } = renderHook(() => useRunById('a'))
    await flush()
    act(() => { result.current.patch('b', { triage: 'done' }) })
    expect(result.current.run.triage).toBeNull()
    act(() => { result.current.patch('a', { triage: 'done' }) })
    expect(result.current.run.triage).toBe('done')
  })
})
