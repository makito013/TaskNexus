import { describe, it, expect, vi, afterEach } from 'vitest'
import * as React from 'react'
import { renderHook, waitFor, cleanup } from '@testing-library/react'
import { workspacesApi } from '../../../../services/workspacesApi.js'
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
    expect(result.current).toEqual({ status: 'loading', index: null })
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
