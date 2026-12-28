import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest'
import { renderHook, waitFor, act } from '@testing-library/react'
import { monitorApi } from '../../../../services/monitorApi.js'
import { ACTIVITY_POLL_MS, useActivity } from './useActivity.js'
import { resetMonitorPrefsMemoryForTests } from './monitorPrefs.js'
import { panelKey, panelOf, rowKey, rowState } from './activityModel.js'

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

beforeEach(() => {
  window.localStorage.clear()
  resetMonitorPrefsMemoryForTests()
})

describe('useActivity (read only)', () => {
  it('reads the source, then again every 3 s while the tab is visible', async () => {
    vi.useFakeTimers()
    const fetch = vi.spyOn(monitorApi, 'fetchActivity').mockResolvedValue({ rows: [{ id: 'r1' }] })
    const { result } = renderHook(() => useActivity({ source: 'project', workspaceKey: 'Pessoal' }))
    await act(async () => {})
    expect(result.current.status).toBe('ready')
    expect(result.current.rows).toEqual([{ id: 'r1' }])
    expect(fetch).toHaveBeenCalledWith({ source: 'project', workspaceKey: 'Pessoal' })
    await act(async () => {
      vi.advanceTimersByTime(ACTIVITY_POLL_MS)
    })
    expect(fetch).toHaveBeenCalledTimes(2)
  })

  it('pauses while the tab is hidden and reads once when it comes back', async () => {
    vi.useFakeTimers()
    const fetch = vi.spyOn(monitorApi, 'fetchActivity').mockResolvedValue({ rows: [] })
    const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden')
    renderHook(() => useActivity({ source: 'automations' }))
    await act(async () => {})
    await act(async () => {
      vi.advanceTimersByTime(ACTIVITY_POLL_MS * 3)
    })
    expect(fetch).toHaveBeenCalledTimes(1)
    visibility.mockReturnValue('visible')
    await act(async () => {
      document.dispatchEvent(new Event('visibilitychange'))
    })
    expect(fetch).toHaveBeenCalledTimes(2)
  })

  it('a failed poll after a good one keeps the rows on screen', async () => {
    vi.useFakeTimers()
    vi.spyOn(monitorApi, 'fetchActivity').mockResolvedValueOnce({ rows: [{ id: 'r1' }] }).mockRejectedValue(new Error('down'))
    const { result } = renderHook(() => useActivity({ source: 'automations' }))
    await act(async () => {})
    await act(async () => {
      vi.advanceTimersByTime(ACTIVITY_POLL_MS)
    })
    expect(result.current.status).toBe('ready')
    expect(result.current.rows).toEqual([{ id: 'r1' }])
    expect(result.current.error).toBeInstanceOf(Error)
  })

  it('a first read that fails is a failed queue', async () => {
    vi.spyOn(monitorApi, 'fetchActivity').mockRejectedValue(new Error('down'))
    const { result } = renderHook(() => useActivity({ source: 'automations' }))
    await waitFor(() => expect(result.current.status).toBe('failed'))
  })
})

describe('useActivity of the Dashboard', () => {
  const body = (rows) => ({ rows, grids: [{ id: 'a', panel_keys: rows.map((row) => row.id), overflow_keys: [] }], generated_at: 1 })

  it('hands the grids of the read with its rows', async () => {
    vi.spyOn(monitorApi, 'fetchActivity').mockResolvedValue(body([{ id: 'c1' }]))
    const { result } = renderHook(() => useActivity({ source: 'dashboard' }))
    await waitFor(() => expect(result.current.status).toBe('ready'))
    expect(result.current.grids).toEqual([{ id: 'a', panel_keys: ['c1'], overflow_keys: [] }])
  })

  it('reload() starts a new read while one is in flight and drops the old answer', async () => {
    const answers = []
    const read = vi.spyOn(monitorApi, 'fetchActivity').mockImplementation(() => new Promise((resolve) => answers.push(resolve)))
    const { result } = renderHook(() => useActivity({ source: 'dashboard' }))
    act(() => { result.current.refetch() })
    expect(read).toHaveBeenCalledTimes(1)
    act(() => { result.current.reload() })
    expect(read).toHaveBeenCalledTimes(2)
    await act(async () => answers[1](body([{ id: 'new' }])))
    await act(async () => answers[0](body([{ id: 'old' }])))
    expect(result.current.rows).toEqual([{ id: 'new' }])
  })

  it('reads nothing while disabled', () => {
    const read = vi.spyOn(monitorApi, 'fetchActivity')
    renderHook(() => useActivity({ source: 'dashboard', enabled: false }))
    expect(read).not.toHaveBeenCalled()
  })
})

describe('activityModel: manual terminals of the Dashboard', () => {
  const process = { kind: 'process', id: 't1', status: 'running', panel: null, refs: { pty_session_key: 't1' } }

  it('pins a process row as a process panel, whose key is its terminal', () => {
    expect(panelOf(process)).toEqual({ kind: 'process', ref: { pty_session_key: 't1' } })
    expect(panelKey(panelOf(process))).toBe('t1')
    expect(rowKey(process)).toBe('t1')
  })

  it('does not call a stopped process open', () => {
    expect(rowState(process).label).toBe('Aberto')
    expect(rowState({ ...process, status: 'stopped' }).label).toBe('Parado')
  })
})
