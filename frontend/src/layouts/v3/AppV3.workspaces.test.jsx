// Projetos inside the shell: /projects is "Todos" (every project), /projects/w/<key> (and /projects/unassigned) is
// the screen scoped to one project. URL as the source of truth: the back button goes back to "Todos", a deep link
// opens a project cold, the rail brings back the screen the module was left on, a key nobody could have made is no route.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, fireEvent, act, cleanup, waitFor, within } from '@testing-library/react'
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
const TODOS = 'Projetos e agentes'
const scopeSelect = () => screen.findByRole('combobox', { name: /^Projeto/ })
async function pickScope(name) {
  fireEvent.click(await scopeSelect())
  fireEvent.click(screen.getByRole('option', { name: new RegExp(`^${name}`) }))
}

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
  it('/projects is "Todos": the chats of every project and the selector on "Todos"', async () => {
    startAt('/projects')
    render(<AppV3 initialTheme="light" />)
    expect(await h1(TODOS)).toBeTruthy()
    expect((await scopeSelect()).textContent).toContain('Todos')
    expect(await screen.findByRole('link', { name: /Aprovar/ })).toBeTruthy()
    expect(screen.queryByRole('navigation', { name: 'Caminho' })).toBeNull()
  })

  it('choosing a project in the selector goes to /projects/w/<key> with ONE new entry and the focus on the selector', async () => {
    startAt('/projects')
    render(<AppV3 initialTheme="light" />)
    await screen.findByRole('link', { name: /Aprovar/ })
    const push = vi.spyOn(window.history, 'pushState')
    await pickScope('Pessoal')
    expect(window.location.pathname).toBe('/projects/w/Pessoal')
    expect(push).toHaveBeenCalledTimes(1)
    await h1('Pessoal')
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('combobox', { name: /^Projeto/ })))
    expect(screen.getByRole('navigation', { name: 'Caminho' })).toBeTruthy()
  })

  it('the back button goes from the project to "Todos", with the focus on its h1', async () => {
    startAt('/projects')
    render(<AppV3 initialTheme="light" />)
    await screen.findByRole('link', { name: /Aprovar/ })
    await pickScope('Pessoal')
    await h1('Pessoal')
    popTo('/projects')
    const heading = await h1(TODOS)
    expect(document.activeElement).toBe(heading)
  })

  it('opens a workspace cold from a deep link, on the entry tab', async () => {
    startAt('/projects/w/Pessoal')
    render(<AppV3 initialTheme="light" />)
    expect(await h1('Pessoal')).toBeTruthy()
    expect(document.activeElement).toBe(document.body)
    expect(screen.getByRole('tab', { name: 'Chats' }).getAttribute('aria-selected')).toBe('true')
    expect(await screen.findByRole('region', { name: /^tn-sandbox/ })).toBeTruthy()
  })

  it('/projects/unassigned is the "Sem workspace" scope', async () => {
    startAt('/projects/unassigned')
    render(<AppV3 initialTheme="light" />)
    expect(await h1('Sem projeto')).toBeTruthy()
  })

  it('the rail "Projetos" button on the project the module was left on does nothing, and does not apply the saved scope', async () => {
    startAt('/projects/w/Pessoal')
    window.localStorage.setItem('tasknexus.v3.projectScope.projects', 'Estudos')
    render(<AppV3 initialTheme="light" />)
    await h1('Pessoal')
    const push = vi.spyOn(window.history, 'pushState')
    const replace = vi.spyOn(window.history, 'replaceState')
    fireEvent.click(screen.getByRole('button', { name: 'Projetos e agentes' }))
    await screen.findByRole('link', { name: /Aprovar/ })
    expect(window.location.pathname).toBe('/projects/w/Pessoal')
    expect(push).not.toHaveBeenCalled()
    expect(replace).not.toHaveBeenCalled()
  })

  it('the rail button does not push a duplicate entry on "Todos" itself', async () => {
    startAt('/projects')
    render(<AppV3 initialTheme="light" />)
    await h1(TODOS)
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

  it('a push link to a terminal session lands on "Todos"', async () => {
    startAt(`/?session=${encodeURIComponent('Pessoal/tn-sandbox::codex')}`)
    render(<AppV3 initialTheme="light" />)
    await waitFor(() => expect(window.location.pathname).toBe('/projects'))
    expect(await h1(TODOS)).toBeTruthy()
  })

  it('/projects/chats (the retired "Todos os chats" screen) redirects to /projects, dropping its query string', async () => {
    startAt('/projects/chats?state=needs_you')
    render(<AppV3 initialTheme="light" />)
    expect(await h1(TODOS)).toBeTruthy()
    expect(window.location.pathname).toBe('/projects')
    expect(window.location.search).toBe('')
    expect(await screen.findByRole('link', { name: /Aprovar/ })).toBeTruthy()
  })

  it('the redirect from /projects/chats replaces the history entry (Back does not return to the retired address)', async () => {
    startAt('/projects/chats')
    const replace = vi.spyOn(window.history, 'replaceState')
    render(<AppV3 initialTheme="light" />)
    await h1(TODOS)
    expect(replace.mock.calls.some((call) => String(call[2]).startsWith('/projects') && !String(call[2]).includes('chats'))).toBe(true)
  })

  it('does not move the focus on the first load of "Todos"', async () => {
    startAt('/projects')
    render(<AppV3 initialTheme="light" />)
    await h1(TODOS)
    expect(document.activeElement).toBe(document.body)
  })
})
