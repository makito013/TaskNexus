// QA for phase 7: destinations the dev suite does not cover (another module, "Todos os chats" with filters,
// the destination following the LAST non-chat screen, and the phone having no arrow).
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, fireEvent, cleanup, within, act } from '@testing-library/react'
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

const meta = (project, suffix, name) => ({
  session_key: `${project}::claude::${suffix}`, project_ref: project, agent_id: 'claude', display_name: name, engine: 'chat',
  origin: 'v3', status: 'idle', live_status: 'idle', pending_permissions: 0, needs_attention: false, model: 'haiku',
  permission_mode: 'default', last_error: null, updated_at: Date.now() / 1000,
})
const OPEN = meta('Pessoal/tn-sandbox', 'k3x9q2', 'Revisar o deploy')
const chatPathOf = (chat) => `/projects/chat/${encodeURIComponent(chat.session_key)}`

const project = (id, key, name) => ({ id, key, name, origin: 'seed', archived: false, primary_locked: false, folders: [{ id, path: `D:\\p\\${name}`, is_primary: true, position: 0, exists: true }] })
const REGISTRY = {
  seeded: null,
  workspaces: [{ id: 1, key: 'Pessoal', name: 'Pessoal', origin: 'seed', archived: false, projects: [project(1, 'Pessoal/tn-sandbox', 'tn-sandbox')] }],
}

const startAt = (url) => window.history.replaceState({}, '', url)
const popTo = (url) => act(() => {
  startAt(url)
  window.dispatchEvent(new PopStateEvent('popstate'))
})
const chatHeader = async (name = 'Revisar o deploy') => (await screen.findByRole('heading', { level: 1, name })).closest('header')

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
  vi.spyOn(chatApi, 'listSessions').mockResolvedValue([OPEN])
  vi.spyOn(chatApi, 'health').mockResolvedValue({})
})

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  window.localStorage.clear()
  startAt('/')
})

describe('QA: back arrow destinations', () => {
  it('"Todos os chats" with filters comes back with the same query string', async () => {
    startAt('/projects/chats?q=deploy')
    render(<AppV3 initialTheme="light" />)
    fireEvent.click(await screen.findByRole('link', { name: /Revisar o deploy/ }, { timeout: 5000 }))
    fireEvent.click(within(await chatHeader()).getByRole('button', { name: 'Voltar para Todos os chats' }))
    expect(window.location.pathname + window.location.search).toBe('/projects/chats?q=deploy')
  })

  it('from another module (Tarefas) it leads back to that module, labelled with its name', async () => {
    startAt('/tasks')
    render(<AppV3 initialTheme="light" />)
    await screen.findByRole('heading', { level: 1 })
    popTo(chatPathOf(OPEN))
    fireEvent.click(within(await chatHeader()).getByRole('button', { name: 'Voltar para Tarefas' }))
    expect(window.location.pathname).toBe('/tasks')
  })

  it('the destination follows the LAST non-chat screen: all chats -> workspace -> chat leads to the workspace', async () => {
    startAt('/projects/chats')
    render(<AppV3 initialTheme="light" />)
    await screen.findByRole('heading', { level: 1, name: 'Todos os chats' })
    popTo('/projects/w/Pessoal')
    await screen.findByRole('heading', { level: 1, name: 'Pessoal' })
    popTo(chatPathOf(OPEN))
    expect(within(await chatHeader()).getByRole('button', { name: 'Voltar para Pessoal' })).toBeTruthy()
  })

  it('after "Todos os chats", a push path (/?session=) leaves neither the arrow nor the list on "Todos os chats"', async () => {
    startAt('/projects/chats')
    render(<AppV3 initialTheme="light" />)
    fireEvent.click(await screen.findByRole('link', { name: /Revisar o deploy/ }, { timeout: 5000 }))
    await chatHeader()
    expect(document.querySelector('.v3-chat-list').getAttribute('aria-label')).toBe('Todos os chats')
    popTo(`/?session=${encodeURIComponent(OPEN.session_key)}`)
    popTo(chatPathOf(OPEN))
    const header = await chatHeader()
    // "/" is no screen: the shell replaces it with the default module (Tarefas), the last screen that is not a chat.
    expect(within(header).getByRole('button', { name: 'Voltar para Tarefas' })).toBeTruthy()
    expect(within(header).queryByRole('button', { name: 'Voltar para Todos os chats' })).toBeNull()
    expect(document.querySelector('.v3-chat-list').getAttribute('aria-label')).toBe('Chats do workspace')
  })

  it('going back and entering another chat never makes the arrow point at a chat', async () => {
    startAt('/projects/chats')
    render(<AppV3 initialTheme="light" />)
    fireEvent.click(await screen.findByRole('link', { name: /Revisar o deploy/ }, { timeout: 5000 }))
    const header = await chatHeader()
    const label = within(header).getByRole('button', { name: /^Voltar para / }).getAttribute('aria-label')
    expect(label).not.toMatch(/Revisar o deploy|Conversa/)
  })
})

describe('QA: phone', () => {
  it('has no "‹" arrow below 768px', async () => {
    const original = window.matchMedia
    window.matchMedia = (query) => ({
      matches: /max-width:\s*767/.test(query), media: query, onchange: null,
      addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {}, dispatchEvent: () => false,
    })
    try {
      startAt(chatPathOf(OPEN))
      render(<AppV3 initialTheme="light" />)
      await screen.findByRole('heading', { level: 1, name: 'Revisar o deploy' })
      const header = (await screen.findByRole('heading', { level: 1, name: 'Revisar o deploy' })).closest('header')
      expect(header.querySelector('.v3-chat-back-arrow')).toBeNull()
      expect(document.querySelector('.v3-chat-back-arrow')).toBeNull()
      expect(screen.getByRole('button', { name: 'Voltar para a lista de chats' })).toBeTruthy()
    } finally {
      window.matchMedia = original
    }
  })
})
