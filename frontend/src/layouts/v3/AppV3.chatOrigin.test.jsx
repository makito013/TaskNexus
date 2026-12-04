// Phase 5 with the real routes: the list beside an open chat depends on where the chat was opened from. From a
// workspace it is that workspace; from "Todos os chats" it is every chat; by a direct link it is the workspace of the
// chat. The origin survives opening another chat from the list itself, and is forgotten once the user leaves the chat.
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
const chatList = async () => {
  await screen.findByRole('heading', { level: 1, name: 'Revisar o deploy' })
  return document.querySelector('.v3-chat-list')
}
const linkTexts = (list) => within(list).getAllByRole('link').map((link) => link.textContent)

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
    const list = await chatList()
    expect(list.getAttribute('aria-label')).toBe('Chats do workspace')
    expect(linkTexts(list).some((text) => text.includes('Chat do lab'))).toBe(true)
    expect(linkTexts(list).some((text) => text.includes('Chat de estudo'))).toBe(false)
  })

  it('a chat opened from "Todos os chats" shows every chat, and keeps showing them after a click in the list itself', async () => {
    startAt('/projects/chats')
    render(<AppV3 initialTheme="light" />)
    fireEvent.click(await screen.findByRole('link', { name: /Revisar o deploy/ }))
    let list = await chatList()
    expect(list.getAttribute('aria-label')).toBe('Todos os chats')
    expect(linkTexts(list).some((text) => text.includes('Chat de estudo'))).toBe(true)

    fireEvent.click(within(list).getByRole('link', { name: /Chat de estudo/ }))
    await screen.findByRole('heading', { level: 1, name: 'Chat de estudo' })
    expect(window.location.pathname).toBe(chatPathOf(ELSEWHERE))
    list = document.querySelector('.v3-chat-list')
    expect(list.getAttribute('aria-label')).toBe('Todos os chats')
    expect(linkTexts(list).some((text) => text.includes('Revisar o deploy'))).toBe(true)
  })

  it('a direct link shows the workspace of the chat', async () => {
    startAt(chatPathOf(OPEN))
    render(<AppV3 initialTheme="light" />)
    const list = await chatList()
    expect(list.getAttribute('aria-label')).toBe('Chats do workspace')
    expect(linkTexts(list).some((text) => text.includes('Chat de estudo'))).toBe(false)
  })

  it('a push link (/?session=) shows the workspace of the chat', async () => {
    startAt(`/?session=${encodeURIComponent(OPEN.session_key)}`)
    render(<AppV3 initialTheme="light" />)
    const list = await chatList()
    expect(window.location.pathname).toBe(chatPathOf(OPEN))
    expect(list.getAttribute('aria-label')).toBe('Chats do workspace')
    expect(linkTexts(list).some((text) => text.includes('Chat de estudo'))).toBe(false)
  })

  it('only "Todos os chats" marks "all": reaching a chat by the address after it lists the workspace of the chat', async () => {
    startAt('/projects/chats')
    render(<AppV3 initialTheme="light" />)
    fireEvent.click(await screen.findByRole('link', { name: /Chat do lab/ }))
    await screen.findByRole('heading', { level: 1, name: 'Chat do lab' })
    act(() => {
      startAt('/')
      window.dispatchEvent(new PopStateEvent('popstate'))
    })
    act(() => {
      startAt(chatPathOf(OPEN))
      window.dispatchEvent(new PopStateEvent('popstate'))
    })
    const list = await chatList()
    expect(list.getAttribute('aria-label')).toBe('Chats do workspace')
    expect(linkTexts(list).some((text) => text.includes('Chat de estudo'))).toBe(false)
  })

  it('forgets "Todos os chats" once the user leaves the chat for a workspace', async () => {
    startAt('/projects/chats')
    render(<AppV3 initialTheme="light" />)
    fireEvent.click(await screen.findByRole('link', { name: /Revisar o deploy/ }))
    await chatList()
    fireEvent.click(within(document.querySelector('.v3-chat-header')).getByRole('link', { name: 'Pessoal' }))
    await screen.findByRole('heading', { level: 1, name: 'Pessoal' })
    fireEvent.click(await screen.findByRole('link', { name: /Chat do lab/ }))
    const list = await screen.findByRole('navigation', { name: 'Chats do workspace' })
    expect(linkTexts(list).some((text) => text.includes('Chat de estudo'))).toBe(false)
  })

  it('back to "Todos os chats" with the browser and into another chat lists everything again', async () => {
    startAt('/projects/chats')
    render(<AppV3 initialTheme="light" />)
    fireEvent.click(await screen.findByRole('link', { name: /Revisar o deploy/ }))
    await chatList()
    act(() => {
      startAt('/projects/chats')
      window.dispatchEvent(new PopStateEvent('popstate'))
    })
    fireEvent.click(await screen.findByRole('link', { name: /Chat do lab/ }))
    await screen.findByRole('heading', { level: 1, name: 'Chat do lab' })
    expect(document.querySelector('.v3-chat-list').getAttribute('aria-label')).toBe('Todos os chats')
  })
})
