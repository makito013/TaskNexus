import { describe, it, expect } from 'vitest'
import { act, render, renderHook } from '@testing-library/react'
import { useState } from 'react'
import { ProjectsViewProvider, useProjectsView } from './ProjectsViewContext.jsx'

describe('ProjectsViewContext', () => {
  it('starts on the Chats tab with no workspace, archived hidden and nothing known', () => {
    const { result } = renderHook(() => useProjectsView(), { wrapper: ProjectsViewProvider })
    expect(result.current).toMatchObject({
      tab: 'chats', workspaceKey: '', showArchived: false,
    })
    // the Board's own view state lives in BoardViewContext
    expect(result.current).not.toHaveProperty('unassignedKnown')
    expect(result.current).not.toHaveProperty('boardProject')
  })

  it('keeps the Chats filters per workspace, in memory, and merges a patch into them', () => {
    const { result } = renderHook(() => useProjectsView(), { wrapper: ProjectsViewProvider })
    expect(result.current.getChatsFilters('Pessoal')).toEqual({ q: '', state: 'all', live: 'all' })
    act(() => result.current.setChatsFilters('Pessoal', { q: 'pix' }))
    act(() => result.current.setChatsFilters('Pessoal', { state: 'needs_you' }))
    expect(result.current.getChatsFilters('Pessoal')).toEqual({ q: 'pix', state: 'needs_you', live: 'all' })
    // another workspace does not inherit them
    expect(result.current.getChatsFilters('RD_Station')).toEqual({ q: '', state: 'all', live: 'all' })
  })

  it('keeps the state of the chats column per workspace, in memory, and merges a patch into it', () => {
    const { result } = renderHook(() => useProjectsView(), { wrapper: ProjectsViewProvider })
    expect(result.current.getColumnState('Pessoal')).toEqual({ query: '', state: 'all', collapsed: [], scrollTop: 0 })
    act(() => result.current.setColumnState('Pessoal', { query: 'pix' }))
    act(() => result.current.setColumnState('Pessoal', { collapsed: ['a'], scrollTop: 123 }))
    expect(result.current.getColumnState('Pessoal')).toEqual({ query: 'pix', state: 'all', collapsed: ['a'], scrollTop: 123 })
    // another workspace does not inherit it
    expect(result.current.getColumnState('RD_Station')).toEqual({ query: '', state: 'all', collapsed: [], scrollTop: 0 })
  })

  it('keeps the column state across the unmount of the screen', () => {
    let latest
    function Screen() { latest = useProjectsView(); return <p>screen</p> }
    function Host() {
      const [show, setShow] = useState(true)
      return (
        <ProjectsViewProvider>
          <button onClick={() => setShow((value) => !value)}>toggle</button>
          {show && <Screen />}
        </ProjectsViewProvider>
      )
    }
    const { getByText } = render(<Host />)
    act(() => latest.setColumnState('Pessoal', { scrollTop: 77 }))
    act(() => getByText('toggle').click())
    act(() => getByText('toggle').click())
    expect(latest.getColumnState('Pessoal').scrollTop).toBe(77)
  })

  it('keeps the Chats filters across the unmount of the screen', () => {
    let latest
    function Screen() { latest = useProjectsView(); return <p>screen</p> }
    function Host() {
      const [show, setShow] = useState(true)
      return (
        <ProjectsViewProvider>
          <button onClick={() => setShow((value) => !value)}>toggle</button>
          {show && <Screen />}
        </ProjectsViewProvider>
      )
    }
    const { getByText } = render(<Host />)
    act(() => latest.setChatsFilters('Pessoal', { live: 'saved' }))
    act(() => getByText('toggle').click())
    act(() => getByText('toggle').click())
    expect(latest.getChatsFilters('Pessoal').live).toBe('saved')
  })

  it('works without a provider, with state local to the caller', () => {
    const { result } = renderHook(() => useProjectsView())
    act(() => { result.current.setTab('board'); result.current.setWorkspaceKey('Pessoal') })
    expect(result.current.tab).toBe('board')
    expect(result.current.workspaceKey).toBe('Pessoal')
  })

  it('two callers without a provider do not share state', () => {
    const first = renderHook(() => useProjectsView())
    const second = renderHook(() => useProjectsView())
    act(() => first.result.current.setTab('board'))
    expect(second.result.current.tab).toBe('chats')
  })

  it('shares one state between the consumers of a provider', () => {
    const first = {}
    const second = {}
    function A() { Object.assign(first, useProjectsView()); return null }
    function B() { Object.assign(second, useProjectsView()); return null }
    render(<ProjectsViewProvider><A /><B /></ProjectsViewProvider>)
    act(() => first.setWorkspaceKey('podesubir'))
    expect(second.workspaceKey).toBe('podesubir')
  })

  it('survives the unmount of the screen: a remount under the same provider finds the same view', () => {
    let latest
    function Screen() { latest = useProjectsView(); return <p>screen</p> }
    function Host() {
      const [show, setShow] = useState(true)
      return (
        <ProjectsViewProvider>
          <button onClick={() => setShow((value) => !value)}>toggle</button>
          {show && <Screen />}
        </ProjectsViewProvider>
      )
    }
    const { getByText } = render(<Host />)
    act(() => { latest.setTab('board'); latest.setWorkspaceKey('Pessoal'); latest.setShowArchived(true) })
    act(() => getByText('toggle').click())
    act(() => getByText('toggle').click())
    expect(latest).toMatchObject({ tab: 'board', workspaceKey: 'Pessoal', showArchived: true })
  })

  it('does not write to web storage', () => {
    const before = localStorage.length + sessionStorage.length
    const { result } = renderHook(() => useProjectsView(), { wrapper: ProjectsViewProvider })
    act(() => { result.current.setTab('board'); result.current.setWorkspaceKey('Pessoal') })
    expect(localStorage.length + sessionStorage.length).toBe(before)
  })

  it('keeps the setters stable while the view changes', () => {
    const { result } = renderHook(() => useProjectsView(), { wrapper: ProjectsViewProvider })
    const { setTab } = result.current
    act(() => result.current.setTab('board'))
    expect(result.current.setTab).toBe(setTab)
  })
})
