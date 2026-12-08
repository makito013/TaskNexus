// The persistent chats column of a workspace (Phase 4): it exists only from 1280 px up (CA19), sits outside the tab
// panel, shares the ONE overview poll of the screen, and remembers its search, chip, collapsed groups and scroll
// across tabs and across a trip to the home (CA17).
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest'
import { act, render, screen, fireEvent, waitFor, within, cleanup } from '@testing-library/react'
import { api } from '../../../../services/api.js'
import { workspacesApi } from '../../../../services/workspacesApi.js'
import { installDialogElementStub } from '../../../../test/dialogElementStub.js'
import { IslandProvider } from '../../IslandContext.jsx'
import { ProjectsViewProvider } from '../../ProjectsViewContext.jsx'
import { INERT_SESSIONS, ProjectsSessionsContext } from '../../sessions/useProjectsSessions.js'
import ProjectsScreen from './ProjectsScreen.jsx'
import { POLL_INTERVAL_MS } from './useProjectsOverview.js'

installDialogElementStub()

const originalMatchMedia = window.matchMedia
// Only the 1280 px query answers `wide`; every other query (the 1024 px "narrow" one) answers false. The stub keeps
// the change listeners, so a test can cross the breakpoint with the screen open (resizeViewport).
let viewportWide = true
const viewportListeners = new Set()
function stubViewport(wide) {
  viewportWide = wide
  viewportListeners.clear()
  window.matchMedia = (query) => ({
    get matches() { return viewportWide && query.includes('min-width: 1280px') },
    media: query,
    addEventListener: (type, handler) => { if (type === 'change' && query.includes('min-width: 1280px')) viewportListeners.add(handler) },
    removeEventListener: (type, handler) => { viewportListeners.delete(handler) },
  })
}
function resizeViewport(wide) {
  viewportWide = wide
  act(() => { viewportListeners.forEach((handler) => handler({ matches: wide })) })
}

beforeEach(() => stubViewport(true))
afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.useRealTimers()
  window.matchMedia = originalMatchMedia
})

const folder = (id, path) => ({ id, path, is_primary: true, position: 0, exists: true })
const project = (id, key, name) => ({ id, key, name, origin: 'seed', archived: false, primary_locked: true, folders: [folder(id, `D:\\p\\${key}`)] })
const REGISTRY = {
  seeded: null,
  workspaces: [
    { id: 1, key: 'Pessoal', name: 'Pessoal', origin: 'seed', archived: false, projects: [project(1, 'Pessoal/alfa', 'alfa'), project(2, 'Pessoal/beta', 'beta')] },
    { id: 2, key: 'Estudos', name: 'Estudos', origin: 'seed', archived: false, projects: [project(3, 'Estudos/x', 'x')] },
  ],
}
const AGENTS = [{ id: 'claude', nome: 'Claude', ia: 'claude' }]
const PERSISTED = {
  'Pessoal/alfa::claude': { display_name: 'Pix pago', needs_attention: true },
  'Pessoal/beta::claude': { display_name: 'Beta antigo', needs_attention: false },
  'Estudos/x::claude': { display_name: 'Estudo avulso', needs_attention: false },
}

function mockData() {
  vi.spyOn(workspacesApi, 'fetchWorkspaces').mockResolvedValue(REGISTRY)
  vi.spyOn(api, 'fetchAgents').mockResolvedValue(AGENTS)
  vi.spyOn(api, 'fetchCards').mockResolvedValue([])
  vi.spyOn(api, 'fetchBoardColumns').mockResolvedValue([])
  vi.spyOn(api, 'fetchActiveSessions').mockResolvedValue({})
  vi.spyOn(api, 'fetchPersistedSessions').mockResolvedValue(PERSISTED)
}

function Tree({ sessions, show = true, workspaceKey = 'Pessoal' }) {
  return (
    <IslandProvider value={() => {}}>
      <ProjectsSessionsContext.Provider value={sessions}>
        <ProjectsViewProvider>
          {show ? <ProjectsScreen workspaceKey={workspaceKey} /> : <p>home</p>}
        </ProjectsViewProvider>
      </ProjectsSessionsContext.Provider>
    </IslandProvider>
  )
}

// The column sits beside the Artefatos tab only (ADR-11): on the Chats tab the list is the column.
async function renderScreen({ tab = 'artifacts', ...props } = {}) {
  mockData()
  const sessions = { ...INERT_SESSIONS, chats: [], openChat: vi.fn(), goTo: vi.fn() }
  const utils = render(<Tree sessions={sessions} {...props} />)
  await waitFor(() => expect(screen.queryByText('Carregando projetos…')).toBeNull())
  if (tab === 'artifacts') fireEvent.click(screen.getByRole('tab', { name: 'Artefatos' }))
  return { ...utils, sessions }
}

const column = () => screen.getByRole('navigation', { name: 'Chats de Pessoal' })

describe('chats column of a workspace', () => {
  it('appears at 1280 px and up, beside the tab panel and not inside it', async () => {
    await renderScreen()
    const nav = column()
    expect(within(nav).getByText('Pix pago')).toBeTruthy()
    // only the chats of this workspace
    expect(within(nav).queryByText('Estudo avulso')).toBeNull()
    expect(screen.getByRole('tabpanel').contains(nav)).toBe(false)
    expect(nav.parentElement).toBe(screen.getByRole('tabpanel').parentElement)
  })

  it('is not mounted on the Chats tab: the list is the column (ADR-11)', async () => {
    await renderScreen({ tab: 'chats' })
    expect(screen.queryByRole('navigation', { name: 'Chats de Pessoal' })).toBeNull()
    expect(document.querySelector('.v3-projects__body--column')).toBeNull()
    fireEvent.click(screen.getByRole('tab', { name: 'Artefatos' }))
    expect(column()).toBeTruthy()
    fireEvent.click(screen.getByRole('tab', { name: 'Chats' }))
    expect(screen.queryByRole('navigation', { name: 'Chats de Pessoal' })).toBeNull()
  })

  it('is not mounted below 1280 px, and the tabs still work (CA19)', async () => {
    stubViewport(false)
    await renderScreen()
    expect(screen.queryByRole('navigation', { name: 'Chats de Pessoal' })).toBeNull()
    expect(document.querySelector('.v3-wscol')).toBeNull()
    fireEvent.click(screen.getByRole('tab', { name: 'Artefatos' }))
    expect(screen.getByRole('tab', { name: 'Artefatos' }).getAttribute('aria-selected')).toBe('true')
  })

  it('stays across the tabs (it is not content of a tab)', async () => {
    await renderScreen()
    fireEvent.click(screen.getByRole('tab', { name: 'Artefatos' }))
    expect(column()).toBeTruthy()
  })

  it('opens a chat with one click on its row', async () => {
    const { sessions } = await renderScreen()
    fireEvent.click(within(column()).getByRole('link', { name: /Pix pago/ }))
    expect(sessions.openChat).toHaveBeenCalledWith('Pessoal/alfa::claude')
  })

  it('goes back to "Todos" through its link', async () => {
    const { sessions } = await renderScreen()
    fireEvent.click(within(column()).getByRole('link', { name: /← Todos/ }))
    expect(sessions.goTo).toHaveBeenCalledWith('/projects')
  })

  it('"+ Novo chat" of the column opens the new-chat dialog of this workspace', async () => {
    await renderScreen()
    fireEvent.click(within(column()).getByRole('button', { name: 'Novo chat' }))
    expect(await screen.findByRole('dialog')).toBeTruthy()
  })

  it('restores the search, the chip, the collapsed group and the scroll after a trip to another tab and to the home (CA17)', async () => {
    const { rerender, sessions } = await renderScreen()
    fireEvent.change(within(column()).getByRole('searchbox', { name: 'Buscar chat' }), { target: { value: 'pix' } })
    fireEvent.click(within(column()).getByRole('button', { name: /Esperando você/ }))
    fireEvent.click(within(column()).getByRole('button', { name: 'alfa' }))
    const scroller = document.querySelector('.v3-wscol__scroll')
    scroller.scrollTop = 123
    fireEvent.scroll(scroller)

    // the column leaves with the Artefatos tab and its state waits in the view context
    fireEvent.click(screen.getByRole('tab', { name: 'Chats' }))
    expect(screen.queryByRole('navigation', { name: 'Chats de Pessoal' })).toBeNull()
    fireEvent.click(screen.getByRole('tab', { name: 'Artefatos' }))

    // to the home: the whole screen unmounts, the view context stays
    rerender(<Tree sessions={sessions} show={false} />)
    expect(screen.queryByRole('navigation', { name: 'Chats de Pessoal' })).toBeNull()
    rerender(<Tree sessions={sessions} show />)
    await waitFor(() => expect(screen.queryByText('Carregando projetos…')).toBeNull())

    expect(within(column()).getByRole('searchbox', { name: 'Buscar chat' }).value).toBe('pix')
    expect(within(column()).getByRole('button', { name: /Esperando você/ }).getAttribute('aria-pressed')).toBe('true')
    expect(within(column()).getByRole('button', { name: 'alfa' }).getAttribute('aria-expanded')).toBe('false')
    expect(document.querySelector('.v3-wscol__scroll').scrollTop).toBe(123)
  })

  it('keeps its state through two polls of the overview, and never starts a poll of its own', async () => {
    mockData()
    vi.useFakeTimers()
    const sessions = { ...INERT_SESSIONS, chats: [], openChat: vi.fn(), goTo: vi.fn() }
    render(<Tree sessions={sessions} />)
    await act(async () => { await vi.advanceTimersByTimeAsync(50) })
    fireEvent.click(screen.getByRole('tab', { name: 'Artefatos' }))
    fireEvent.change(within(column()).getByRole('searchbox', { name: 'Buscar chat' }), { target: { value: 'pix' } })
    fireEvent.click(within(column()).getByRole('button', { name: /Esperando você/ }))
    fireEvent.click(within(column()).getByRole('button', { name: 'alfa' }))
    const scroller = document.querySelector('.v3-wscol__scroll')
    scroller.scrollTop = 77
    fireEvent.scroll(scroller)
    const callsBefore = api.fetchPersistedSessions.mock.calls.length
    await act(async () => { await vi.advanceTimersByTimeAsync(POLL_INTERVAL_MS) })
    await act(async () => { await vi.advanceTimersByTimeAsync(POLL_INTERVAL_MS) })
    expect(within(column()).getByRole('searchbox', { name: 'Buscar chat' }).value).toBe('pix')
    expect(within(column()).getByRole('button', { name: /Esperando você/ }).getAttribute('aria-pressed')).toBe('true')
    expect(within(column()).getByRole('button', { name: 'alfa' }).getAttribute('aria-expanded')).toBe('false')
    // the very same scroller, not a remounted one that restored a position
    expect(document.querySelector('.v3-wscol__scroll')).toBe(scroller)
    expect(scroller.scrollTop).toBe(77)
    // two ticks of the screen's poll, not four: the column added no hook of its own
    expect(api.fetchPersistedSessions.mock.calls.length - callsBefore).toBe(2)
  })

  it('crosses the 1280 px breakpoint with the screen open: the column comes and goes, the tabs keep working and its state returns', async () => {
    stubViewport(false)
    await renderScreen()
    expect(screen.queryByRole('navigation', { name: 'Chats de Pessoal' })).toBeNull()

    resizeViewport(true)
    fireEvent.change(within(column()).getByRole('searchbox', { name: 'Buscar chat' }), { target: { value: 'pix' } })
    fireEvent.click(within(column()).getByRole('button', { name: 'alfa' }))
    const scroller = document.querySelector('.v3-wscol__scroll')
    scroller.scrollTop = 90
    fireEvent.scroll(scroller)

    resizeViewport(false)
    expect(screen.queryByRole('navigation', { name: 'Chats de Pessoal' })).toBeNull()
    expect(document.querySelector('.v3-wscol')).toBeNull()
    fireEvent.click(screen.getByRole('tab', { name: 'Artefatos' }))
    expect(screen.getByRole('tab', { name: 'Artefatos' }).getAttribute('aria-selected')).toBe('true')
    fireEvent.click(screen.getByRole('tab', { name: 'Chats' }))
    expect(screen.getByRole('tab', { name: 'Chats' }).getAttribute('aria-selected')).toBe('true')
    fireEvent.click(screen.getByRole('tab', { name: 'Artefatos' }))

    resizeViewport(true)
    expect(within(column()).getByRole('searchbox', { name: 'Buscar chat' }).value).toBe('pix')
    expect(within(column()).getByRole('button', { name: 'alfa' }).getAttribute('aria-expanded')).toBe('false')
    expect(document.querySelector('.v3-wscol__scroll').scrollTop).toBe(90)
    expect(screen.getAllByRole('tab')).toHaveLength(2)
  })

  it('shows a load error in the column, not "Nenhum chat ainda", and "Tentar de novo" reads the chats again', async () => {
    mockData()
    vi.spyOn(api, 'fetchPersistedSessions').mockRejectedValueOnce(new Error('boom')).mockResolvedValue(PERSISTED)
    const sessions = { ...INERT_SESSIONS, chats: [], openChat: vi.fn(), goTo: vi.fn() }
    render(<Tree sessions={sessions} />)
    await waitFor(() => expect(screen.queryByText('Carregando projetos…')).toBeNull())
    fireEvent.click(screen.getByRole('tab', { name: 'Artefatos' }))
    expect(within(column()).getByText('Não consegui ler os chats agora.')).toBeTruthy()
    expect(within(column()).queryByText('Nenhum chat ainda')).toBeNull()
    fireEvent.click(within(column()).getByRole('button', { name: 'Tentar de novo' }))
    expect(await within(column()).findByText('Pix pago')).toBeTruthy()
    expect(within(column()).queryByText('Não consegui ler os chats agora.')).toBeNull()
  })

  it('"+ Novo chat" of the column opens the launcher with the current workspace fixed', async () => {
    await renderScreen()
    fireEvent.click(within(column()).getByRole('button', { name: 'Novo chat' }))
    const dialog = await screen.findByRole('dialog')
    const field = within(dialog).getByText('Projeto').parentElement
    expect(within(field).getByText('Pessoal')).toBeTruthy()
    // fixed: there is no select to change the workspace
    expect(within(dialog).queryByRole('combobox', { name: 'Projeto' })).toBeNull()
    expect(within(dialog).getByRole('combobox', { name: 'Pasta' })).toBeTruthy()
  })

  it('the "+" of a project group opens the launcher with that project chosen', async () => {
    await renderScreen()
    fireEvent.click(within(column()).getByRole('button', { name: 'Novo chat em beta' }))
    const dialog = await screen.findByRole('dialog')
    expect(within(dialog).getByRole('combobox', { name: 'Pasta' }).value).toBe('Pessoal/beta')
  })

  it('with an open terminal session, each chat is listed once: in the list on the Chats tab, in the column beside Artefatos', async () => {
    mockData()
    const shellKey = 'Pessoal/alfa::terminal::q1w2e3'
    api.fetchActiveSessions.mockResolvedValue({ [shellKey]: { status: 'idle', connected: true, needs_attention: false, display_name: null } })
    api.fetchPersistedSessions.mockResolvedValue({ ...PERSISTED, [shellKey]: { display_name: 'bash', needs_attention: false } })
    api.fetchAgents.mockResolvedValue([...AGENTS, { id: 'terminal', nome: 'Terminal', ia: 'terminal' }])
    const sessions = { ...INERT_SESSIONS, chats: [], openChat: vi.fn(), goTo: vi.fn() }
    render(<Tree sessions={sessions} />)
    await waitFor(() => expect(screen.queryByText('Carregando projetos…')).toBeNull())

    // the Chats tab is the list: no column beside it (ADR-11), each chat once
    expect(screen.queryByRole('navigation', { name: 'Chats de Pessoal' })).toBeNull()
    const panel = screen.getByRole('tabpanel')
    for (const name of ['Pix pago', 'Beta antigo', 'bash']) {
      expect(within(panel).getAllByRole('link', { name: new RegExp(name) })).toHaveLength(1)
    }
    // beside the other tab the column lists each chat once
    fireEvent.click(screen.getByRole('tab', { name: 'Artefatos' }))
    for (const name of ['Pix pago', 'Beta antigo', 'bash']) {
      expect(within(column()).getAllByRole('link', { name: new RegExp(name) })).toHaveLength(1)
    }
    // a terminal row opens through the column like any other
    fireEvent.click(within(column()).getByRole('link', { name: /bash/ }))
    expect(sessions.openChat).toHaveBeenCalledWith(shellKey)
    expect(screen.getAllByRole('navigation', { name: 'Chats de Pessoal' })).toHaveLength(1)
  })

  it('does not mix the state of two workspaces', async () => {
    const { rerender, sessions } = await renderScreen()
    fireEvent.change(within(column()).getByRole('searchbox', { name: 'Buscar chat' }), { target: { value: 'pix' } })
    rerender(<Tree sessions={sessions} workspaceKey="Estudos" />)
    // entering a scope opens its Chats tab: the column waits for Artefatos
    await waitFor(() => expect(screen.queryByText('Carregando projetos…')).toBeNull())
    fireEvent.click(screen.getByRole('tab', { name: 'Artefatos' }))
    const other = await screen.findByRole('navigation', { name: 'Chats de Estudos' })
    expect(within(other).getByRole('searchbox', { name: 'Buscar chat' }).value).toBe('')
    expect(within(other).getByText('Estudo avulso')).toBeTruthy()
    rerender(<Tree sessions={sessions} workspaceKey="Pessoal" />)
    await waitFor(() => expect(screen.queryByText('Carregando projetos…')).toBeNull())
    fireEvent.click(screen.getByRole('tab', { name: 'Artefatos' }))
    const back = await screen.findByRole('navigation', { name: 'Chats de Pessoal' })
    expect(within(back).getByRole('searchbox', { name: 'Buscar chat' }).value).toBe('pix')
  })
})
