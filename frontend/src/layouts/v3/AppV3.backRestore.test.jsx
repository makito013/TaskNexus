// Leaving a chat with "‹" brings the Projetos screen back as it was: the "Só quem espera você" switch, the Pasta, and the
// folded folders. The screen is unmounted while the chat is open (the node of the search box proves it), so this state lives
// in the view context, not in the screen.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, fireEvent, cleanup, within, waitFor } from '@testing-library/react'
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
const OPEN = { ...meta('Pessoal/tn-sandbox', 'k3x9q2', 'Revisar o deploy'), needs_attention: true }
const SIBLING = meta('Pessoal/lab', 'lab001', 'Chat do lab')
const PERSISTED = {}

const project = (id, key, name) => ({ id, key, name, origin: 'seed', archived: false, primary_locked: false, folders: [{ id, path: `D:\p\${name}`, is_primary: true, position: 0, exists: true }] })
const REGISTRY = {
  seeded: null,
  workspaces: [
    { id: 1, key: 'Pessoal', name: 'Pessoal', origin: 'seed', archived: false, projects: [project(1, 'Pessoal/tn-sandbox', 'tn-sandbox'), project(2, 'Pessoal/lab', 'lab')] },
  ],
}

const startAt = (url) => window.history.replaceState({}, '', url)
const chatHeader = async () => (await screen.findByRole('heading', { level: 1, name: 'Revisar o deploy' })).closest('header')
const nameOf = (name) => (accessible) => accessible === name || accessible.startsWith(`${name},`)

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

describe.each([
  ['"Todos"', '/projects', 'Projetos'],
  ['a workspace', '/projects/w/Pessoal', 'Pessoal'],
])('"‹" back to %s restores the screen', (_label, path, arrowLabel) => {
  it('brings back "Só quem espera você", the Pasta and the folded folder, on a screen mounted anew', async () => {
    startAt(path)
    render(<AppV3 initialTheme="light" />)
    const searchBefore = await screen.findByRole('searchbox', { name: 'Buscar chat' }, { timeout: 5000 })
    await screen.findByRole('region', { name: nameOf('lab') })

    // 1. fold "lab", 2. only who waits for you, 3. pick the folder of the waiting chat
    fireEvent.click(within(screen.getByRole('region', { name: nameOf('lab') })).getByRole('button', { name: /^lab/ }))
    fireEvent.click(screen.getByRole('checkbox', { name: 'Só quem espera você' }))
    fireEvent.click(screen.getByRole('combobox', { name: /^Pasta/ }))
    fireEvent.click(screen.getByRole('option', { name: /^tn-sandbox/ }))

    fireEvent.click(await screen.findByRole('link', { name: /Revisar o deploy/ }))
    const header = await chatHeader()
    expect(searchBefore.isConnected).toBe(false)
    fireEvent.click(within(header).getByRole('button', { name: `Voltar para ${arrowLabel}` }))

    const searchAfter = await screen.findByRole('searchbox', { name: 'Buscar chat' })
    expect(searchAfter).not.toBe(searchBefore)
    expect(screen.getByRole('checkbox', { name: 'Só quem espera você' }).checked).toBe(true)
    expect(screen.getByRole('combobox', { name: /^Pasta/ }).textContent).toContain('tn-sandbox')

    // the fold of "lab" survived too: lift the two filters and it is still folded
    fireEvent.click(screen.getByRole('checkbox', { name: 'Só quem espera você' }))
    fireEvent.click(screen.getByRole('combobox', { name: /^Pasta/ }))
    fireEvent.click(screen.getByRole('option', { name: /^Todas as pastas/ }))
    const lab = await screen.findByRole('region', { name: nameOf('lab') })
    await waitFor(() => expect(within(lab).getByRole('button', { name: /^lab/ }).getAttribute('aria-expanded')).toBe('false'))
  })
})
