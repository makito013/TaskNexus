import { describe, it, expect, vi, afterEach } from 'vitest'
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

  it('an answer that arrives after the unmount changes nothing', async () => {
    let resolve
    vi.spyOn(workspacesApi, 'fetchWorkspaces').mockReturnValue(new Promise((done) => { resolve = done }))
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {})
    const { result, unmount } = renderHook(() => useWorkspaceRegistry())
    await waitFor(() => expect(workspacesApi.fetchWorkspaces).toHaveBeenCalled())
    unmount()
    resolve(REGISTRY)
    await Promise.resolve()
    expect(result.current).toEqual({ status: 'loading', index: null })
    expect(errors).not.toHaveBeenCalled()
  })
})
