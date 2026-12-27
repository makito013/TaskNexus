import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, fireEvent, act, cleanup, waitFor } from '@testing-library/react'
import { api } from '../../services/api.js'
import { monitorApi } from '../../services/monitorApi.js'
import { workspacesApi } from '../../services/workspacesApi.js'
import AppV3 from './AppV3.jsx'

function startAt(pathname) {
  window.history.replaceState({}, '', pathname)
}

// The region of the shell, not the ones the screens have of their own.
function statusRegion() {
  return document.querySelector('.v3-status-announcer[role="status"]')
}

describe('AppV3', () => {
  beforeEach(() => {
    window.localStorage.clear()
    delete document.documentElement.dataset.theme
    // The Tarefas screen fetches on mount; keep every test off the network.
    vi.spyOn(api, 'fetchGlobalTasks').mockResolvedValue([])
    vi.spyOn(api, 'fetchCards').mockResolvedValue([])
    vi.spyOn(api, 'fetchBoardColumns').mockResolvedValue([])
    vi.spyOn(api, 'fetchProjects').mockResolvedValue([])
    // The Projetos e agentes screen reads the registry, the agents and both session lists.
    vi.spyOn(api, 'fetchAgents').mockResolvedValue([])
    vi.spyOn(api, 'fetchActiveSessions').mockResolvedValue({})
    vi.spyOn(api, 'fetchPersistedSessions').mockResolvedValue({})
    vi.spyOn(workspacesApi, 'fetchWorkspaces').mockResolvedValue({ seeded: null, workspaces: [] })
    // The Dashboard reads its widgets.
    vi.spyOn(monitorApi, 'fetchGrids').mockResolvedValue({ layouts: [], limits: {} })
  })

  afterEach(() => {
    vi.restoreAllMocks()
    window.localStorage.clear()
    startAt('/')
  })

  it('redirects / to /tasks with replaceState', () => {
    startAt('/')
    const replace = vi.spyOn(window.history, 'replaceState')
    const push = vi.spyOn(window.history, 'pushState')
    render(<AppV3 initialTheme="light" />)
    expect(replace).toHaveBeenCalledWith({}, '', '/tasks')
    expect(push).not.toHaveBeenCalled()
    expect(window.location.pathname).toBe('/tasks')
    expect(screen.getByRole('heading', { level: 1, name: 'Tarefas' })).toBeTruthy()
  })

  it('redirects an unknown path to /tasks', () => {
    startAt('/tarefas')
    render(<AppV3 initialTheme="light" />)
    expect(window.location.pathname).toBe('/tasks')
    expect(screen.getByRole('button', { name: 'Tarefas' }).getAttribute('aria-current')).toBe('page')
  })

  it('switching modules updates the address and aria-current', () => {
    startAt('/tasks')
    render(<AppV3 initialTheme="light" />)
    fireEvent.click(screen.getByRole('button', { name: 'Finanças, em breve' }))

    expect(window.location.pathname).toBe('/finance')
    const current = document.querySelectorAll('[aria-current="page"]')
    expect(current).toHaveLength(1)
    expect(current[0].getAttribute('aria-label')).toBe('Finanças, em breve')
  })

  it('coming-soon modules render ComingSoon with their pet', () => {
    startAt('/finance')
    render(<AppV3 initialTheme="light" />)
    expect(screen.getByRole('heading', { level: 1, name: 'Finanças' })).toBeTruthy()
    expect(screen.getByRole('main').querySelector('.v3-pet--fin.v3-pet--sleeping')).toBeTruthy()
    expect(screen.getAllByText('Em breve').length).toBeGreaterThan(0)
  })

  it('replaces the old /browser address with /board, without a new history entry', () => {
    startAt('/browser')
    const push = vi.spyOn(window.history, 'pushState')
    render(<AppV3 initialTheme="light" />)
    expect(window.location.pathname).toBe('/board')
    expect(screen.getByRole('heading', { level: 1, name: 'Board' })).toBeTruthy()
    expect(push).not.toHaveBeenCalled()
  })

  it('pressing "Board" on /board adds no history entry', () => {
    startAt('/board')
    render(<AppV3 initialTheme="light" />)
    const push = vi.spyOn(window.history, 'pushState')
    fireEvent.click(screen.getByRole('button', { name: 'Board' }))
    expect(push).not.toHaveBeenCalled()
  })

  it('does not focus the heading on the initial load', () => {
    startAt('/board')
    render(<AppV3 initialTheme="light" />)
    expect(document.activeElement).toBe(document.body)
    cleanup()
    startAt('/')
    render(<AppV3 initialTheme="light" />)
    expect(document.activeElement).toBe(document.body)
  })

  it('moves focus to the new heading when the module changes, including back navigation', () => {
    startAt('/tasks')
    render(<AppV3 initialTheme="light" />)
    fireEvent.click(screen.getByRole('button', { name: 'Board' }))
    expect(document.activeElement).toBe(screen.getByRole('heading', { level: 1, name: 'Board' }))
    fireEvent.click(screen.getByRole('button', { name: 'Tarefas' }))
    expect(document.activeElement).toBe(screen.getByRole('heading', { level: 1, name: 'Tarefas' }))
    act(() => {
      startAt('/board')
      window.dispatchEvent(new PopStateEvent('popstate'))
    })
    expect(document.activeElement).toBe(screen.getByRole('heading', { level: 1, name: 'Board' }))
  })

  it('does not push a duplicate history entry when the active module is selected again', () => {
    startAt('/tasks')
    render(<AppV3 initialTheme="light" />)
    const push = vi.spyOn(window.history, 'pushState')
    fireEvent.click(screen.getByRole('button', { name: 'Tarefas' }))
    expect(push).not.toHaveBeenCalled()
  })

  it('the theme of the settings applies at once, without calling updateAppearance', () => {
    const writer = vi.spyOn(api, 'updateAppearance').mockResolvedValue({})
    vi.spyOn(api, 'fetchNotificationSettings').mockResolvedValue({})
    startAt('/settings')
    render(<AppV3 initialTheme="light" />)
    expect(document.documentElement.dataset.theme).toBe('light')
    fireEvent.click(screen.getByRole('radio', { name: 'Escuro' }))
    expect(document.documentElement.dataset.theme).toBe('dark')
    expect(screen.getByRole('radio', { name: 'Escuro' }).checked).toBe(true)
    expect(screen.queryByRole('button', { name: /tema/i })).toBeNull()
    expect(writer).not.toHaveBeenCalled()
  })

  it('back button restores the previous module', () => {
    startAt('/tasks')
    render(<AppV3 initialTheme="light" />)
    fireEvent.click(screen.getByRole('button', { name: 'Dashboard' }))
    expect(screen.getByRole('heading', { level: 1, name: 'Dashboard' })).toBeTruthy()

    act(() => {
      startAt('/tasks')
      window.dispatchEvent(new PopStateEvent('popstate'))
    })
    expect(screen.getByRole('heading', { level: 1, name: 'Tarefas' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Tarefas' }).getAttribute('aria-current')).toBe('page')
  })

  it('treats the removed dev gallery path as unknown and opens the default module', () => {
    startAt('/dev/gallery')
    render(<AppV3 initialTheme="light" />)
    expect(window.location.pathname).toBe('/tasks')
    expect(screen.getByRole('heading', { level: 1, name: 'Tarefas' })).toBeTruthy()
    expect(screen.queryByRole('heading', { name: /galeria/i })).toBeNull()
  })

  it('keeps one status region across module switches, empty while nothing asks to be said', () => {
    startAt('/tasks')
    render(<AppV3 initialTheme="light" />)
    const before = statusRegion()
    expect(before.textContent).toBe('')
    for (const name of ['Finanças, em breve', 'Board']) {
      fireEvent.click(screen.getByRole('button', { name }))
      expect(statusRegion()).toBe(before)
    }
    expect(document.querySelectorAll('.v3-status-announcer')).toHaveLength(1)
  })

  it('announces the overdue tasks, and the static phrase of another module is never said', async () => {
    vi.spyOn(api, 'fetchBoardColumns').mockResolvedValue([
      { slug: 'a_fazer', label: 'A fazer', position: 0, is_done: false },
      { slug: 'feito', label: 'Feito', position: 1, is_done: true },
    ])
    vi.spyOn(api, 'fetchCards').mockResolvedValue([
      { id: 1, titulo: 'Atrasado', projeto_id: 'p', status: 'a_fazer', criado_em: 1, prazo: '2020-01-01', tipo: null, descricao: null },
    ])
    startAt('/tasks')
    render(<AppV3 initialTheme="light" />)
    const said = []
    const observer = new MutationObserver(() => { if (statusRegion().textContent) said.push(statusRegion().textContent) })
    observer.observe(statusRegion(), { childList: true, characterData: true, subtree: true })
    await waitFor(() => expect(said).toEqual(['1 atrasada. Quer ver?']))

    fireEvent.click(screen.getByRole('button', { name: 'Finanças, em breve' }))
    await waitFor(() => expect(statusRegion().textContent).toBe(''), { timeout: 2000 })
    await act(() => new Promise((resolve) => setTimeout(resolve, 300)))
    expect(said).toEqual(['1 atrasada. Quer ver?'])
    observer.disconnect()
  })

  it('renders exactly one h1 on every screen', async () => {
    for (const route of ['/tasks', '/home', '/finance', '/projects', '/board']) {
      startAt(route)
      const { container, unmount } = render(<AppV3 initialTheme="light" />)
      await waitFor(() => expect(container.querySelectorAll('h1')).toHaveLength(1))
      expect(container.querySelectorAll('h1[tabindex="-1"]')).toHaveLength(1)
      unmount()
    }
  })

  it('after the redirect the route state is the replaced path, so the active module is not pushed again', () => {
    startAt('/')
    const push = vi.spyOn(window.history, 'pushState')
    render(<AppV3 initialTheme="light" />)
    fireEvent.click(screen.getByRole('button', { name: 'Tarefas' }))
    expect(push).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Finanças, em breve' }))
    expect(push).toHaveBeenCalledTimes(1)
    expect(push).toHaveBeenCalledWith({}, '', '/finance')
  })
})
