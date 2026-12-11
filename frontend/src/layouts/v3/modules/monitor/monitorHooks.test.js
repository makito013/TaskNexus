import { describe, it, expect, vi, afterEach } from 'vitest'
import { renderHook, waitFor, act } from '@testing-library/react'
import { monitorApi } from '../../../../services/monitorApi.js'
import { ACTIVITY_POLL_MS, useActivity } from './useActivity.js'
import { useMonitorLayout } from './useMonitorLayout.js'

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

const terminal = (id) => ({ kind: 'terminal', ref: { run_id: id } })
const chat = (id) => ({ kind: 'chat', ref: { run_id: id } })

describe('useMonitorLayout (the one writer of a grid)', () => {
  it('reads the grid of its id', async () => {
    vi.spyOn(monitorApi, 'fetchLayout').mockResolvedValue({ id: 'automations', panels: [chat('a')] })
    const { result } = renderHook(() => useMonitorLayout('automations'))
    await waitFor(() => expect(result.current.status).toBe('ready'))
    expect(monitorApi.fetchLayout).toHaveBeenCalledWith('automations')
    expect(result.current.panels).toEqual([chat('a')])
  })

  it('pins at the end, never twice the same item, writing the whole list once', async () => {
    vi.spyOn(monitorApi, 'fetchLayout').mockResolvedValue({ panels: [chat('a')] })
    const put = vi.spyOn(monitorApi, 'putLayout').mockImplementation((_id, panels) => Promise.resolve({ panels }))
    const { result } = renderHook(() => useMonitorLayout('project:Pessoal'))
    await waitFor(() => expect(result.current.status).toBe('ready'))
    let outcome
    await act(async () => {
      outcome = await result.current.pin([chat('a'), terminal('b')])
    })
    expect(outcome).toEqual({ ok: true })
    expect(put).toHaveBeenCalledTimes(1)
    expect(put).toHaveBeenCalledWith('project:Pessoal', [chat('a'), terminal('b')])
    expect(result.current.panels).toEqual([chat('a'), terminal('b')])
  })

  it('refuses a 7th terminal before asking the server, and pins nothing', async () => {
    const six = ['1', '2', '3', '4', '5', '6'].map(terminal)
    vi.spyOn(monitorApi, 'fetchLayout').mockResolvedValue({ panels: six })
    const put = vi.spyOn(monitorApi, 'putLayout')
    const { result } = renderHook(() => useMonitorLayout('automations'))
    await waitFor(() => expect(result.current.status).toBe('ready'))
    let outcome
    await act(async () => {
      outcome = await result.current.pin([terminal('7'), chat('c')])
    })
    expect(outcome).toEqual({ ok: false, code: 'too_many_terminal_panels' })
    expect(put).not.toHaveBeenCalled()
    expect(result.current.panels).toEqual(six)
  })

  it('a refusal of the server keeps the grid as it was and hands the code back', async () => {
    vi.spyOn(monitorApi, 'fetchLayout').mockResolvedValue({ panels: [] })
    vi.spyOn(monitorApi, 'putLayout').mockRejectedValue(Object.assign(new Error('x'), { code: 'too_many_panels' }))
    const { result } = renderHook(() => useMonitorLayout('automations'))
    await waitFor(() => expect(result.current.status).toBe('ready'))
    let outcome
    await act(async () => {
      outcome = await result.current.pin([chat('a')])
    })
    expect(outcome).toEqual({ ok: false, code: 'too_many_panels' })
    expect(result.current.panels).toEqual([])
  })

  it('unpins by key', async () => {
    vi.spyOn(monitorApi, 'fetchLayout').mockResolvedValue({ panels: [chat('a'), terminal('b')] })
    const put = vi.spyOn(monitorApi, 'putLayout').mockImplementation((_id, panels) => Promise.resolve({ panels }))
    const { result } = renderHook(() => useMonitorLayout('automations'))
    await waitFor(() => expect(result.current.status).toBe('ready'))
    await act(async () => {
      await result.current.unpin('a')
    })
    expect(put).toHaveBeenCalledWith('automations', [terminal('b')])
  })

  it('writes nothing while the read failed, and the server panels survive the retry', async () => {
    const server = [chat('old1'), chat('old2')]
    vi.spyOn(monitorApi, 'fetchLayout').mockRejectedValueOnce(new Error('down')).mockResolvedValue({ panels: server })
    const put = vi.spyOn(monitorApi, 'putLayout').mockImplementation((_id, panels) => Promise.resolve({ panels }))
    const { result } = renderHook(() => useMonitorLayout('automations'))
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
    expect(put).not.toHaveBeenCalled()
    await act(async () => {
      await result.current.retry()
    })
    await act(async () => {
      outcome = await result.current.pin([terminal('r1')])
    })
    expect(outcome).toEqual({ ok: true })
    expect(put).toHaveBeenCalledWith('automations', [...server, terminal('r1')])
  })

  it('writes nothing while the read is still pending', async () => {
    let finishRead
    vi.spyOn(monitorApi, 'fetchLayout').mockReturnValue(new Promise((resolve) => { finishRead = resolve }))
    const put = vi.spyOn(monitorApi, 'putLayout').mockImplementation((_id, panels) => Promise.resolve({ panels }))
    const { result } = renderHook(() => useMonitorLayout('automations'))
    let outcome
    await act(async () => {
      outcome = await result.current.pin([terminal('r1')])
    })
    expect(outcome).toEqual({ ok: false, code: 'layout_not_ready' })
    expect(put).not.toHaveBeenCalled()
    await act(async () => {
      finishRead({ panels: [chat('old1')] })
    })
    await waitFor(() => expect(result.current.status).toBe('ready'))
    expect(result.current.panels).toEqual([chat('old1')])
  })

  it('two unpins in a row with the first write pending leave both out of the grid', async () => {
    let finishFirst
    vi.spyOn(monitorApi, 'fetchLayout').mockResolvedValue({ panels: [chat('old1'), chat('old2')] })
    const put = vi.spyOn(monitorApi, 'putLayout')
      .mockImplementationOnce((_id, panels) => new Promise((resolve) => { finishFirst = () => resolve({ panels }) }))
      .mockImplementation((_id, panels) => Promise.resolve({ panels }))
    const { result } = renderHook(() => useMonitorLayout('automations'))
    await waitFor(() => expect(result.current.status).toBe('ready'))
    let both
    act(() => {
      both = Promise.all([result.current.unpin('old1'), result.current.unpin('old2')])
    })
    await waitFor(() => expect(put).toHaveBeenCalledTimes(1))
    expect(put).toHaveBeenLastCalledWith('automations', [chat('old2')])
    await act(async () => {
      finishFirst()
      await both
    })
    expect(put).toHaveBeenCalledTimes(2)
    expect(put).toHaveBeenLastCalledWith('automations', [])
    expect(result.current.panels).toEqual([])
  })

  it('an unpin during a pin in flight keeps what was pinned', async () => {
    let finishPin
    vi.spyOn(monitorApi, 'fetchLayout').mockResolvedValue({ panels: [chat('old1')] })
    const put = vi.spyOn(monitorApi, 'putLayout')
      .mockImplementationOnce((_id, panels) => new Promise((resolve) => { finishPin = () => resolve({ panels }) }))
      .mockImplementation((_id, panels) => Promise.resolve({ panels }))
    const { result } = renderHook(() => useMonitorLayout('automations'))
    await waitFor(() => expect(result.current.status).toBe('ready'))
    let both
    act(() => {
      both = Promise.all([result.current.pin([terminal('r1')]), result.current.unpin('old1')])
    })
    await waitFor(() => expect(put).toHaveBeenCalledTimes(1))
    await act(async () => {
      finishPin()
      await both
    })
    expect(put).toHaveBeenLastCalledWith('automations', [terminal('r1')])
    expect(result.current.panels).toEqual([terminal('r1')])
  })

  it('a failed read says so, and retry reads again', async () => {
    vi.spyOn(monitorApi, 'fetchLayout').mockRejectedValueOnce(new Error('down')).mockResolvedValue({ panels: [] })
    const { result } = renderHook(() => useMonitorLayout('automations'))
    await waitFor(() => expect(result.current.status).toBe('failed'))
    await act(async () => {
      await result.current.retry()
    })
    expect(result.current.status).toBe('ready')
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
