// The two levels of Projetos inside the shell: /projects is the Workspaces home, /projects/w/<key> (and
// /projects/unassigned) is the workspace screen. URL as the source of truth: the back button goes up a level,
// a deep link opens a workspace cold, the rail goes to the home, a key nobody could have made is no route.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, fireEvent, act, cleanup, waitFor } from '@testing-library/react'
import { api } from '../../services/api.js'
import { chatApi } from '../../services/chatApi.js'
import { workspacesApi } from '../../services/workspacesApi.js'
import AppV3 from './AppV3.jsx'

class FakeWebSocket {
  constructor() {
    this.readyState = 0
  }

  send() {}

  close() {
    this.readyState = 3
  }
}

const folder = (id, path) => ({ id, path, is_primary: true, position: 0, exists: true })
const REGISTRY = {
  seeded: null,
  workspaces: [
    {
      id: 1, key: 'Pessoal', name: 'Pessoal', origin: 'seed', archived: false,
      projects: [{ id: 1, key: 'Pessoal/tn-sandbox', name: 'tn-sandbox', origin: 'seed', archived: false, primary_locked: true, folders: [folder(1, 'D:\\p\\tn-sandbox')] }],
    },
    { id: 2, key: 'Estudos', name: 'Estudos', origin: 'user', archived: false, projects: [] },
  ],
}
const PERSISTED = { 'Pessoal/tn-sandbox::claude': { display_name: 'Aprovar', needs_attention: true } }

function startAt(url) {
  window.history.replaceState({}, '', url)
}

function popTo(pathname) {
  act(() => {
    startAt(pathname)
    window.dispatchEvent(new PopStateEvent('popstate'))
  })
}

const h1 = (name) => screen.findByRole('heading', { level: 1, name })

beforeEach(() => {
  window.localStorage.clear()
  vi.stubGlobal('WebSocket', FakeWebSocket)
  vi.spyOn(api, 'fetchGlobalTasks').mockResolvedValue([])
  vi.spyOn(api, 'fetchCards').mockResolvedValue([])
  vi.spyOn(api, 'fetchBoardColumns').mockResolvedValue([])
  vi.spyOn(api, 'fetchProjects').mockResolvedValue([])
  vi.spyOn(api, 'fetchAgents').mockResolvedValue([{ id: 'claude', nome: 'Claude', ia: 'claude' }])
  vi.spyOn(api, 'fetchActiveSessions').mockResolvedValue({})
  vi.spyOn(api, 'fetchPersistedSessions').mockResolvedValue(PERSISTED)
  vi.spyOn(api, 'fetchNotificationSettings').mockResolvedValue({})
  vi.spyOn(workspacesApi, 'fetchWorkspaces').mockResolvedValue(REGISTRY)
  vi.spyOn(chatApi, 'listLiveSessions').mockResolvedValue({})
  vi.spyOn(chatApi, 'listSessions').mockResolvedValue([])
  vi.spyOn(chatApi, 'health').mockResolvedValue({})
})

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  window.localStorage.clear()
  startAt('/')
})

describe('AppV3: Projetos level 1 and level 2', () => {
  it('/projects is the Workspaces home', async () => {
    startAt('/projects')
    render(<AppV3 initialTheme="light" />)
    expect(await h1('Workspaces')).toBeTruthy()
    expect(await screen.findByRole('link', { name: /Pessoal/ })).toBeTruthy()
  })

  it('a click on a workspace goes to /projects/w/<key> and focuses the new h1', async () => {
    startAt('/projects')
    render(<AppV3 initialTheme="light" />)
    const push = vi.spyOn(window.history, 'pushState')
    fireEvent.click(await screen.findByRole('link', { name: /Pessoal/ }))
    expect(window.location.pathname).toBe('/projects/w/Pessoal')
    expect(push).toHaveBeenCalledTimes(1)
    const heading = await h1('Pessoal')
    expect(document.activeElement).toBe(heading)
    expect(screen.getByRole('navigation', { name: 'Caminho' })).toBeTruthy()
  })

  it('the back button goes from the workspace to the home, with the focus on its h1', async () => {
    startAt('/projects')
    render(<AppV3 initialTheme="light" />)
    fireEvent.click(await screen.findByRole('link', { name: /Pessoal/ }))
    await h1('Pessoal')
    popTo('/projects')
    const heading = await h1('Workspaces')
    expect(document.activeElement).toBe(heading)
  })

  it('opens a workspace cold from a deep link, on the entry tab', async () => {
    startAt('/projects/w/Pessoal')
    render(<AppV3 initialTheme="light" />)
    expect(await h1('Pessoal')).toBeTruthy()
    expect(document.activeElement).toBe(document.body)
    expect(screen.getByRole('tab', { name: 'Agentes' }).getAttribute('aria-selected')).toBe('true')
    expect(await screen.findByRole('region', { name: 'Workspace Pessoal' })).toBeTruthy()
  })

  it('/projects/unassigned is the "Sem workspace" scope', async () => {
    startAt('/projects/unassigned')
    render(<AppV3 initialTheme="light" />)
    expect(await h1('Sem workspace')).toBeTruthy()
  })

  it('the rail "Projetos" button goes from a workspace to the Workspaces home', async () => {
    startAt('/projects/w/Pessoal')
    render(<AppV3 initialTheme="light" />)
    await h1('Pessoal')
    fireEvent.click(screen.getByRole('button', { name: 'Projetos e agentes' }))
    expect(window.location.pathname).toBe('/projects')
    expect(await h1('Workspaces')).toBeTruthy()
  })

  it('the rail button does not push a duplicate entry on the home itself', async () => {
    startAt('/projects')
    render(<AppV3 initialTheme="light" />)
    await h1('Workspaces')
    const push = vi.spyOn(window.history, 'pushState')
    fireEvent.click(screen.getByRole('button', { name: 'Projetos e agentes' }))
    expect(push).not.toHaveBeenCalled()
  })

  it('a workspace key nobody could have made is no route: the shell falls to /tasks', async () => {
    startAt('/projects/w/a%2Fb')
    render(<AppV3 initialTheme="light" />)
    await waitFor(() => expect(window.location.pathname).toBe('/tasks'))
    expect(await h1('Tarefas')).toBeTruthy()
  })

  it('a push link to a terminal session lands on the Workspaces home', async () => {
    startAt(`/?session=${encodeURIComponent('Pessoal/tn-sandbox::codex')}`)
    render(<AppV3 initialTheme="light" />)
    await waitFor(() => expect(window.location.pathname).toBe('/projects'))
    expect(await h1('Workspaces')).toBeTruthy()
  })

  it('does not move the focus on the first load of the home', async () => {
    startAt('/projects')
    render(<AppV3 initialTheme="light" />)
    await h1('Workspaces')
    expect(document.activeElement).toBe(document.body)
  })
})
