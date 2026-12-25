import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest'
import { renderHook, waitFor, act } from '@testing-library/react'
import { monitorApi } from '../../../../services/monitorApi.js'
import { ACTIVITY_POLL_MS, useActivity } from './useActivity.js'
import { resetMonitorPrefsMemoryForTests } from './monitorPrefs.js'
import { useMonitorLayout } from './useMonitorLayout.js'
import { isPinnable, panelKey, panelOf, rowKey, rowState } from './activityModel.js'

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

const terminal = (id) => ({ kind: 'terminal', ref: { run_id: id } })
const chat = (id) => ({ kind: 'chat', ref: { run_id: id } })

// The server's answers: the list of grids of a scope and the grid a write returned with the whole list.
const LIMITS = { max_layouts: 8, max_panels: 12, max_terminal_panels: 6, max_name_length: 24 }
const grid = (panels, { id = 'automations', revision = 1 } = {}) => ({
  id, name: 'Grade 1', source: 'automations', workspace_key: null, position: 0, revision, persisted: revision > 0, panels, updated_at: 1,
})
const listOf = (...layouts) => ({ source: 'automations', workspace_key: null, layouts, limits: LIMITS })
const written = (layout) => ({ layout, layouts: [layout] })

beforeEach(() => {
  window.localStorage.clear()
  resetMonitorPrefsMemoryForTests()
})

describe('useMonitorLayout (the one writer of a grid)', () => {
  it('reads the grids of its source and scope', async () => {
    const read = vi.spyOn(monitorApi, 'fetchGrids').mockResolvedValue(listOf(grid([chat('a')], { id: 'project:Pessoal' })))
    const { result } = renderHook(() => useMonitorLayout({ source: 'project', workspaceKey: 'Pessoal' }))
    await waitFor(() => expect(result.current.status).toBe('ready'))
    expect(read).toHaveBeenCalledWith({ source: 'project', workspaceKey: 'Pessoal' })
    expect(result.current.panels).toEqual([chat('a')])
  })

  it('pins at the end of the active grid, never twice the same item, writing once', async () => {
    vi.spyOn(monitorApi, 'fetchGrids').mockResolvedValue(listOf(grid([chat('a')])))
    const pinGrid = vi.spyOn(monitorApi, 'pinGrid').mockImplementation((_id, panels) => Promise.resolve(written(grid([chat('a'), ...panels], { revision: 2 }))))
    const { result } = renderHook(() => useMonitorLayout({ source: 'automations' }))
    await waitFor(() => expect(result.current.status).toBe('ready'))
    let outcome
    await act(async () => {
      outcome = await result.current.pin([chat('a'), terminal('b')])
    })
    expect(outcome).toMatchObject({ ok: true })
    expect(pinGrid).toHaveBeenCalledTimes(1)
    expect(pinGrid).toHaveBeenCalledWith('automations', [terminal('b')])
    expect(result.current.panels).toEqual([chat('a'), terminal('b')])
  })

  it('refuses a 7th terminal before asking the server, and pins nothing', async () => {
    const six = ['1', '2', '3', '4', '5', '6'].map(terminal)
    vi.spyOn(monitorApi, 'fetchGrids').mockResolvedValue(listOf(grid(six)))
    const pinGrid = vi.spyOn(monitorApi, 'pinGrid')
    const { result } = renderHook(() => useMonitorLayout({ source: 'automations' }))
    await waitFor(() => expect(result.current.status).toBe('ready'))
    let outcome
    await act(async () => {
      outcome = await result.current.pin([terminal('7'), chat('c')])
    })
    expect(outcome).toEqual({ ok: false, code: 'too_many_terminal_panels' })
    expect(pinGrid).not.toHaveBeenCalled()
    expect(result.current.panels).toEqual(six)
  })

  it('a refusal of the server keeps the grid as it was and hands the code back', async () => {
    vi.spyOn(monitorApi, 'fetchGrids').mockResolvedValue(listOf(grid([])))
    vi.spyOn(monitorApi, 'pinGrid').mockRejectedValue(Object.assign(new Error('x'), { status: 422, code: 'too_many_panels', body: { code: 'too_many_panels' } }))
    const { result } = renderHook(() => useMonitorLayout({ source: 'automations' }))
    await waitFor(() => expect(result.current.status).toBe('ready'))
    let outcome
    await act(async () => {
      outcome = await result.current.pin([chat('a')])
    })
    expect(outcome).toEqual({ ok: false, code: 'too_many_panels' })
    expect(result.current.panels).toEqual([])
  })

  it('unpins by key from the active grid', async () => {
    vi.spyOn(monitorApi, 'fetchGrids').mockResolvedValue(listOf(grid([chat('a'), terminal('b')])))
    const unpinGrid = vi.spyOn(monitorApi, 'unpinGrid').mockResolvedValue(written(grid([terminal('b')], { revision: 2 })))
    const { result } = renderHook(() => useMonitorLayout({ source: 'automations' }))
    await waitFor(() => expect(result.current.status).toBe('ready'))
    await act(async () => {
      await result.current.unpin('a')
    })
    expect(unpinGrid).toHaveBeenCalledWith('automations', ['a'])
    expect(result.current.panels).toEqual([terminal('b')])
  })

  it('writes nothing while the read failed, and the server panels survive the retry', async () => {
    const server = [chat('old1'), chat('old2')]
    vi.spyOn(monitorApi, 'fetchGrids').mockRejectedValueOnce(new Error('down')).mockResolvedValue(listOf(grid(server)))
    const pinGrid = vi.spyOn(monitorApi, 'pinGrid').mockImplementation((_id, panels) => Promise.resolve(written(grid([...server, ...panels], { revision: 2 }))))
    const unpinGrid = vi.spyOn(monitorApi, 'unpinGrid')
    const { result } = renderHook(() => useMonitorLayout({ source: 'automations' }))
    await waitFor(() => expect(result.current.status).toBe('failed'))
    let outcome
    await act(async () => {
      outcome = await result.current.pin([terminal('r1')])
    })
    expect(outcome).toEqual({ ok: false, code: 'layout_not_ready' })
    await act(async () => {
      outcome = await result.current.unpin('old1')
    })
    expect(outcome).toEqual({ ok: false, code: 'layout_not_ready' })
    expect(pinGrid).not.toHaveBeenCalled()
    expect(unpinGrid).not.toHaveBeenCalled()
    await act(async () => {
      await result.current.retry()
    })
    await waitFor(() => expect(result.current.status).toBe('ready'))
    await act(async () => {
      outcome = await result.current.pin([terminal('r1')])
    })
    expect(outcome).toMatchObject({ ok: true })
    expect(pinGrid).toHaveBeenCalledWith('automations', [terminal('r1')])
    expect(result.current.panels).toEqual([...server, terminal('r1')])
  })

  it('writes nothing while the read is still pending', async () => {
    let finishRead
    vi.spyOn(monitorApi, 'fetchGrids').mockReturnValue(new Promise((resolve) => { finishRead = resolve }))
    const pinGrid = vi.spyOn(monitorApi, 'pinGrid')
    const { result } = renderHook(() => useMonitorLayout({ source: 'automations' }))
    let outcome
    await act(async () => {
      outcome = await result.current.pin([terminal('r1')])
    })
    expect(outcome).toEqual({ ok: false, code: 'layout_not_ready' })
    expect(pinGrid).not.toHaveBeenCalled()
    await act(async () => {
      finishRead(listOf(grid([chat('old1')])))
    })
    await waitFor(() => expect(result.current.status).toBe('ready'))
    expect(result.current.panels).toEqual([chat('old1')])
  })

  it('two unpins in a row with the first write pending leave both out of the grid', async () => {
    let finishFirst
    vi.spyOn(monitorApi, 'fetchGrids').mockResolvedValue(listOf(grid([chat('old1'), chat('old2')])))
    const unpinGrid = vi.spyOn(monitorApi, 'unpinGrid')
      .mockImplementationOnce(() => new Promise((resolve) => { finishFirst = () => resolve(written(grid([chat('old2')], { revision: 2 }))) }))
      .mockImplementation(() => Promise.resolve(written(grid([], { revision: 3 }))))
    const { result } = renderHook(() => useMonitorLayout({ source: 'automations' }))
    await waitFor(() => expect(result.current.status).toBe('ready'))
    let both
    act(() => {
      both = Promise.all([result.current.unpin('old1'), result.current.unpin('old2')])
    })
    await waitFor(() => expect(unpinGrid).toHaveBeenCalledTimes(1))
    expect(unpinGrid).toHaveBeenLastCalledWith('automations', ['old1'])
    await act(async () => {
      finishFirst()
      await both
    })
    expect(unpinGrid).toHaveBeenCalledTimes(2)
    expect(unpinGrid).toHaveBeenLastCalledWith('automations', ['old2'])
    expect(result.current.panels).toEqual([])
  })

  it('an unpin during a pin in flight keeps what was pinned', async () => {
    let finishPin
    vi.spyOn(monitorApi, 'fetchGrids').mockResolvedValue(listOf(grid([chat('old1')])))
    const pinGrid = vi.spyOn(monitorApi, 'pinGrid')
      .mockImplementationOnce(() => new Promise((resolve) => { finishPin = () => resolve(written(grid([chat('old1'), terminal('r1')], { revision: 2 }))) }))
    const unpinGrid = vi.spyOn(monitorApi, 'unpinGrid').mockResolvedValue(written(grid([terminal('r1')], { revision: 3 })))
    const { result } = renderHook(() => useMonitorLayout({ source: 'automations' }))
    await waitFor(() => expect(result.current.status).toBe('ready'))
    let both
    act(() => {
      both = Promise.all([result.current.pin([terminal('r1')]), result.current.unpin('old1')])
    })
    await waitFor(() => expect(pinGrid).toHaveBeenCalledTimes(1))
    await act(async () => {
      finishPin()
      await both
    })
    expect(unpinGrid).toHaveBeenLastCalledWith('automations', ['old1'])
    expect(result.current.panels).toEqual([terminal('r1')])
  })

  it('a failed read says so, and retry reads again', async () => {
    vi.spyOn(monitorApi, 'fetchGrids').mockRejectedValueOnce(new Error('down')).mockResolvedValue(listOf(grid([])))
    const { result } = renderHook(() => useMonitorLayout({ source: 'automations' }))
    await waitFor(() => expect(result.current.status).toBe('failed'))
    await act(async () => {
      await result.current.retry()
    })
    await waitFor(() => expect(result.current.status).toBe('ready'))
  })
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
    expect(isPinnable(process)).toBe(false)
  })

  it('does not call a stopped process open', () => {
    expect(rowState(process).label).toBe('Aberto')
    expect(rowState({ ...process, status: 'stopped' }).label).toBe('Parado')
  })
})
