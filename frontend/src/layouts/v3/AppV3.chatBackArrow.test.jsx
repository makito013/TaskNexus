// Phase 7: the arrow "‹" in the chat header leads to the LAST SCREEN THAT IS NOT A CHAT the user came from
// (a workspace with its tab, the "Todos" scope of Projetos). Switching chat from the list beside the chat does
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
  it('from a chat opened on the "Todos" list it leads back to "Todos"', async () => {
    startAt('/projects')
    render(<AppV3 initialTheme="light" />)
    // The first render of the whole shell is the slowest of the file: give it room when the suite runs in parallel.
    fireEvent.click(await screen.findByRole('link', { name: /Revisar o deploy/ }, { timeout: 5000 }))
    const button = arrow(await chatHeader(), 'Projetos')
    expect(button.getAttribute('title')).toBe('Voltar para Projetos')
    fireEvent.click(button)
    expect(window.location.pathname).toBe('/projects')
    await screen.findByRole('heading', { level: 1, name: 'Projetos e agentes' })
  })

  it('from a project it leads back to that project', async () => {
    startAt('/projects/w/Pessoal')
    render(<AppV3 initialTheme="light" />)
    await screen.findByRole('heading', { level: 1, name: 'Pessoal' })
    popTo(chatPathOf(OPEN))
    fireEvent.click(arrow(await chatHeader(), 'Pessoal'))
    expect(window.location.pathname).toBe('/projects/w/Pessoal')
    await screen.findByRole('heading', { level: 1, name: 'Pessoal' })
  })

  it('from Artefatos it leads back to /artifacts, named "Artefatos"', async () => {
    startAt('/artifacts')
    render(<AppV3 initialTheme="light" />)
    await screen.findByRole('heading', { level: 1, name: 'Artefatos' })
    popTo(chatPathOf(OPEN))
    const back = arrow(await chatHeader(), 'Artefatos')
    expect(back.getAttribute('title')).toBe('Voltar para Artefatos')
    fireEvent.click(back)
    expect(window.location.pathname).toBe('/artifacts')
    await screen.findByRole('heading', { level: 1, name: 'Artefatos' })
  })

  it('after "Citar no chat" on Artefatos it opens the chat and leads back to /artifacts', async () => {
    const cited = {
      artifact_id: 'a1', project_id: 'Pessoal/tn-sandbox', title: 'Relatório Q3', type: 'md', path: 'docs/q3.md',
      description: '', created_at: 1, updated_at: 1, exists: true,
    }
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, status: 200, json: async () => ({ artifacts: [cited] }) })))
    vi.spyOn(chatApi, 'listSessions').mockResolvedValue([OPEN])
    startAt('/artifacts')
    render(<AppV3 initialTheme="light" />)
    fireEvent.click(await screen.findByRole('button', { name: 'Ações de Relatório Q3' }, { timeout: 5000 }))
    fireEvent.click(screen.getByRole('menuitem', { name: 'Citar no chat' }))
    const back = arrow(await chatHeader(), 'Artefatos')
    expect(window.location.pathname).toBe(chatPathOf(OPEN))
    fireEvent.click(back)
    expect(window.location.pathname).toBe('/artifacts')
    await screen.findByRole('heading', { level: 1, name: 'Artefatos' })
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
    startAt('/projects')
    render(<AppV3 initialTheme="light" />)
    fireEvent.click(await screen.findByRole('link', { name: /Revisar o deploy/ }))
    await chatHeader()
    const list = document.querySelector('.v3-chat-list')
    // arriving at the chat folds the other folders
    fireEvent.click(await within(list).findByRole('button', { name: /^lab/, expanded: false }))
    fireEvent.click(within(list).getByRole('link', { name: /Chat do lab/ }))
    expect(window.location.pathname).toBe(chatPathOf(SIBLING))
    fireEvent.click(arrow(await chatHeader('Chat do lab'), 'Projetos'))
    expect(window.location.pathname).toBe('/projects')
  })

  it('a direct link falls back to the workspace of the chat', async () => {
    startAt(chatPathOf(OPEN))
    render(<AppV3 initialTheme="light" />)
    const button = await within(await chatHeader()).findByRole('button', { name: 'Voltar para Pessoal' })
    fireEvent.click(button)
    expect(window.location.pathname).toBe('/projects/w/Pessoal')
  })
})
