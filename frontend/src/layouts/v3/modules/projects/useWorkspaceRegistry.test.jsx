import { describe, it, expect, vi, afterEach } from 'vitest'
import * as React from 'react'
import { act, renderHook, waitFor, cleanup } from '@testing-library/react'
import { workspacesApi } from '../../../../services/workspacesApi.js'
import { buildRegistryIndex } from './registryIndex.js'
import { useWorkspaceRegistry } from './useWorkspaceRegistry.js'

const REGISTRY = {
  seeded: true,
  workspaces: [{ id: 5, key: '.w5', name: 'QA C4', origin: 'v3', archived: false, projects: [] }],
}

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

describe('useWorkspaceRegistry', () => {
  it('starts loading, then hands out the index with the archived workspaces included', async () => {
    const fetchWorkspaces = vi.spyOn(workspacesApi, 'fetchWorkspaces').mockResolvedValue(REGISTRY)
    const { result } = renderHook(() => useWorkspaceRegistry())
    expect(result.current).toEqual({ status: 'loading', index: null, refetch: expect.any(Function) })
    await waitFor(() => expect(result.current.status).toBe('ready'))
    expect(result.current.index.workspaceByKey.get('.w5').name).toBe('QA C4')
    expect(fetchWorkspaces).toHaveBeenCalledTimes(1)
    expect(fetchWorkspaces).toHaveBeenCalledWith({ includeArchived: true })
  })

  it('a rejected read is a failure, distinct from still loading', async () => {
    vi.spyOn(workspacesApi, 'fetchWorkspaces').mockRejectedValue(new Error('down'))
    const { result } = renderHook(() => useWorkspaceRegistry())
    await waitFor(() => expect(result.current.status).toBe('failed'))
    expect(result.current.index).toBeNull()
  })

  it('reads once per mount, not once per render', async () => {
    const fetchWorkspaces = vi.spyOn(workspacesApi, 'fetchWorkspaces').mockResolvedValue(REGISTRY)
    const { result, rerender } = renderHook(() => useWorkspaceRegistry())
    await waitFor(() => expect(result.current.status).toBe('ready'))
    rerender()
    rerender()
    expect(fetchWorkspaces).toHaveBeenCalledTimes(1)
  })

  // StrictMode mounts, cleans up and mounts again, so the FIRST read belongs to a cancelled effect. If its answer
  // arrives last, only the `cancelled` guard keeps it from overwriting the answer of the live effect.
  const strict = { wrapper: React.StrictMode }

  it('the answer of a cancelled effect never overwrites the live one', async () => {
    const other = { seeded: true, workspaces: [{ id: 9, key: '.w9', name: 'Late', origin: 'v3', archived: false, projects: [] }] }
    let resolveFirst
    const fetchWorkspaces = vi.spyOn(workspacesApi, 'fetchWorkspaces')
      .mockReturnValueOnce(new Promise((done) => { resolveFirst = done }))
      .mockResolvedValue(REGISTRY)
    const { result } = renderHook(() => useWorkspaceRegistry(), strict)
    await waitFor(() => expect(result.current.status).toBe('ready'))
    expect(fetchWorkspaces).toHaveBeenCalledTimes(2)
    resolveFirst(other)
    await new Promise((done) => setTimeout(done, 0))
    expect(result.current.index.workspaceByKey.has('.w5')).toBe(true)
    expect(result.current.index.workspaceByKey.has('.w9')).toBe(false)
  })

  it('the failure of a cancelled effect never overwrites a live answer either', async () => {
    let rejectFirst
    vi.spyOn(workspacesApi, 'fetchWorkspaces')
      .mockReturnValueOnce(new Promise((_done, fail) => { rejectFirst = fail }))
      .mockResolvedValue(REGISTRY)
    const { result } = renderHook(() => useWorkspaceRegistry(), strict)
    await waitFor(() => expect(result.current.status).toBe('ready'))
    rejectFirst(new Error('down'))
    await new Promise((done) => setTimeout(done, 0))
    expect(result.current.status).toBe('ready')
  })
})

describe('useWorkspaceRegistry with an index already read elsewhere', () => {
  const known = buildRegistryIndex({ seeded: true, workspaces: [{ id: 8, key: '.w8', name: 'Known', origin: 'v3', archived: false, projects: [] }] })

  it('is ready with it on the first render, still reads once and takes the new answer', async () => {
    const fetchWorkspaces = vi.spyOn(workspacesApi, 'fetchWorkspaces').mockResolvedValue(REGISTRY)
    const states = []
    const { result } = renderHook(() => {
      const registry = useWorkspaceRegistry({ initialIndex: known })
      states.push(registry.status)
      return registry
    })
    expect(result.current.index).toBe(known)
    await waitFor(() => expect(result.current.index.workspaceByKey.has('.w5')).toBe(true))
    expect(new Set(states)).toEqual(new Set(['ready']))
    expect(fetchWorkspaces).toHaveBeenCalledTimes(1)
  })

  it('keeps it when the read fails', async () => {
    vi.spyOn(workspacesApi, 'fetchWorkspaces').mockRejectedValue(new Error('down'))
    const { result } = renderHook(() => useWorkspaceRegistry({ initialIndex: known }))
    await act(async () => {})
    expect(result.current.status).toBe('ready')
    expect(result.current.index).toBe(known)
  })

  it('without one (null) it starts loading', async () => {
    vi.spyOn(workspacesApi, 'fetchWorkspaces').mockResolvedValue(REGISTRY)
    const { result } = renderHook(() => useWorkspaceRegistry({ initialIndex: null }))
    expect(result.current.status).toBe('loading')
    await waitFor(() => expect(result.current.status).toBe('ready'))
  })
})

describe('useWorkspaceRegistry refetch', () => {
  const next = { seeded: true, workspaces: [{ id: 6, key: '.w6', name: 'New', origin: 'v3', archived: false, projects: [] }] }

  const ready = async () => {
    const view = renderHook(() => useWorkspaceRegistry())
    await waitFor(() => expect(view.result.current.status).toBe('ready'))
    return view
  }

  it('keeps the index and the ready status while reading, and resolves with the new index in the state', async () => {
    let answer
    vi.spyOn(workspacesApi, 'fetchWorkspaces')
      .mockResolvedValueOnce(REGISTRY)
      .mockReturnValueOnce(new Promise((done) => { answer = done }))
    const { result } = await ready()
    let pending
    await act(async () => { pending = result.current.refetch() })
    expect(result.current.status).toBe('ready')
    expect(result.current.index.workspaceByKey.has('.w5')).toBe(true)
    await act(async () => { answer(next); await pending })
    expect(result.current.index.workspaceByKey.has('.w6')).toBe(true)
  })

  it('a failed refetch keeps the old index and rejects', async () => {
    vi.spyOn(workspacesApi, 'fetchWorkspaces').mockResolvedValueOnce(REGISTRY).mockRejectedValueOnce(new Error('down'))
    const { result } = await ready()
    await act(async () => {
      await expect(result.current.refetch()).rejects.toThrow('down')
    })
    expect(result.current.status).toBe('ready')
    expect(result.current.index.workspaceByKey.has('.w5')).toBe(true)
  })

  it('after a failure, refetch goes back to loading and then recovers', async () => {
    let answer
    vi.spyOn(workspacesApi, 'fetchWorkspaces')
      .mockRejectedValueOnce(new Error('down'))
      .mockReturnValueOnce(new Promise((done) => { answer = done }))
    const { result } = renderHook(() => useWorkspaceRegistry())
    await waitFor(() => expect(result.current.status).toBe('failed'))
    let pending
    await act(async () => { pending = result.current.refetch() })
    expect(result.current.status).toBe('loading')
    await act(async () => { answer(REGISTRY); await pending })
    expect(result.current.status).toBe('ready')
  })

  it('hands out the same object and the same refetch between renders', async () => {
    vi.spyOn(workspacesApi, 'fetchWorkspaces').mockResolvedValue(REGISTRY)
    const { result, rerender } = await ready()
    const before = result.current
    rerender()
    expect(result.current).toBe(before)
  })
})
