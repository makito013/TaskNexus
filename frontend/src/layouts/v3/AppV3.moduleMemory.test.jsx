// The "alt+tab" of the shell: clicking a module on the rail brings back the screen it was left on (the route, the tab, the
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

describe('AppV3: each module comes back as it was left', () => {
  it('Projetos and the Board keep their own state across the rail, and nothing leaks from one to the other', async () => {
    const errors = vi.spyOn(console, 'error')
    startAt('/projects/w/Pessoal')
    render(<AppV3 initialTheme="light" />)
    await h1('Pessoal')
    fireEvent.click(await screen.findByRole('checkbox', { name: 'Só quem espera você' }))
    const push = vi.spyOn(window.history, 'pushState')
    const replace = vi.spyOn(window.history, 'replaceState')

    fireEvent.click(rail('Board'))
    await h1('Board')
    expect(window.location.pathname).toBe('/board')
    expect(screen.getByRole('checkbox', { name: 'Mostrar arquivados' }).checked).toBe(false)
    fireEvent.click(screen.getByRole('checkbox', { name: 'Mostrar arquivados' }))

    fireEvent.click(rail(PROJETOS))
    const heading = await h1('Pessoal')
    expect(window.location.pathname).toBe('/projects/w/Pessoal')
    expect((await screen.findByRole('checkbox', { name: 'Só quem espera você' })).checked).toBe(true)
    expect(screen.getByRole('checkbox', { name: 'Mostrar arquivados' }).checked).toBe(false)
    expect(document.activeElement).toBe(heading)

    fireEvent.click(rail('Board'))
    await h1('Board')
    expect(screen.getByRole('checkbox', { name: 'Mostrar arquivados' }).checked).toBe(true)
    expect(document.activeElement).toBe(screen.getByRole('heading', { level: 1, name: 'Board' }))

    // three trips: three entries, never a replace, and no render loop
    expect(push).toHaveBeenCalledTimes(3)
    expect(replace).not.toHaveBeenCalled()
    expect(errors.mock.calls.some((call) => String(call[0]).includes('Maximum update depth'))).toBe(false)
  })

  it('Artefatos is the third module of the memory: Projetos, Board and Artefatos each come back as they were left (CA13, CA15)', async () => {
    const errors = vi.spyOn(console, 'error')
    startAt('/projects/w/Pessoal')
    render(<AppV3 initialTheme="light" />)
    await h1('Pessoal')
    fireEvent.click(await screen.findByRole('checkbox', { name: 'Só quem espera você' }))

    fireEvent.click(rail('Artefatos'))
    await h1('Artefatos')
    expect(window.location.pathname).toBe('/artifacts')
    // the module opens with no filter, whatever Projetos was showing
    expect(screen.getByRole('combobox', { name: /^Projeto/ }).textContent).toContain('Todos')
    expect(screen.getByRole('checkbox', { name: 'Mostrar arquivados' }).checked).toBe(false)
    const search = await screen.findByRole('searchbox', { name: 'Buscar artefatos' }, { timeout: 5000 })
    fireEvent.change(search, { target: { value: 'Q3' } })
    fireEvent.click(screen.getByRole('checkbox', { name: 'Mostrar arquivados' }))

    fireEvent.click(rail('Board'))
    await h1('Board')
    expect(screen.getByRole('checkbox', { name: 'Mostrar arquivados' }).checked).toBe(false)

    const replace = vi.spyOn(window.history, 'replaceState')
    fireEvent.click(rail('Artefatos'))
    const heading = await h1('Artefatos')
    expect(document.activeElement).toBe(heading)
    const searchAfter = await screen.findByRole('searchbox', { name: 'Buscar artefatos' }, { timeout: 5000 })
    expect(searchAfter).not.toBe(search)
    expect(searchAfter.value).toBe('Q3')
    expect(screen.getByRole('checkbox', { name: 'Mostrar arquivados' }).checked).toBe(true)

    fireEvent.click(rail(PROJETOS))
    await h1('Pessoal')
    expect((await screen.findByRole('checkbox', { name: 'Só quem espera você' })).checked).toBe(true)
    expect(replace).not.toHaveBeenCalled()
    expect(errors.mock.calls.some((call) => String(call[0]).includes('Maximum update depth'))).toBe(false)
  })

  it('clicking the module already on the remembered screen does nothing (no entry, no replace)', async () => {
    startAt('/projects/w/Pessoal')
    window.localStorage.setItem('tasknexus.v3.projectScope.projects', 'Pessoal')
    render(<AppV3 initialTheme="light" />)
    await h1('Pessoal')
    const push = vi.spyOn(window.history, 'pushState')
    const replace = vi.spyOn(window.history, 'replaceState')
    fireEvent.click(rail(PROJETOS))
    await screen.findByRole('checkbox', { name: 'Só quem espera você' })
    expect(window.location.pathname).toBe('/projects/w/Pessoal')
    expect(push).not.toHaveBeenCalled()
    expect(replace).not.toHaveBeenCalled()
  })

  it('"Todos" is remembered too: Projetos comes back on it, not on the project saved on the device', async () => {
    startAt('/projects')
    window.localStorage.setItem('tasknexus.v3.projectScope.projects', 'Pessoal')
    render(<AppV3 initialTheme="light" />)
    // the very first arrival applies the saved scope; leave it on purpose for "Todos"
    await h1('Pessoal')
    fireEvent.click(await screen.findByRole('combobox', { name: /^Projeto/ }))
    fireEvent.click(screen.getByRole('option', { name: /^Todos/ }))
    await h1(TODOS)
    fireEvent.click(rail('Board'))
    await h1('Board')
    const replace = vi.spyOn(window.history, 'replaceState')
    fireEvent.click(rail(PROJETOS))
    await h1(TODOS)
    expect(window.location.pathname).toBe('/projects')
    expect(replace).not.toHaveBeenCalled()
  })

  it('the saved scope only decides the entry of a module nobody has left yet', async () => {
    startAt('/tasks')
    window.localStorage.setItem('tasknexus.v3.projectScope.projects', '.w12')
    render(<AppV3 initialTheme="light" />)
    await h1('Tarefas')
    fireEvent.click(rail(PROJETOS))
    await h1('Estudos')
    expect(window.location.pathname).toBe('/projects/w/.w12')
  })

  it('a reload forgets the memory: the module opens on its entry again', async () => {
    startAt('/projects/w/Pessoal')
    const first = render(<AppV3 initialTheme="light" />)
    await h1('Pessoal')
    fireEvent.click(rail('Board'))
    await h1('Board')
    first.unmount()

    render(<AppV3 initialTheme="light" />)
    await h1('Board')
    fireEvent.click(rail(PROJETOS))
    await h1(TODOS)
    expect(window.location.pathname).toBe('/projects')
  })
})

describe('AppV3: the rail from inside a chat', () => {
  async function openChatFromPessoal() {
    startAt('/projects/w/Pessoal')
    render(<AppV3 initialTheme="light" />)
    await h1('Pessoal')
    fireEvent.click(await screen.findByRole('link', { name: /Revisar o deploy/ }, { timeout: 5000 }))
    await h1('Revisar o deploy')
    expect(window.location.pathname).toContain('/projects/chat/')
  }

  it('"Projetos" leads to the last screen of Projetos that is not a chat', async () => {
    await openChatFromPessoal()
    const replace = vi.spyOn(window.history, 'replaceState')
    fireEvent.click(rail(PROJETOS))
    await h1('Pessoal')
    expect(window.location.pathname).toBe('/projects/w/Pessoal')
    expect(replace).not.toHaveBeenCalled()
  })

  it('"Board" leads to the Board', async () => {
    await openChatFromPessoal()
    fireEvent.click(rail('Board'))
    await h1('Board')
    expect(window.location.pathname).toBe('/board')
  })

  it('a chat opened from the Board is never what "Projetos" brings back', async () => {
    startAt('/projects/w/Pessoal')
    render(<AppV3 initialTheme="light" />)
    await h1('Pessoal')
    fireEvent.click(rail('Board'))
    await h1('Board')
    window.history.pushState({}, '', '/projects/chat/Pessoal%2Ftn-sandbox%3A%3Aclaude%3A%3Ak3x9q2')
    window.dispatchEvent(new PopStateEvent('popstate'))
    await h1('Revisar o deploy')
    fireEvent.click(rail(PROJETOS))
    await h1('Pessoal')
    expect(window.location.pathname).toBe('/projects/w/Pessoal')
  })
})

describe('AppV3: a remembered location that does not exist any more', () => {
  it('falls back to "Todos" without an error, with one replace and no loop', async () => {
    startAt('/projects/w/.w12')
    render(<AppV3 initialTheme="light" />)
    await h1('Estudos')
    fireEvent.click(rail('Board'))
    await h1('Board')

    registryNow = withoutWorkspace('.w12')
    const replace = vi.spyOn(window.history, 'replaceState')
    fireEvent.click(rail(PROJETOS))
    await h1(TODOS)
    await waitFor(() => expect(window.location.pathname).toBe('/projects'))
    expect(screen.queryByText('Projeto não encontrado')).toBeNull()
    expect(replace.mock.calls.filter((call) => String(call[2]) === '/projects')).toHaveLength(1)
    expect(replace).toHaveBeenCalledTimes(1)
    // and the memory now points to "Todos": the next trip does not retry the dead address
    fireEvent.click(rail('Board'))
    await h1('Board')
    fireEvent.click(rail(PROJETOS))
    await h1(TODOS)
    expect(window.location.pathname).toBe('/projects')
    expect(replace).toHaveBeenCalledTimes(1)
  })

  it('a direct link to a project that does not exist still says so', async () => {
    startAt('/projects/w/Gone')
    render(<AppV3 initialTheme="light" />)
    expect(await screen.findByText('Projeto não encontrado', { selector: 'h2' }, { timeout: 5000 })).toBeTruthy()
    expect(window.location.pathname).toBe('/projects/w/Gone')
  })
})
