// Phase 7: the arrow "‹" in the chat header leads to the LAST SCREEN THAT IS NOT A CHAT the user came from
// ("Todos os chats", a workspace with its tab, the "Todos" scope of Projetos). Switching chat from the list beside the chat does
// not change it; a direct link falls back to the workspace of the chat. Nothing is mocked but the network.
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
const SIBLING = meta('Pessoal/lab', 'lab001', 'Chat do lab')
const chatPathOf = (chat) => `/projects/chat/${encodeURIComponent(chat.session_key)}`

const project = (id, key, name) => ({ id, key, name, origin: 'seed', archived: false, primary_locked: false, folders: [{ id, path: `D:\\p\\${name}`, is_primary: true, position: 0, exists: true }] })
const REGISTRY = {
  seeded: null,
  workspaces: [
    { id: 1, key: 'Pessoal', name: 'Pessoal', origin: 'seed', archived: false, projects: [project(1, 'Pessoal/tn-sandbox', 'tn-sandbox'), project(2, 'Pessoal/lab', 'lab')] },
  ],
}

const startAt = (url) => window.history.replaceState({}, '', url)
const popTo = (url) => act(() => {
  startAt(url)
  window.dispatchEvent(new PopStateEvent('popstate'))
})
const chatHeader = async (name = 'Revisar o deploy') => (await screen.findByRole('heading', { level: 1, name })).closest('header')
const arrow = (header, label) => within(header).getByRole('button', { name: `Voltar para ${label}` })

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
  vi.spyOn(chatApi, 'listSessions').mockResolvedValue([OPEN, SIBLING])
  vi.spyOn(chatApi, 'health').mockResolvedValue({})
})

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  window.localStorage.clear()
  startAt('/')
})

describe('the back arrow of the chat header (tablet and desktop)', () => {
  it('from "Todos os chats" it leads back to "Todos os chats"', async () => {
    startAt('/projects/chats')
    render(<AppV3 initialTheme="light" />)
    // The first render of the whole shell is the slowest of the file: give it room when the suite runs in parallel.
    fireEvent.click(await screen.findByRole('link', { name: /Revisar o deploy/ }, { timeout: 5000 }))
    const button = arrow(await chatHeader(), 'Todos os chats')
    expect(button.getAttribute('title')).toBe('Voltar para Todos os chats')
    fireEvent.click(button)
    expect(window.location.pathname).toBe('/projects/chats')
    await screen.findByRole('heading', { level: 1, name: 'Todos os chats' })
  })

  it('from a workspace tab it leads back to that workspace on the same tab', async () => {
    startAt('/projects/w/Pessoal')
    render(<AppV3 initialTheme="light" />)
    await screen.findByRole('heading', { level: 1, name: 'Pessoal' })
    fireEvent.click(screen.getByRole('tab', { name: 'Artefatos' }))
    popTo(chatPathOf(OPEN))
    fireEvent.click(arrow(await chatHeader(), 'Pessoal'))
    expect(window.location.pathname).toBe('/projects/w/Pessoal')
    await screen.findByRole('heading', { level: 1, name: 'Pessoal' })
    expect(screen.getByRole('tab', { name: 'Artefatos' }).getAttribute('aria-selected')).toBe('true')
  })

  it('from the Board it leads back to /board', async () => {
    startAt('/board')
    render(<AppV3 initialTheme="light" />)
    await screen.findByRole('heading', { level: 1, name: 'Board' })
    popTo(chatPathOf(OPEN))
    const back = (await chatHeader()).querySelector('[aria-label^="Voltar"]')
    fireEvent.click(back)
    expect(window.location.pathname).toBe('/board')
  })

  it('from "Todos" it leads back to "Todos"', async () => {
    startAt('/projects')
    render(<AppV3 initialTheme="light" />)
    await screen.findByRole('heading', { level: 1, name: 'Projetos e agentes' })
    popTo(chatPathOf(OPEN))
    fireEvent.click(arrow(await chatHeader(), 'Projetos'))
    expect(window.location.pathname).toBe('/projects')
    await screen.findByRole('heading', { level: 1, name: 'Projetos e agentes' })
  })

  it('switching chat from the list beside the chat keeps the destination (it never walks back chat by chat)', async () => {
    startAt('/projects/chats')
    render(<AppV3 initialTheme="light" />)
    fireEvent.click(await screen.findByRole('link', { name: /Revisar o deploy/ }))
    await chatHeader()
    const list = document.querySelector('.v3-chat-list')
    fireEvent.click(within(list).getByRole('link', { name: /Chat do lab/ }))
    expect(window.location.pathname).toBe(chatPathOf(SIBLING))
    fireEvent.click(arrow(await chatHeader('Chat do lab'), 'Todos os chats'))
    expect(window.location.pathname).toBe('/projects/chats')
  })

  it('a direct link falls back to the workspace of the chat', async () => {
    startAt(chatPathOf(OPEN))
    render(<AppV3 initialTheme="light" />)
    const button = await within(await chatHeader()).findByRole('button', { name: 'Voltar para Pessoal' })
    fireEvent.click(button)
    expect(window.location.pathname).toBe('/projects/w/Pessoal')
  })
})
