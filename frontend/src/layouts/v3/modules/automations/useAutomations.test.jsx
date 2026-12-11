import { describe, it, expect, vi, beforeEach } from 'vitest'
import { renderHook, act, waitFor } from '@testing-library/react'

vi.mock('../../../../services/automationsApi.js', () => ({
  automationsApi: {
    fetchAutomations: vi.fn(),
    createAutomation: vi.fn(),
    updateAutomation: vi.fn(),
    setEnabled: vi.fn(),
    deleteAutomation: vi.fn(),
    runNow: vi.fn(),
  },
}))
const { automationsApi } = await import('../../../../services/automationsApi.js')
const { useAutomations } = await import('./useAutomations.js')
const { automation, run } = await import('./automationsFixtures.js')

beforeEach(() => {
  Object.values(automationsApi).forEach((fn) => fn.mockReset())
  automationsApi.fetchAutomations.mockResolvedValue([automation()])
})

async function ready(options) {
  const hook = renderHook(() => useAutomations(options))
  await waitFor(() => expect(hook.result.current.status).toBe('ready'))
  return hook
}

describe('useAutomations', () => {
  it('reads the list again after "Rodar agora"', async () => {
    automationsApi.runNow.mockResolvedValue(run())
    const onRunCreated = vi.fn()
    const { result } = await ready({ onRunCreated })
    automationsApi.fetchAutomations.mockResolvedValue([automation({ active_runs: 1 })])
    await act(async () => { await result.current.runNow(7, { params: {} }) })
    expect(onRunCreated).toHaveBeenCalled()
    await waitFor(() => expect(result.current.automations[0].active_runs).toBe(1))
    expect(automationsApi.fetchAutomations).toHaveBeenCalledTimes(2)
  })

  it('reads the list again after turning one on or off', async () => {
    automationsApi.setEnabled.mockResolvedValue(automation({ enabled: false }))
    const { result } = await ready()
    await act(async () => { await result.current.setEnabled(7, false) })
    await waitFor(() => expect(automationsApi.fetchAutomations).toHaveBeenCalledTimes(2))
  })

  it('reads the list again after a delete', async () => {
    automationsApi.deleteAutomation.mockResolvedValue(undefined)
    const { result } = await ready()
    automationsApi.fetchAutomations.mockResolvedValue([])
    await act(async () => { await result.current.remove(7) })
    await waitFor(() => expect(automationsApi.fetchAutomations).toHaveBeenCalledTimes(2))
    expect(result.current.automations).toEqual([])
  })

  it('does not hide a failed first read behind a saved automation', async () => {
    automationsApi.fetchAutomations.mockRejectedValue(new Error('down'))
    automationsApi.createAutomation.mockResolvedValue(automation({ id: 99 }))
    const hook = renderHook(() => useAutomations())
    await waitFor(() => expect(hook.result.current.status).toBe('failed'))
    await act(async () => { await hook.result.current.create({ name: 'x' }) })
    await waitFor(() => expect(automationsApi.fetchAutomations).toHaveBeenCalledTimes(2))
    expect(hook.result.current.status).toBe('failed')
  })

  it('recovers the whole list when the read after a write works', async () => {
    automationsApi.fetchAutomations.mockRejectedValueOnce(new Error('down'))
    automationsApi.createAutomation.mockResolvedValue(automation({ id: 99 }))
    const hook = renderHook(() => useAutomations())
    await waitFor(() => expect(hook.result.current.status).toBe('failed'))
    automationsApi.fetchAutomations.mockResolvedValue([automation(), automation({ id: 99 })])
    await act(async () => { await hook.result.current.create({ name: 'x' }) })
    await waitFor(() => expect(hook.result.current.status).toBe('ready'))
    expect(hook.result.current.automations).toHaveLength(2)
  })
})
