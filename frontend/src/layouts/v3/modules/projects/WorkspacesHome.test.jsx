// Level 1 of Projetos: the Workspaces home. Cards by default, a Lista on request (remembered), a badge only
// where someone waits, links that navigate with `goTo` on a plain click, the empty / failure states, the
// "Novo workspace" dialog, the island action, and the proof that nothing but GETs leaves the screen.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, fireEvent, waitFor, within, cleanup } from '@testing-library/react'
import { api } from '../../../../services/api.js'
import { workspacesApi } from '../../../../services/workspacesApi.js'
import { installDialogElementStub } from '../../../../test/dialogElementStub.js'
import { IslandProvider } from '../../IslandContext.jsx'
import { ProjectsViewProvider } from '../../ProjectsViewContext.jsx'
import { INERT_SESSIONS, ProjectsSessionsContext } from '../../sessions/useProjectsSessions.js'
import WorkspacesHome from './WorkspacesHome.jsx'
import { VIEW_MODE_STORAGE_KEY } from './workspacesViewMode.js'

installDialogElementStub()

const folder = (id, path) => ({ id, path, is_primary: true, position: 0, exists: true })
const project = (id, key, name, extra = {}) => ({
  id, key, name, origin: 'seed', archived: false, primary_locked: true, folders: [folder(id, `D:\\projetos\\${key}`)], ...extra,
})
const workspace = (id, key, name, projects = [], extra = {}) => ({ id, key, name, origin: 'seed', archived: false, projects, ...extra })

const REGISTRY = {
  seeded: null,
  workspaces: [
    workspace(1, 'Pessoal', 'Pessoal', [project(1, 'Pessoal/tn-sandbox', 'tn-sandbox'), project(2, 'Pessoal/dotfiles', 'dotfiles')]),
    workspace(2, 'Estudos', 'Estudos', [project(3, 'Estudos/x', 'x')]),
    workspace(3, 'Velho', 'Velho', [], { archived: true }),
  ],
}
const AGENTS = [{ id: 'claude', nome: 'Claude', ia: 'claude' }, { id: 'codex', nome: 'Codex', ia: 'codex' }]
const PERSISTED = {
  'Pessoal/tn-sandbox::claude': { display_name: 'Aprovar migração', needs_attention: true },
  'Pessoal/dotfiles::codex': { display_name: 'Ajustar zsh', needs_attention: false },
  'Estudos/x::claude': { display_name: 'Ler o paper', needs_attention: false },
}
const ACTIVE = { 'Pessoal/dotfiles::codex': { status: 'running', connected: true, needs_attention: false } }

function mockData({ registry = REGISTRY, persisted = PERSISTED, active = ACTIVE } = {}) {
  vi.spyOn(workspacesApi, 'fetchWorkspaces').mockResolvedValue(registry)
  vi.spyOn(api, 'fetchAgents').mockResolvedValue(AGENTS)
  vi.spyOn(api, 'fetchCards').mockResolvedValue([])
  vi.spyOn(api, 'fetchBoardColumns').mockResolvedValue([])
  vi.spyOn(api, 'fetchActiveSessions').mockResolvedValue(active)
  vi.spyOn(api, 'fetchPersistedSessions').mockResolvedValue(persisted)
}

async function renderHome({ sessions = {}, ...data } = {}) {
  mockData(data)
  const goTo = vi.fn()
  const reports = []
  const element = (
    <IslandProvider value={(report) => reports.push(report)}>
      <ProjectsSessionsContext.Provider value={{ ...INERT_SESSIONS, goTo, ...sessions }}>
        <ProjectsViewProvider>
          <WorkspacesHome />
        </ProjectsViewProvider>
      </ProjectsSessionsContext.Provider>
    </IslandProvider>
  )
  const utils = render(element)
  await waitFor(() => expect(screen.queryByText('Carregando projetos…')).toBeNull())
  return { ...utils, goTo, reports, lastReport: () => reports.filter(Boolean).at(-1), element }
}

const itemNames = () => [...document.querySelectorAll('[aria-label="Workspaces"] > li')].map((li) => li.textContent)

beforeEach(() => {
  window.localStorage.clear()
})
afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  window.localStorage.clear()
  document.title = ''
})

describe('Workspaces home', () => {
  it('renders the h1, the meta line and one card per workspace, with Cards selected by default', async () => {
    await renderHome()
    expect(screen.getAllByRole('heading', { level: 1 })).toHaveLength(1)
    expect(screen.getByRole('heading', { level: 1, name: 'Workspaces' }).getAttribute('tabindex')).toBe('-1')
    expect(document.title).toBe('Projetos · TaskNexus')
    expect(document.querySelector('.v3-ws-home__meta').textContent).toBe('2 workspaces · 3 chats · 1 esperando você — ver')
    expect(screen.getByRole('button', { name: 'Cards' }).getAttribute('aria-pressed')).toBe('true')
    expect(screen.getByRole('button', { name: 'Lista' }).getAttribute('aria-pressed')).toBe('false')
    expect(document.querySelector('.v3-ws-grid')).toBeTruthy()
    // the one that waits comes first; the archived one is hidden
    const links = within(screen.getByRole('list', { name: 'Workspaces' })).getAllByRole('link')
    expect(links.map((link) => link.getAttribute('href'))).toEqual(['/projects/w/Pessoal', '/projects/w/Estudos'])
  })

  it('has the "Workspaces | Todos os chats" navigation, with Workspaces as the current page (CA03)', async () => {
    const { goTo } = await renderHome()
    const nav = screen.getByRole('navigation', { name: 'Projetos' })
    expect(within(nav).getByRole('link', { name: 'Workspaces' }).getAttribute('aria-current')).toBe('page')
    const all = within(nav).getByRole('link', { name: /Todos os chats/ })
    expect(all.getAttribute('href')).toBe('/projects/chats')
    expect(all.getAttribute('aria-current')).toBeNull()
    fireEvent.click(all)
    expect(goTo).toHaveBeenCalledWith('/projects/chats')
  })

  it('the "N esperando você — ver" link goes to the list filtered by who waits (CA04)', async () => {
    const { goTo } = await renderHome()
    const link = screen.getByRole('link', { name: '1 esperando você — ver' })
    expect(link.getAttribute('href')).toBe('/projects/chats?state=needs_you')
    fireEvent.click(link)
    expect(goTo).toHaveBeenCalledWith('/projects/chats?state=needs_you')
  })

  it('keeps plain text when nobody waits', async () => {
    await renderHome({ persisted: { 'Estudos/x::claude': { display_name: 'Ler', needs_attention: false } }, active: {} })
    expect(document.querySelector('.v3-ws-home__meta').textContent).toBe('2 workspaces · 1 chat · 0 esperando você')
    expect(screen.queryByRole('link', { name: /esperando você — ver/ })).toBeNull()
  })

  it('shows the counts with readable labels and the project tags', async () => {
    await renderHome()
    const card = screen.getByRole('link', { name: /Pessoal/ })
    expect(within(card).getByText('2 projetos')).toBeTruthy()
    expect(within(card).getByText('2 chats')).toBeTruthy()
    expect(within(card).getByText('1 rodando')).toBeTruthy()
    expect(within(card).getByText('tn-sandbox')).toBeTruthy()
    expect(card.getAttribute('aria-label')).toBeNull()
  })

  it('shows the badge only on the workspace where someone waits', async () => {
    await renderHome()
    expect(within(screen.getByRole('link', { name: /Pessoal/ })).getByText('1 esperando você')).toBeTruthy()
    expect(within(screen.getByRole('link', { name: /Estudos/ })).queryByText(/esperando você/)).toBeNull()
  })

  it('shows "Sem atividade registrada" without a chat time and the relative time with one', async () => {
    const seconds = Math.floor(Date.now() / 1000) - 300
    await renderHome({ sessions: { chats: [{ session_key: 'Pessoal/tn-sandbox::claude', updated_at: seconds }] } })
    expect(within(screen.getByRole('link', { name: /Pessoal/ })).getByText('Última atividade há 5 min')).toBeTruthy()
    expect(within(screen.getByRole('link', { name: /Estudos/ })).getByText('Sem atividade registrada')).toBeTruthy()
  })

  it('switches to the Lista with the right aria-pressed, and a remount comes back in the Lista', async () => {
    const { element, unmount } = await renderHome()
    fireEvent.click(screen.getByRole('button', { name: 'Lista' }))
    expect(screen.getByRole('button', { name: 'Lista' }).getAttribute('aria-pressed')).toBe('true')
    expect(screen.getByRole('button', { name: 'Cards' }).getAttribute('aria-pressed')).toBe('false')
    expect(document.querySelector('.v3-ws-grid')).toBeNull()
    expect(document.querySelector('.v3-ws-rows')).toBeTruthy()
    expect(window.localStorage.getItem(VIEW_MODE_STORAGE_KEY)).toBe('list')
    // each cell carries its column label for a screen reader
    const row = screen.getByRole('link', { name: /Pessoal/ })
    expect(within(row).getByText('Projetos:')).toBeTruthy()
    expect(within(row).getByText('Chats:')).toBeTruthy()

    unmount()
    render(element)
    await screen.findByRole('button', { name: 'Lista' })
    await waitFor(() => expect(screen.queryByText('Carregando projetos…')).toBeNull())
    expect(screen.getByRole('button', { name: 'Lista' }).getAttribute('aria-pressed')).toBe('true')
    expect(document.querySelector('.v3-ws-rows')).toBeTruthy()
  })

  it('keeps toggling when web storage throws', async () => {
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('blocked')
    })
    await renderHome()
    fireEvent.click(screen.getByRole('button', { name: 'Lista' }))
    expect(screen.getByRole('button', { name: 'Lista' }).getAttribute('aria-pressed')).toBe('true')
  })

  it('a plain click goes to the workspace with goTo; a Ctrl click is left to the browser', async () => {
    const { goTo } = await renderHome()
    const link = screen.getByRole('link', { name: /Pessoal/ })
    // jsdom cannot navigate: the document-level listener swallows the default action of the clicks below
    const swallow = (event) => event.preventDefault()
    document.addEventListener('click', swallow)
    try {
      fireEvent.click(link, { ctrlKey: true })
      fireEvent.click(link, { metaKey: true })
      fireEvent.click(link, { button: 1 })
      expect(goTo).not.toHaveBeenCalled()
      fireEvent.click(link)
      expect(goTo).toHaveBeenCalledTimes(1)
      expect(goTo).toHaveBeenCalledWith('/projects/w/Pessoal')
    } finally {
      document.removeEventListener('click', swallow)
    }
  })

  it('shows "Sem workspace" only when a session lives outside every workspace', async () => {
    await renderHome({ persisted: { ...PERSISTED, 'NewCo/api::claude': { display_name: 'Mapear API', needs_attention: false } } })
    const link = screen.getByRole('link', { name: /Sem workspace/ })
    expect(link.getAttribute('href')).toBe('/projects/unassigned')
    cleanup()
    vi.restoreAllMocks()
    await renderHome()
    expect(screen.queryByRole('link', { name: /Sem workspace/ })).toBeNull()
  })

  it('offers "Mostrar arquivados" only when a workspace is archived and then shows it', async () => {
    await renderHome()
    fireEvent.click(screen.getByRole('checkbox', { name: 'Mostrar arquivados' }))
    expect(screen.getByRole('link', { name: /Velho/ })).toBeTruthy()
    expect(within(screen.getByRole('link', { name: /Velho/ })).getByText('arquivado')).toBeTruthy()
    cleanup()
    vi.restoreAllMocks()
    await renderHome({ registry: { seeded: null, workspaces: [REGISTRY.workspaces[0]] } })
    expect(screen.queryByRole('checkbox', { name: 'Mostrar arquivados' })).toBeNull()
  })

  it('says so when no workspace is registered, and keeps the h1', async () => {
    await renderHome({ registry: { seeded: null, workspaces: [] }, persisted: {}, active: {} })
    expect(screen.getByText('Nenhum workspace cadastrado')).toBeTruthy()
    expect(screen.getAllByRole('button', { name: 'Novo workspace' }).length).toBeGreaterThan(0)
    expect(screen.getByRole('heading', { level: 1, name: 'Workspaces' })).toBeTruthy()
  })

  it('says so when every workspace is archived', async () => {
    await renderHome({ registry: { seeded: null, workspaces: [REGISTRY.workspaces[2]] }, persisted: {}, active: {} })
    expect(screen.getByText('Todos os workspaces estão arquivados')).toBeTruthy()
  })

  it('shows the total failure with the h1 and recovers on "Tentar de novo"', async () => {
    mockData()
    let failing = true
    workspacesApi.fetchWorkspaces.mockImplementation(async () => {
      if (failing) throw Object.assign(new Error('down'), { status: 503 })
      return REGISTRY
    })
    render(
      <ProjectsSessionsContext.Provider value={INERT_SESSIONS}>
        <WorkspacesHome />
      </ProjectsSessionsContext.Provider>,
    )
    const alert = await screen.findByRole('alert')
    expect(alert.textContent).toContain('GET /api/workspaces → 503')
    expect(screen.getByRole('heading', { level: 1, name: 'Workspaces' })).toBeTruthy()
    failing = false
    fireEvent.click(within(alert).getByRole('button', { name: 'Tentar de novo' }))
    expect(await screen.findByRole('link', { name: /Pessoal/ })).toBeTruthy()
  })

  it('"Novo workspace" opens the dialog and Escape gives the focus back to the button', async () => {
    await renderHome()
    const trigger = screen.getByRole('button', { name: 'Novo workspace' })
    trigger.focus()
    fireEvent.click(trigger)
    expect(document.querySelectorAll('dialog[open]')).toHaveLength(1)
    fireEvent.keyDown(document.activeElement, { key: 'Escape' })
    await waitFor(() => expect(document.querySelectorAll('dialog[open]')).toHaveLength(0))
    expect(document.activeElement).toBe(trigger)
  })

  it('the island says who waits and "Ver quem espera" opens the list filtered by who waits (CA04)', async () => {
    const { lastReport, goTo } = await renderHome()
    await waitFor(() => expect(lastReport()?.actions?.map((action) => action.label)).toEqual(['Ver quem espera']))
    lastReport().actions[0].onClick()
    expect(goTo).toHaveBeenCalledWith('/projects/chats?state=needs_you')
  })

  it('shows an archived workspace where someone waits, with the toggle off', async () => {
    const registry = {
      seeded: null,
      workspaces: [
        REGISTRY.workspaces[1],
        workspace(3, 'Velho', 'Velho', [project(9, 'Velho/z', 'z')], { archived: true }),
      ],
    }
    const { lastReport } = await renderHome({
      registry,
      persisted: { 'Velho/z::claude': { display_name: 'Esperando', needs_attention: true } },
      active: {},
    })
    const link = screen.getByRole('link', { name: /Velho/ })
    expect(within(link).getByText('arquivado')).toBeTruthy()
    expect(within(link).getByText('1 esperando você')).toBeTruthy()
    expect(document.querySelector('.v3-ws-home__meta').textContent).toBe('2 workspaces · 1 chat · 1 esperando você — ver')
    await waitFor(() => expect(lastReport()?.actions?.map((action) => action.label)).toEqual(['Ver quem espera']))
  })

  it('has no "Ver quem espera" when nobody waits', async () => {
    const { lastReport } = await renderHome({ persisted: { 'Estudos/x::claude': { display_name: 'Ler', needs_attention: false } }, active: {} })
    expect(lastReport().actions).toEqual([])
  })

  it('lists the workspaces in the order of the board groups (who waits first)', async () => {
    await renderHome()
    expect(itemNames()[0]).toContain('Pessoal')
    expect(itemNames()[1]).toContain('Estudos')
  })
})

describe('Workspaces home over the network', () => {
  const ALLOWED_URLS = new Set([
    '/api/workspaces?include_archived=1',
    '/api/agents',
    '/api/cards',
    '/api/board/columns',
    '/api/sessions/active',
    '/api/sessions/persisted',
  ])

  it('only sends GET requests to the six read endpoints, even toggling the view and opening the dialog', async () => {
    const respond = {
      '/api/workspaces?include_archived=1': REGISTRY,
      '/api/agents': AGENTS,
      '/api/cards': [],
      '/api/board/columns': [],
      '/api/sessions/active': ACTIVE,
      '/api/sessions/persisted': PERSISTED,
    }
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (url) => {
      if (!(url in respond)) throw new Error(`unexpected request: ${url}`)
      return { ok: true, status: 200, json: async () => respond[url] }
    })
    render(
      <ProjectsSessionsContext.Provider value={INERT_SESSIONS}>
        <WorkspacesHome />
      </ProjectsSessionsContext.Provider>,
    )
    await screen.findByRole('link', { name: /Pessoal/ })
    fireEvent.click(screen.getByRole('button', { name: 'Lista' }))
    fireEvent.click(screen.getByRole('button', { name: 'Cards' }))
    fireEvent.click(screen.getByRole('button', { name: 'Novo workspace' }))
    // positive control: the six reads happened, so the assertion below means something
    expect(fetchSpy.mock.calls.length).toBeGreaterThanOrEqual(6)
    for (const [url, init] of fetchSpy.mock.calls) {
      expect(ALLOWED_URLS.has(url), `unexpected URL ${url}`).toBe(true)
      expect(init === undefined || init.method === undefined || init.method === 'GET', `non-GET to ${url}`).toBe(true)
    }
  })
})
