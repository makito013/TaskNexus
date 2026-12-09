// With the real routes: the list beside an open chat follows the Projetos scope it was opened from ("Todos": every
// chat; a workspace: that workspace). A direct link or a push link shows the workspace of the chat.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, fireEvent, cleanup, within, act, waitFor } from '@testing-library/react'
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
const ELSEWHERE = meta('Estudos/xis', 'est001', 'Chat de estudo')
const chatPathOf = (chat) => `/projects/chat/${encodeURIComponent(chat.session_key)}`

const project = (id, key, name) => ({ id, key, name, origin: 'seed', archived: false, primary_locked: false, folders: [{ id, path: `D:\\p\\${name}`, is_primary: true, position: 0, exists: true }] })
const REGISTRY = {
  seeded: null,
  workspaces: [
    { id: 1, key: 'Pessoal', name: 'Pessoal', origin: 'seed', archived: false, projects: [project(1, 'Pessoal/tn-sandbox', 'tn-sandbox'), project(2, 'Pessoal/lab', 'lab')] },
    { id: 2, key: 'Estudos', name: 'Estudos', origin: 'user', archived: false, projects: [project(3, 'Estudos/xis', 'xis')] },
  ],
}

const startAt = (url) => window.history.replaceState({}, '', url)
// The list label depends on the project registry, which can arrive after the chat heading (until then the list is the
// one of the folder), so wait for the expected label before reading the list.
const chatList = async (label, title = 'Revisar o deploy') => {
  await screen.findByRole('heading', { level: 1, name: title })
  await waitFor(() => expect(document.querySelector('.v3-chat-list')?.getAttribute('aria-label')).toBe(label))
  return document.querySelector('.v3-chat-list')
}
const linkTexts = (list) => within(list).getAllByRole('link').map((link) => link.textContent)
// Arriving at a chat folds the other folders: open one to reach its rows.
const expandFolder = async (list, name) => {
  fireEvent.click(await within(list).findByRole('button', { name: new RegExp(`^${name}`), expanded: false }))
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
  vi.spyOn(api, 'fetchPersistedSessions').mockResolvedValue({})
  vi.spyOn(api, 'fetchNotificationSettings').mockResolvedValue({})
  vi.spyOn(workspacesApi, 'fetchWorkspaces').mockResolvedValue(REGISTRY)
  vi.spyOn(chatApi, 'listLiveSessions').mockResolvedValue({})
  vi.spyOn(chatApi, 'listSessions').mockResolvedValue([OPEN, SIBLING, ELSEWHERE])
  vi.spyOn(chatApi, 'health').mockResolvedValue({})
})

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  window.localStorage.clear()
  startAt('/')
})

describe('the origin of an open chat decides the list beside it', () => {
  it('a chat opened from a workspace shows that workspace only', async () => {
    startAt('/projects/w/Pessoal')
    render(<AppV3 initialTheme="light" />)
    fireEvent.click(await screen.findByRole('link', { name: /Revisar o deploy/ }))
    const list = await chatList('Chats do projeto')
    expect(list.getAttribute('aria-label')).toBe('Chats do projeto')
    await expandFolder(list, 'lab')
    expect(linkTexts(list).some((text) => text.includes('Chat do lab'))).toBe(true)
    expect(within(list).queryByRole('button', { name: /^xis/ })).toBeNull()
  })

  it('a chat opened from "Todos" shows every chat, and keeps that after a click in the list itself', async () => {
    startAt('/projects')
    render(<AppV3 initialTheme="light" />)
    fireEvent.click(await screen.findByRole('link', { name: /Revisar o deploy/ }))
    let list = await chatList('Chats de todos os projetos')
    expect(list.getAttribute('aria-label')).toBe('Chats de todos os projetos')
    await expandFolder(list, 'xis')
    await expandFolder(list, 'lab')
    expect(linkTexts(list).some((text) => text.includes('Chat de estudo'))).toBe(true)

    fireEvent.click(within(list).getByRole('link', { name: /Chat do lab/ }))
    list = await chatList('Chats de todos os projetos', 'Chat do lab')
    expect(window.location.pathname).toBe(chatPathOf(SIBLING))
    expect(list.getAttribute('aria-label')).toBe('Chats de todos os projetos')
    // picked in the panel: the folder opened before stays open
    expect(linkTexts(list).some((text) => text.includes('Chat de estudo'))).toBe(true)
  })

  it('a direct link shows the workspace of the chat', async () => {
    startAt(chatPathOf(OPEN))
    render(<AppV3 initialTheme="light" />)
    const list = await chatList('Chats do projeto')
    expect(list.getAttribute('aria-label')).toBe('Chats do projeto')
    expect(linkTexts(list).some((text) => text.includes('Chat de estudo'))).toBe(false)
  })

  it('a push link (/?session=) shows the workspace of the chat', async () => {
    startAt(`/?session=${encodeURIComponent(OPEN.session_key)}`)
    render(<AppV3 initialTheme="light" />)
    const list = await chatList('Chats do projeto')
    expect(window.location.pathname).toBe(chatPathOf(OPEN))
    expect(list.getAttribute('aria-label')).toBe('Chats do projeto')
    expect(linkTexts(list).some((text) => text.includes('Chat de estudo'))).toBe(false)
  })
})
