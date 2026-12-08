// The way out of a chat with the real routes (C5 and C6 of the back-navigation architecture): a workspace on the
// Chats tab, a chat opened from it, the path in the chat header, and the trip back, which lands on the same
// workspace, on the same tab, with the heading of the workspace focused. Nothing is mocked but the network.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, fireEvent, cleanup, within, waitFor, act } from '@testing-library/react'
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

const PROJECT = 'Pessoal/tn-sandbox'
const KEY = `${PROJECT}::claude::k3x9q2`
const CHAT_PATH = `/projects/chat/${encodeURIComponent(KEY)}`
const META = {
  session_key: KEY, project_ref: PROJECT, agent_id: 'claude', display_name: 'Revisar o deploy', engine: 'chat', origin: 'v3',
  status: 'idle', live_status: 'idle', pending_permissions: 0, needs_attention: false, model: 'haiku', permission_mode: 'default',
  last_error: null, updated_at: Date.now() / 1000,
}
const folder = { id: 1, path: 'D:\\p\\tn-sandbox', is_primary: true, position: 0, exists: true }
const REGISTRY = {
  seeded: null,
  workspaces: [
    {
      id: 1, key: 'Pessoal', name: 'Pessoal', origin: 'seed', archived: false,
      projects: [{ id: 1, key: PROJECT, name: 'tn-sandbox', origin: 'seed', archived: false, primary_locked: true, folders: [folder] }],
    },
    { id: 2, key: 'Estudos', name: 'Estudos', origin: 'user', archived: false, projects: [] },
  ],
}

const startAt = (url) => window.history.replaceState({}, '', url)
const popTo = (pathname) => act(() => {
  startAt(pathname)
  window.dispatchEvent(new PopStateEvent('popstate'))
})
const h1 = (name) => screen.findByRole('heading', { level: 1, name })
const pathOfChatHeader = async () => within((await h1('Revisar o deploy')).closest('header')).getByRole('navigation', { name: 'Caminho' })

beforeEach(() => {
  window.localStorage.clear()
  vi.stubGlobal('WebSocket', FakeWebSocket)
  vi.spyOn(api, 'fetchGlobalTasks').mockResolvedValue([])
  vi.spyOn(api, 'fetchCards').mockResolvedValue([])
  vi.spyOn(api, 'fetchBoardColumns').mockResolvedValue([])
  vi.spyOn(api, 'fetchProjects').mockResolvedValue([])
  vi.spyOn(api, 'fetchAgents').mockResolvedValue([{ id: 'claude', nome: 'Claude', ia: 'claude' }])
  vi.spyOn(api, 'fetchActiveSessions').mockResolvedValue({})
  vi.spyOn(api, 'fetchPersistedSessions').mockResolvedValue({})
  vi.spyOn(api, 'fetchNotificationSettings').mockResolvedValue({})
  vi.spyOn(workspacesApi, 'fetchWorkspaces').mockResolvedValue(REGISTRY)
  vi.spyOn(chatApi, 'listLiveSessions').mockResolvedValue({})
  vi.spyOn(chatApi, 'listSessions').mockResolvedValue([META])
  vi.spyOn(chatApi, 'health').mockResolvedValue({})
})

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  window.localStorage.clear()
  startAt('/')
})

describe('from a chat opened on the Chats tab of a workspace, back to that workspace (CA05, C6)', () => {
  it('the path names the workspace; its link goes to /projects/w/<key>, on the Chats tab, with the h1 focused', async () => {
    startAt('/projects/w/Pessoal')
    render(<AppV3 initialTheme="light" />)
    await h1('Pessoal')
    expect(screen.getByRole('tab', { name: 'Chats' }).getAttribute('aria-selected')).toBe('true')

    fireEvent.click(await screen.findByRole('link', { name: /Revisar o deploy/ }))
    expect(window.location.pathname).toBe(CHAT_PATH)
    const crumbs = await pathOfChatHeader()
    const workspaceLink = await within(crumbs).findByRole('link', { name: 'Pessoal' })
    expect(workspaceLink.getAttribute('href')).toBe('/projects/w/Pessoal')
    expect(within(crumbs).getByRole('link', { name: 'Projetos' }).getAttribute('href')).toBe('/projects')

    fireEvent.click(workspaceLink)
    expect(window.location.pathname).toBe('/projects/w/Pessoal')
    const heading = await h1('Pessoal')
    await waitFor(() => expect(document.activeElement).toBe(heading))
    expect(screen.getByRole('tab', { name: 'Chats' }).getAttribute('aria-selected')).toBe('true')
  })

  it('"Workspaces" goes to the home and focuses its h1', async () => {
    startAt('/projects/w/Pessoal')
    render(<AppV3 initialTheme="light" />)
    await h1('Pessoal')
    fireEvent.click(await screen.findByRole('link', { name: /Revisar o deploy/ }))
    fireEvent.click(within(await pathOfChatHeader()).getByRole('link', { name: 'Projetos' }))
    expect(window.location.pathname).toBe('/projects')
    const heading = await h1('Projetos e agentes')
    await waitFor(() => expect(document.activeElement).toBe(heading))
  })

  it('a tab other than Chats is the tab the workspace comes back to', async () => {
    startAt('/projects/w/Pessoal')
    render(<AppV3 initialTheme="light" />)
    await h1('Pessoal')
    fireEvent.click(screen.getByRole('tab', { name: 'Artefatos' }))
    // The chat links live on the Chats tab, so the trip to the chat goes through the address (browser history).
    popTo(CHAT_PATH)
    fireEvent.click(await within(await pathOfChatHeader()).findByRole('link', { name: 'Pessoal' }))
    await h1('Pessoal')
    expect(screen.getByRole('tab', { name: 'Artefatos' }).getAttribute('aria-selected')).toBe('true')
  })

  it('a chat opened by a link from nowhere (the address) still leads to the workspace that owns its project', async () => {
    startAt(CHAT_PATH)
    render(<AppV3 initialTheme="light" />)
    const crumbs = await pathOfChatHeader()
    fireEvent.click(await within(crumbs).findByRole('link', { name: 'Pessoal' }))
    expect(window.location.pathname).toBe('/projects/w/Pessoal')
    const heading = await h1('Pessoal')
    await waitFor(() => expect(document.activeElement).toBe(heading))
    expect(screen.getByRole('tab', { name: 'Chats' }).getAttribute('aria-selected')).toBe('true')
  })
})

describe('the focus when the chat is left (C5)', () => {
  it('the browser back button from a chat to the workspace focuses the h1 of the workspace', async () => {
    startAt('/projects/w/Pessoal')
    render(<AppV3 initialTheme="light" />)
    await h1('Pessoal')
    fireEvent.click(await screen.findByRole('link', { name: /Revisar o deploy/ }))
    await pathOfChatHeader()
    popTo('/projects/w/Pessoal')
    const heading = await h1('Pessoal')
    await waitFor(() => expect(document.activeElement).toBe(heading))
  })

  it('opening the chat does not move the focus to a heading of Projetos', async () => {
    startAt('/projects/w/Pessoal')
    render(<AppV3 initialTheme="light" />)
    await h1('Pessoal')
    fireEvent.click(await screen.findByRole('link', { name: /Revisar o deploy/ }))
    await pathOfChatHeader()
    expect(document.activeElement?.closest('.v3-ws-header')).toBeNull()
    expect(document.activeElement).not.toBe(screen.queryByRole('heading', { level: 1, name: 'Projetos' }))
  })

  it('the first load of a chat does not focus anything', async () => {
    startAt(CHAT_PATH)
    render(<AppV3 initialTheme="light" />)
    await pathOfChatHeader()
    expect(document.activeElement).toBe(document.body)
  })

  it('going from one chat to another does not move the focus (the chat looks after its own)', async () => {
    startAt(CHAT_PATH)
    render(<AppV3 initialTheme="light" />)
    await pathOfChatHeader()
    const readsBefore = workspacesApi.fetchWorkspaces.mock.calls.length
    popTo(`/projects/chat/${encodeURIComponent(`${PROJECT}::claude::other1`)}`)
    await waitFor(() => expect(document.querySelector('[data-session-key]').getAttribute('data-session-key')).toContain('other1'))
    expect(document.activeElement).toBe(document.body)
    // CA09: the registry is not read again when the chat changes.
    expect(workspacesApi.fetchWorkspaces.mock.calls.length).toBe(readsBefore)
  })
})
