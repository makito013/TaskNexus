// QA edge cases for the "alt+tab" memory of the shell (browser history, "Sem projeto", per-project filters).
// Original header: The "alt+tab" of the shell: clicking a module on the rail brings back the screen it was left on (the route, the tab, the
// filters, "Só quem espera você", the folded folders, "Mostrar arquivados"), and what one module remembers never leaks into
// another. Memory only: a reload starts every module on its entry again.
import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from 'vitest'
import { render, screen, fireEvent, cleanup, waitFor } from '@testing-library/react'
import { api } from '../../services/api.js'
import { chatApi } from '../../services/chatApi.js'
import { workspacesApi } from '../../services/workspacesApi.js'
import { warmArtifactsChunk, warmBoardChunk } from '../../test/warmLazyTabChunks.js'
import AppV3 from './AppV3.jsx'
import { ARTIFACTS, REGISTRY_RESPONSE } from './modules/artifacts/artifactFixtures.js'

class FakeWebSocket {
  constructor() {
    this.readyState = 0
  }

  send() {}

  close() {
    this.readyState = 3
  }
}

const chatMeta = {
  session_key: 'Pessoal/tn-sandbox::claude::k3x9q2', project_ref: 'Pessoal/tn-sandbox', agent_id: 'claude', display_name: 'Revisar o deploy',
  engine: 'chat', origin: 'v3', status: 'idle', live_status: 'idle', pending_permissions: 0, needs_attention: true, model: 'haiku',
  permission_mode: 'default', last_error: null, updated_at: Date.now() / 1000,
}

let registryNow = REGISTRY_RESPONSE
const withoutWorkspace = (key) => ({ ...REGISTRY_RESPONSE, workspaces: REGISTRY_RESPONSE.workspaces.filter((entry) => entry.key !== key) })

const startAt = (url) => window.history.replaceState({}, '', url)
const h1 = (name) => screen.findByRole('heading', { level: 1, name })
const rail = (name) => screen.getByRole('button', { name })
const PROJETOS = 'Projetos e agentes'
const TODOS = 'Projetos e agentes'

// Both lazy modules this file opens are warmed, so no test pays for a cold import on a loaded machine.
beforeAll(() => Promise.all([warmArtifactsChunk(), warmBoardChunk()]))

beforeEach(() => {
  window.localStorage.clear()
  registryNow = REGISTRY_RESPONSE
  vi.stubGlobal('WebSocket', FakeWebSocket)
  vi.stubGlobal('fetch', vi.fn(async (url) => ({ ok: true, status: 200, json: async () => (String(url).includes('/api/artifacts') ? { artifacts: ARTIFACTS } : {}) })))
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  vi.spyOn(api, 'fetchGlobalTasks').mockResolvedValue([])
  vi.spyOn(api, 'fetchCards').mockResolvedValue([])
  vi.spyOn(api, 'fetchBoardColumns').mockResolvedValue([])
  vi.spyOn(api, 'fetchProjects').mockResolvedValue([])
  vi.spyOn(api, 'fetchAgents').mockResolvedValue([{ id: 'claude', nome: 'Claude', ia: 'claude' }])
  vi.spyOn(api, 'fetchActiveSessions').mockResolvedValue({})
  vi.spyOn(api, 'fetchPersistedSessions').mockResolvedValue({})
  vi.spyOn(api, 'fetchNotificationSettings').mockResolvedValue({})
  vi.spyOn(workspacesApi, 'fetchWorkspaces').mockImplementation(async () => registryNow)
  vi.spyOn(chatApi, 'listLiveSessions').mockResolvedValue({})
  vi.spyOn(chatApi, 'listSessions').mockResolvedValue([chatMeta])
  vi.spyOn(chatApi, 'health').mockResolvedValue({})
})

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  window.localStorage.clear()
  startAt('/')
})

describe('AppV3: module memory edge cases (QA)', () => {
  it('browser Back and Forward walk the rail trips without a loop and without changing the memory', async () => {
    const errors = vi.spyOn(console, 'error')
    startAt('/projects/w/Pessoal')
    render(<AppV3 initialTheme="light" />)
    await h1('Pessoal')
    fireEvent.click(rail('Board'))
    await h1('Board')
    fireEvent.click(rail(PROJETOS))
    await h1('Pessoal')
    window.history.back()
    await waitFor(() => expect(window.location.pathname).toBe('/board'))
    await h1('Board')
    window.history.back()
    await waitFor(() => expect(window.location.pathname).toBe('/projects/w/Pessoal'))
    await h1('Pessoal')
    window.history.forward()
    await h1('Board')
    fireEvent.click(rail(PROJETOS))
    await h1('Pessoal')
    expect(window.location.pathname).toBe('/projects/w/Pessoal')
    expect(errors.mock.calls.some((call) => String(call[0]).includes('Maximum update depth'))).toBe(false)
  })

  it('"Sem projeto" is remembered and comes back without being treated as removed', async () => {
    startAt('/projects/unassigned')
    render(<AppV3 initialTheme="light" />)
    await waitFor(() => expect(window.location.pathname).toBe('/projects/unassigned'))
    fireEvent.click(rail('Board'))
    await h1('Board')
    const replace = vi.spyOn(window.history, 'replaceState')
    fireEvent.click(rail(PROJETOS))
    await waitFor(() => expect(window.location.pathname).toBe('/projects/unassigned'))
    expect(replace).not.toHaveBeenCalled()
  })

  it('the Projeto of Projetos does not reach Artefatos, and the search of Artefatos does not reach Projetos or the Board', async () => {
    startAt('/projects/w/Pessoal')
    render(<AppV3 initialTheme="light" />)
    await h1('Pessoal')
    fireEvent.click(rail('Artefatos'))
    await h1('Artefatos')
    // Projetos is on "Pessoal" (the address); Artefatos has a value of its own, and opens on "Todos"
    expect(screen.getByRole('combobox', { name: /^Projeto/ }).textContent).toContain('Todos')
    fireEvent.change(await screen.findByRole('searchbox', { name: 'Buscar artefatos' }, { timeout: 5000 }), { target: { value: 'Q3' } })
    fireEvent.click(screen.getByRole('combobox', { name: /^Projeto/ }))
    fireEvent.click(screen.getByRole('option', { name: /^Estudos/ }))
    await waitFor(() => expect(screen.getByRole('combobox', { name: /^Projeto/ }).textContent).toContain('Estudos'))
    expect(window.localStorage.getItem('tasknexus.v3.projectScope.artifacts')).toBe('.w12')
    expect(window.localStorage.getItem('tasknexus.v3.projectScope.projects')).toBeNull()

    fireEvent.click(rail('Board'))
    await h1('Board')
    expect(screen.getByRole('combobox', { name: /^Projeto/ }).textContent).toContain('Todos')
    fireEvent.click(rail(PROJETOS))
    await h1('Pessoal')
    expect(screen.queryByRole('searchbox', { name: 'Buscar artefatos' })).toBeNull()
  })

  it('a malformed remembered address falls back without an error', async () => {
    startAt('/projects/w/Pessoal')
    render(<AppV3 initialTheme="light" />)
    await h1('Pessoal')
    fireEvent.click(rail('Board'))
    await h1('Board')
    registryNow = { ...REGISTRY_RESPONSE, workspaces: [] }
    fireEvent.click(rail(PROJETOS))
    await waitFor(() => expect(window.location.pathname).toBe('/projects'))
    expect(screen.queryByText('Projeto não encontrado')).toBeNull()
  })
})
