// QA of the Projetos arrival (saved scope per device): boot, rail entry, edge cases (C2, C27, C33).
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

import { resetProjectScopeMemoryForTests } from './modules/projects/projectScopeStorage.js'

const SAVED_KEY = 'tasknexus.v3.projectScope.projects'
const GONE_TEXT = 'O projeto que estava selecionado não existe mais. Mostrando todos.'
const railProjects = () => screen.getByRole('button', { name: 'Projetos e agentes' })

describe('AppV3 QA: saved Projetos scope on arrival', () => {
  beforeEach(() => resetProjectScopeMemoryForTests())
  afterEach(() => resetProjectScopeMemoryForTests())

  it('boot at /projects with a saved project replaces (never pushes) to it and keeps the focus on the body', async () => {
    window.localStorage.setItem(SAVED_KEY, 'Estudos')
    startAt('/projects')
    const push = vi.spyOn(window.history, 'pushState')
    const replace = vi.spyOn(window.history, 'replaceState')
    render(<AppV3 initialTheme="light" />)
    await h1('Estudos')
    expect(window.location.pathname).toBe('/projects/w/Estudos')
    expect(push).not.toHaveBeenCalled()
    expect(replace).toHaveBeenCalledTimes(1)
    expect(document.activeElement).toBe(document.body)
  })

  it('boot at /projects/ (trailing slash) applies the saved scope too (C27)', async () => {
    window.localStorage.setItem(SAVED_KEY, 'Estudos')
    startAt('/projects/')
    render(<AppV3 initialTheme="light" />)
    await h1('Estudos')
    expect(window.location.pathname).toBe('/projects/w/Estudos')
  })

  it('from /tasks, the rail "Projetos" applies the saved scope and puts the focus on the project heading (C2)', async () => {
    window.localStorage.setItem(SAVED_KEY, 'Estudos')
    startAt('/tasks')
    render(<AppV3 initialTheme="light" />)
    await h1('Tarefas')
    fireEvent.click(railProjects())
    const heading = await h1('Estudos')
    expect(window.location.pathname).toBe('/projects/w/Estudos')
    await waitFor(() => expect(document.activeElement).toBe(heading))
  })

  it('a saved project that no longer exists stays in "Todos" and does not rewrite the storage', async () => {
    window.localStorage.setItem(SAVED_KEY, 'Gone')
    startAt('/projects')
    const replace = vi.spyOn(window.history, 'replaceState')
    render(<AppV3 initialTheme="light" />)
    await h1(TODOS)
    await screen.findByRole('link', { name: /Aprovar/ })
    expect(window.location.pathname).toBe('/projects')
    expect(replace).not.toHaveBeenCalled()
    expect(window.localStorage.getItem(SAVED_KEY)).toBe('Gone')
    expect(await screen.findByText(GONE_TEXT)).toBeTruthy()
  })

  it('a saved project that is archived (and hidden) says it is gone, once, and keeps the storage', async () => {
    vi.spyOn(workspacesApi, 'fetchWorkspaces').mockResolvedValue({
      seeded: null,
      workspaces: [REGISTRY.workspaces[0], { ...REGISTRY.workspaces[1], archived: true }],
    })
    window.localStorage.setItem(SAVED_KEY, 'Estudos')
    startAt('/projects')
    render(<AppV3 initialTheme="light" />)
    await h1(TODOS)
    expect(await screen.findAllByText(GONE_TEXT)).toHaveLength(1)
    expect(window.location.pathname).toBe('/projects')
    expect(window.localStorage.getItem(SAVED_KEY)).toBe('Estudos')
  })

  it('a saved "Sem projeto" with nothing outside any project says it is gone', async () => {
    window.localStorage.setItem(SAVED_KEY, '__none')
    startAt('/projects')
    render(<AppV3 initialTheme="light" />)
    await h1(TODOS)
    expect(await screen.findByText(GONE_TEXT)).toBeTruthy()
  })

  it('nothing saved, or "Todos" saved, says nothing about a gone project', async () => {
    window.localStorage.setItem(SAVED_KEY, '')
    startAt('/projects')
    render(<AppV3 initialTheme="light" />)
    await h1(TODOS)
    await screen.findByRole('link', { name: /Aprovar/ })
    expect(screen.queryByText(GONE_TEXT)).toBeNull()
  })

  it('an unusable stored value (not a safe key) is ignored: stays in "Todos"', async () => {
    window.localStorage.setItem(SAVED_KEY, 'a/b')
    startAt('/projects')
    render(<AppV3 initialTheme="light" />)
    await h1(TODOS)
    await screen.findByRole('link', { name: /Aprovar/ })
    expect(window.location.pathname).toBe('/projects')
  })

  it('a popstate back to /projects after the one-shot was spent does not apply the saved scope (C27)', async () => {
    window.localStorage.setItem(SAVED_KEY, 'Estudos')
    startAt('/projects')
    render(<AppV3 initialTheme="light" />)
    await h1('Estudos')
    popTo('/projects')
    await h1(TODOS)
    await screen.findByRole('link', { name: /Aprovar/ })
    // the one-shot is spent: a popstate back to /projects stays in "Todos" (popTo itself calls replaceState to fake the address)
    popTo('/projects/w/Pessoal')
    await h1('Pessoal')
    popTo('/projects')
    await h1(TODOS)
    const replace = vi.spyOn(window.history, 'replaceState')
    await screen.findByRole('link', { name: /Aprovar/ })
    expect(replace).not.toHaveBeenCalled()
    expect(window.location.pathname).toBe('/projects')
  })

  it('storage that throws on read and write: Todos opens, choosing a project still navigates, no crash', async () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new Error('denied') })
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('denied') })
    startAt('/projects')
    render(<AppV3 initialTheme="light" />)
    await h1(TODOS)
    await screen.findByRole('link', { name: /Aprovar/ })
    await pickScope('Pessoal')
    expect(await h1('Pessoal')).toBeTruthy()
    expect(window.location.pathname).toBe('/projects/w/Pessoal')
  })

  it('the memory backs up a failing storage: a project chosen is applied on the next entry from another module', async () => {
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('denied') })
    startAt('/projects')
    render(<AppV3 initialTheme="light" />)
    await screen.findByRole('link', { name: /Aprovar/ })
    await pickScope('Estudos')
    await h1('Estudos')
    fireEvent.click(screen.getByRole('button', { name: 'Tarefas' }))
    await h1('Tarefas')
    fireEvent.click(railProjects())
    await h1('Estudos')
    expect(window.location.pathname).toBe('/projects/w/Estudos')
  })

  it('zero projects: "Todos" opens without error and the saved scope is not applied', async () => {
    vi.spyOn(workspacesApi, 'fetchWorkspaces').mockResolvedValue({ seeded: null, workspaces: [] })
    vi.spyOn(api, 'fetchPersistedSessions').mockResolvedValue({})
    window.localStorage.setItem(SAVED_KEY, 'Pessoal')
    startAt('/projects')
    render(<AppV3 initialTheme="light" />)
    await h1(TODOS)
    await waitFor(() => expect(screen.getByRole('combobox', { name: /^Projeto/ })).toBeTruthy())
    expect(window.location.pathname).toBe('/projects')
  })

  it('/projects/chats by URL still opens "Todos os chats" and the rail goes back to "Todos" without applying the saved scope', async () => {
    window.localStorage.setItem(SAVED_KEY, 'Estudos')
    startAt('/projects/chats')
    render(<AppV3 initialTheme="light" />)
    await h1('Todos os chats')
    const replace = vi.spyOn(window.history, 'replaceState')
    fireEvent.click(railProjects())
    await h1(TODOS)
    expect(window.location.pathname).toBe('/projects')
    expect(replace).not.toHaveBeenCalled()
  })
})

describe('AppV3 QA: someone waiting in another project (CA07, C37)', () => {
  beforeEach(() => resetProjectScopeMemoryForTests())
  afterEach(() => resetProjectScopeMemoryForTests())

  it('inside a project, says how many wait elsewhere and one click shows "Todos"', async () => {
    startAt('/projects/w/Estudos')
    render(<AppV3 initialTheme="light" />)
    await h1('Estudos')
    const notice = await screen.findByRole('button', { name: '1 esperando você em outro projeto. Mostrar todos.' })
    expect(notice.textContent).toContain('1 esperando você em outro projeto')
    fireEvent.click(notice)
    await h1(TODOS)
    expect(window.location.pathname).toBe('/projects')
    expect(window.localStorage.getItem(SAVED_KEY)).toBe('')
  })

  it('does not show when the one who waits is in the project being shown', async () => {
    startAt('/projects/w/Pessoal')
    render(<AppV3 initialTheme="light" />)
    await h1('Pessoal')
    await screen.findByRole('link', { name: /Aprovar/ })
    expect(screen.queryByRole('button', { name: /esperando você em outro/ })).toBeNull()
  })

  it('does not show in "Todos"', async () => {
    startAt('/projects')
    render(<AppV3 initialTheme="light" />)
    await h1(TODOS)
    await screen.findByRole('link', { name: /Aprovar/ })
    expect(screen.queryByRole('button', { name: /esperando você em outro/ })).toBeNull()
  })

  it('counts the people and says "outros projetos" when they wait in more than one', async () => {
    vi.spyOn(api, 'fetchPersistedSessions').mockResolvedValue({
      ...PERSISTED,
      'Estudos/x::claude': { display_name: 'Revisar', needs_attention: true },
      'Pessoal/tn-sandbox::codex': { display_name: 'Outro', needs_attention: true },
    })
    vi.spyOn(workspacesApi, 'fetchWorkspaces').mockResolvedValue({
      seeded: null,
      workspaces: [
        REGISTRY.workspaces[0],
        {
          ...REGISTRY.workspaces[1],
          projects: [{ id: 2, key: 'Estudos/x', name: 'x', origin: 'user', archived: false, primary_locked: false, folders: [folder(2, 'D:/p/x')] }],
        },
        { id: 3, key: 'Livre', name: 'Livre', origin: 'user', archived: false, projects: [] },
      ],
    })
    startAt('/projects/w/Livre')
    render(<AppV3 initialTheme="light" />)
    await h1('Livre')
    expect(await screen.findByRole('button', { name: '3 esperando você em outros projetos. Mostrar todos.' })).toBeTruthy()
  })
})
