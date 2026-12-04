// The Chats tab of level 2 of Projetos: the sessions of the workspace grouped by project, one link per row
// (title, agent, state chip, time), the projects that have no chat yet, the empty states, the entry tab and
// the compatibility of the tab-less (unrouted) screen.
import { describe, it, expect, vi, afterEach } from 'vitest'
import { act, render, screen, fireEvent, waitFor, within, cleanup } from '@testing-library/react'
import { api } from '../../../../services/api.js'
import { workspacesApi } from '../../../../services/workspacesApi.js'
import { installDialogElementStub } from '../../../../test/dialogElementStub.js'
import { IslandProvider } from '../../IslandContext.jsx'
import { ProjectsViewProvider, useProjectsView } from '../../ProjectsViewContext.jsx'
import { chatPath } from '../../sessions/ProjectsSessionsProvider.jsx'
import { INERT_SESSIONS, ProjectsSessionsContext } from '../../sessions/useProjectsSessions.js'
import ProjectsScreen from './ProjectsScreen.jsx'

installDialogElementStub()
afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

const folder = (id, path) => ({ id, path, is_primary: true, position: 0, exists: true })
const project = (id, key, name, extra = {}) => ({
  id, key, name, origin: 'seed', archived: false, primary_locked: true, folders: [folder(id, `D:\\projetos\\${key}`)], ...extra,
})
const workspace = (id, key, name, projects = [], extra = {}) => ({ id, key, name, origin: 'seed', archived: false, projects, ...extra })

const REGISTRY = {
  seeded: null,
  workspaces: [
    workspace(1, 'Pessoal', 'Pessoal', [
      project(1, 'Pessoal/tn-sandbox', 'tn-sandbox'),
      project(2, 'Pessoal/dotfiles', 'dotfiles'),
      project(3, 'Pessoal/silent', 'silent'),
      project(4, 'Pessoal/<b>x</b>', '<b>x</b> \u202Eabc'),
    ]),
    workspace(2, 'Estudos', 'Estudos', [project(5, 'Estudos/x', 'x')]),
  ],
}
const AGENTS = [{ id: 'claude', nome: 'Claude', ia: 'claude' }, { id: 'codex', nome: 'Codex', ia: 'codex' }]
const PERSISTED = {
  'Pessoal/tn-sandbox::claude': { display_name: 'Aprovar migração', needs_attention: true },
  'Pessoal/dotfiles::codex': { display_name: 'Ajustar zsh', needs_attention: false },
  'Pessoal::claude': { display_name: 'Conversa na raiz', needs_attention: false },
  'Pessoal/<b>x</b>::claude': { display_name: 'Título <i>html</i>', needs_attention: false },
  'NewCo/api::claude': { display_name: 'Mapear API', needs_attention: false },
}
const ACTIVE = { 'Pessoal/dotfiles::codex': { status: 'running', connected: true, needs_attention: false } }
const FIVE_MINUTES_AGO = Math.floor(Date.now() / 1000) - 5 * 60 - 5
const CHATS = [{ session_key: 'Pessoal/tn-sandbox::claude', updated_at: FIVE_MINUTES_AGO }]

function mockData({ registry = REGISTRY, persisted = PERSISTED, active = ACTIVE } = {}) {
  vi.spyOn(workspacesApi, 'fetchWorkspaces').mockResolvedValue(registry)
  vi.spyOn(api, 'fetchAgents').mockResolvedValue(AGENTS)
  vi.spyOn(api, 'fetchCards').mockResolvedValue([])
  vi.spyOn(api, 'fetchBoardColumns').mockResolvedValue([])
  vi.spyOn(api, 'fetchActiveSessions').mockResolvedValue(active)
  vi.spyOn(api, 'fetchPersistedSessions').mockResolvedValue(persisted)
}

let seenView
function Probe() {
  seenView = useProjectsView()
  return null
}

function Tree({ workspaceKey, sessions, show = true }) {
  return (
    <IslandProvider value={() => {}}>
      <ProjectsSessionsContext.Provider value={sessions}>
        <ProjectsViewProvider>
          <Probe />
          {show ? <ProjectsScreen workspaceKey={workspaceKey} /> : null}
        </ProjectsViewProvider>
      </ProjectsSessionsContext.Provider>
    </IslandProvider>
  )
}

async function renderTab(workspaceKey, { data = {}, chats = CHATS } = {}) {
  mockData(data)
  const openChat = vi.fn()
  const sessions = { ...INERT_SESSIONS, chats, openChat, goTo: vi.fn() }
  const utils = render(<Tree workspaceKey={workspaceKey} sessions={sessions} />)
  await waitFor(() => expect(screen.queryByText('Carregando projetos…')).toBeNull())
  return { ...utils, openChat, sessions }
}

const groupOf = (name) => screen.getByRole('region', { name })

describe('Chats tab (level 2)', () => {
  it('is the tab selected on entering a workspace, and the first of three (no Agentes, no Sessões: CA14)', async () => {
    await renderTab('Pessoal')
    const tabs = screen.getAllByRole('tab')
    expect(tabs.map((tab) => tab.textContent)).toEqual(['Chats', 'Board', 'Artefatos'])
    expect(tabs[0].getAttribute('aria-selected')).toBe('true')
    expect(screen.getByRole('tabpanel').getAttribute('aria-labelledby')).toBe(tabs[0].id)
    expect(screen.queryByRole('tab', { name: 'Agentes' })).toBeNull()
    expect(screen.queryByRole('tab', { name: 'Sessões' })).toBeNull()
  })

  it('groups the chats by project with a heading and a count each', async () => {
    await renderTab('Pessoal')
    const sandbox = groupOf('tn-sandbox')
    expect(within(sandbox).getByRole('heading', { level: 2, name: 'tn-sandbox' })).toBeTruthy()
    expect(within(sandbox).getByText('1 chat')).toBeTruthy()
    expect(groupOf('dotfiles')).toBeTruthy()
    expect(groupOf('Sem projeto')).toBeTruthy()
    expect(within(groupOf('Sem projeto')).getByText('Conversa na raiz')).toBeTruthy()
    // other workspaces and keys outside every workspace are not here
    expect(screen.queryByText('Mapear API')).toBeNull()
  })

  it('shows title, agent, state chip and time on a chat row, and a dash with a spoken label on a terminal one', async () => {
    await renderTab('Pessoal')
    const chat = within(groupOf('tn-sandbox')).getByRole('link')
    expect(within(chat).getByText('Aprovar migração')).toBeTruthy()
    expect(within(chat).getByText('Claude')).toBeTruthy()
    expect(within(chat).getByText('precisa de você · retomável')).toBeTruthy()
    expect(within(chat).getByText('há 5 min')).toBeTruthy()

    const terminal = within(groupOf('dotfiles')).getByRole('link')
    expect(within(terminal).getByText('Codex')).toBeTruthy()
    expect(within(terminal).getByText('rodando')).toBeTruthy()
    expect(within(terminal).getByText('—').getAttribute('aria-hidden')).toBe('true')
    expect(within(terminal).getByText('sem horário')).toBeTruthy()
  })

  it('puts the group that needs you first, and "Sem projeto" after every project', async () => {
    await renderTab('Pessoal')
    // the groups of the list, not the "Esperando você" strip that sits above it
    const headings = within(document.querySelector('.v3-ws-chats')).getAllByRole('heading', { level: 2 })
      .map((heading) => heading.textContent)
    expect(headings[0]).toBe('tn-sandbox')
    expect(headings.indexOf('tn-sandbox')).toBeLessThan(headings.indexOf('dotfiles'))
    expect(headings.at(-1)).toBe('Sem projeto')
  })

  it('shows the "Esperando você" strip above the chats (CA15)', async () => {
    await renderTab('Pessoal')
    const strip = screen.getByRole('region', { name: 'Esperando você' })
    expect(within(strip).getByText(/Claude · tn-sandbox/)).toBeTruthy()
    expect(strip.compareDocumentPosition(document.querySelector('.v3-ws-chats')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })

  it('opens a row through openChat on a plain click and leaves a modified click to the browser', async () => {
    const { openChat } = await renderTab('Pessoal')
    const link = within(groupOf('tn-sandbox')).getByRole('link')
    expect(link.getAttribute('href')).toBe(chatPath('Pessoal/tn-sandbox::claude'))
    fireEvent.click(link, { ctrlKey: true })
    fireEvent.click(link, { button: 1 })
    expect(openChat).not.toHaveBeenCalled()
    fireEvent.click(link)
    expect(openChat).toHaveBeenCalledTimes(1)
    expect(openChat).toHaveBeenCalledWith('Pessoal/tn-sandbox::claude')
  })

  it('lists the projects without a chat in one line, each with a new-chat button', async () => {
    await renderTab('Pessoal')
    const line = screen.getByText(/Projetos sem chat:/).closest('p')
    expect(line.textContent).toContain('silent')
    expect(line.textContent).not.toContain('tn-sandbox')
    expect(within(line).getByRole('button', { name: 'Novo chat em silent' })).toBeTruthy()
  })

  it('renders project names and titles as text, never as HTML', async () => {
    await renderTab('Pessoal')
    const group = screen.getByRole('region', { name: '<b>x</b> \u202Eabc' })
    expect(within(group).getByText('Título <i>html</i>')).toBeTruthy()
    // the only <b> is the title of the row itself
    expect([...group.querySelectorAll('b')].map((node) => node.textContent)).toEqual(['Título <i>html</i>'])
    expect(group.querySelector('i')).toBeNull()
  })

  it('says there is no chat yet, with the workspace name, when the workspace has none', async () => {
    await renderTab('Estudos')
    expect(screen.getByRole('heading', { level: 2, name: 'Nenhum chat em Estudos ainda' })).toBeTruthy()
    expect(screen.getByText('Escolha um projeto e um agente para começar.')).toBeTruthy()
    expect(screen.getByText(/Projetos sem chat:/).closest('p').textContent).toContain('x')
  })

  it('says nothing is outside the workspaces in the "Sem workspace" scope when nothing is', async () => {
    await renderTab('__none', { data: { persisted: {}, active: {} } })
    expect(screen.getByRole('heading', { level: 2, name: 'Nenhuma sessão fora dos workspaces.' })).toBeTruthy()
    expect(screen.queryByText(/Projetos sem chat/)).toBeNull()
  })

  it('lists the sessions outside the workspaces by their location in the "Sem workspace" scope', async () => {
    await renderTab('__none')
    expect(groupOf('Sem workspace › NewCo/api')).toBeTruthy()
    expect(screen.queryByText(/Projetos sem chat/)).toBeNull()
  })

  it('keeps the chosen tab on reaching the same workspace again, and goes back to Chats on another one', async () => {
    mockData()
    const sessions = { ...INERT_SESSIONS, chats: CHATS }
    const { rerender } = render(<Tree workspaceKey="Pessoal" sessions={sessions} />)
    await waitFor(() => expect(screen.queryByText('Carregando projetos…')).toBeNull())
    fireEvent.click(screen.getByRole('tab', { name: 'Board' }))
    expect(seenView.tab).toBe('board')

    rerender(<Tree workspaceKey="Pessoal" sessions={sessions} show={false} />)
    rerender(<Tree workspaceKey="Pessoal" sessions={sessions} />)
    await waitFor(() => expect(screen.queryByText('Carregando projetos…')).toBeNull())
    expect(screen.getByRole('tab', { name: 'Board' }).getAttribute('aria-selected')).toBe('true')

    rerender(<Tree workspaceKey="Pessoal" sessions={sessions} show={false} />)
    rerender(<Tree workspaceKey="Estudos" sessions={sessions} />)
    await waitFor(() => expect(screen.queryByText('Carregando projetos…')).toBeNull())
    expect(screen.getByRole('tab', { name: 'Chats' }).getAttribute('aria-selected')).toBe('true')
  })

  it('applies "Só quem espera você" to the chats, and says so when nobody waits', async () => {
    await renderTab('Pessoal')
    fireEvent.click(screen.getByRole('checkbox', { name: 'Só quem espera você' }))
    expect(screen.getByText('Aprovar migração')).toBeTruthy()
    expect(screen.queryByText('Ajustar zsh')).toBeNull()
    expect(screen.queryByText(/Projetos sem chat/)).toBeNull()
  })

  it('shows the filter empty state when the filter leaves no chat', async () => {
    await renderTab('Estudos')
    fireEvent.click(screen.getByRole('checkbox', { name: 'Só quem espera você' }))
    expect(screen.getByRole('heading', { name: 'Nenhum agente espera você neste filtro' })).toBeTruthy()
  })

  it('handles a workspace with many chats', async () => {
    const persisted = Object.fromEntries(
      Array.from({ length: 200 }, (_, index) => [`Pessoal/tn-sandbox::claude::${index}`, { display_name: `Chat ${index}`, needs_attention: false }]),
    )
    await renderTab('Pessoal', { data: { persisted, active: {} } })
    expect(within(groupOf('tn-sandbox')).getAllByRole('link')).toHaveLength(200)
    expect(within(groupOf('tn-sandbox')).getByText('200 chats')).toBeTruthy()
  })
})

describe('Chats tab: its own search and chips (CA15)', () => {
  const pressed = (name) => screen.getByRole('button', { name }).getAttribute('aria-pressed')

  it('"Ativas" keeps the live chats and "Salvas" the saved ones; terminals stay in the list', async () => {
    await renderTab('Pessoal')
    fireEvent.click(screen.getByRole('button', { name: 'Ativas' }))
    expect(pressed('Ativas')).toBe('true')
    // the Codex terminal is live; the Claude chat is only saved
    expect(screen.getByText('Ajustar zsh')).toBeTruthy()
    expect(screen.queryByText('Aprovar migração')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Salvas' }))
    expect(screen.queryByText('Ajustar zsh')).toBeNull()
    expect(screen.getByText('Aprovar migração')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Todas' }))
    expect(screen.getByText('Ajustar zsh')).toBeTruthy()
    expect(screen.getByText('Aprovar migração')).toBeTruthy()
  })

  it('the state chips filter and count the chats; the chip being pressed does not zero the others', async () => {
    await renderTab('Pessoal')
    const waiting = screen.getByRole('button', { name: /^Esperando você/ })
    fireEvent.click(waiting)
    expect(waiting.getAttribute('aria-pressed')).toBe('true')
    expect(screen.getByText('Aprovar migração')).toBeTruthy()
    expect(screen.queryByText('Ajustar zsh')).toBeNull()
    expect(screen.getByRole('button', { name: /^Rodando/ }).textContent).toMatch(/1$/)
    // "Projetos sem chat" would read as "no chat at all" while a filter hides the others
    expect(screen.queryByText(/Projetos sem chat/)).toBeNull()
  })

  it('the search finds a chat by its title, its agent or its project, ignoring case and accents', async () => {
    await renderTab('Pessoal')
    const box = screen.getByRole('searchbox', { name: 'Buscar chat' })
    fireEvent.change(box, { target: { value: 'MIGRACAO' } })
    expect(screen.getByText('Aprovar migração')).toBeTruthy()
    expect(screen.queryByText('Ajustar zsh')).toBeNull()
    fireEvent.change(box, { target: { value: 'codex' } })
    expect(screen.getByText('Ajustar zsh')).toBeTruthy()
    fireEvent.change(box, { target: { value: 'dotfiles' } })
    expect(screen.getByText('Ajustar zsh')).toBeTruthy()
    expect(screen.queryByText('Aprovar migração')).toBeNull()
  })

  it('says no chat matches, and "Limpar filtros" brings every chat back', async () => {
    await renderTab('Pessoal')
    fireEvent.change(screen.getByRole('searchbox', { name: 'Buscar chat' }), { target: { value: 'zzzz' } })
    expect(screen.getByRole('heading', { level: 2, name: 'Nenhum chat para esses filtros' })).toBeTruthy()
    expect(screen.queryByRole('heading', { name: /^Nenhum chat em / })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Limpar filtros' }))
    expect(screen.getByRole('searchbox', { name: 'Buscar chat' }).value).toBe('')
    expect(screen.getByText('Aprovar migração')).toBeTruthy()
    expect(screen.getByText('Ajustar zsh')).toBeTruthy()
  })

  it('keeps the filters of a workspace across a trip out of the screen, and does not lend them to another one', async () => {
    mockData()
    const sessions = { ...INERT_SESSIONS, chats: CHATS }
    const { rerender } = render(<Tree workspaceKey="Pessoal" sessions={sessions} />)
    await waitFor(() => expect(screen.queryByText('Carregando projetos…')).toBeNull())
    fireEvent.change(screen.getByRole('searchbox', { name: 'Buscar chat' }), { target: { value: 'zsh' } })
    fireEvent.click(screen.getByRole('button', { name: 'Ativas' }))

    rerender(<Tree workspaceKey="Pessoal" sessions={sessions} show={false} />)
    rerender(<Tree workspaceKey="Pessoal" sessions={sessions} />)
    await waitFor(() => expect(screen.queryByText('Carregando projetos…')).toBeNull())
    expect(screen.getByRole('searchbox', { name: 'Buscar chat' }).value).toBe('zsh')
    expect(pressed('Ativas')).toBe('true')

    rerender(<Tree workspaceKey="Pessoal" sessions={sessions} show={false} />)
    rerender(<Tree workspaceKey="Estudos" sessions={sessions} />)
    await waitFor(() => expect(screen.queryByText('Carregando projetos…')).toBeNull())
    // Estudos has no chat, so there is no bar to look at; coming back to Pessoal still finds its own
    rerender(<Tree workspaceKey="Estudos" sessions={sessions} show={false} />)
    rerender(<Tree workspaceKey="Pessoal" sessions={sessions} />)
    await waitFor(() => expect(screen.queryByText('Carregando projetos…')).toBeNull())
    expect(screen.getByRole('searchbox', { name: 'Buscar chat' }).value).toBe('zsh')
  })

  it('keeps the bar when "Só quem espera você" empties the list while a filter is on, so it can be cleared', async () => {
    await renderTab('Estudos')
    act(() => seenView.setChatsFilters('Estudos', { q: 'zzzz', state: 'running' }))
    fireEvent.click(screen.getByRole('checkbox', { name: 'Só quem espera você' }))
    expect(screen.getByRole('heading', { name: 'Nenhum agente espera você neste filtro' })).toBeTruthy()
    expect(screen.getByRole('searchbox', { name: 'Buscar chat' }).value).toBe('zzzz')
    expect(screen.getByRole('button', { name: /^Rodando/ }).getAttribute('aria-pressed')).toBe('true')
    fireEvent.click(screen.getByRole('button', { name: 'Todos 0' }))
    fireEvent.change(screen.getByRole('searchbox', { name: 'Buscar chat' }), { target: { value: '' } })
    expect(seenView.getChatsFilters('Estudos')).toEqual({ q: '', state: 'all', live: 'all' })
  })

  it('"Limpar filtros" of the waiting-only empty state clears the search and chips of the workspace too', async () => {
    await renderTab('Estudos')
    act(() => seenView.setChatsFilters('Estudos', { q: 'zzzz', live: 'saved' }))
    fireEvent.click(screen.getByRole('checkbox', { name: 'Só quem espera você' }))
    fireEvent.click(screen.getByRole('button', { name: 'Limpar filtros' }))
    expect(screen.getByRole('checkbox', { name: 'Só quem espera você' }).checked).toBe(false)
    expect(seenView.getChatsFilters('Estudos')).toEqual({ q: '', state: 'all', live: 'all' })
    expect(screen.getByRole('heading', { level: 2, name: 'Nenhum chat em Estudos ainda' })).toBeTruthy()
  })

  it('shows the plain empty state, not "Nenhum chat para esses filtros", when the list is empty without the filters', async () => {
    await renderTab('Estudos')
    act(() => seenView.setChatsFilters('Estudos', { q: 'zzzz' }))
    expect(screen.getByRole('heading', { level: 2, name: 'Nenhum chat em Estudos ainda' })).toBeTruthy()
    expect(screen.queryByRole('heading', { name: 'Nenhum chat para esses filtros' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Limpar filtros' })).toBeNull()
  })
})

// The Board tab is a lazy chunk: the first import in a cold run can take longer than the 1000 ms default.
const LAZY_BOARD_TIMEOUT = 8000

describe('Board tab: the summary lives in a dialog, not on top (CA16)', () => {
  const summaryButton = () => screen.getByRole('button', { name: 'Resumo do board' })

  it('keeps "Board · resumo" off the top of the Board tab: a quiet button opens it, and the Chats tab has none', async () => {
    await renderTab('Pessoal')
    expect(screen.queryByRole('button', { name: 'Resumo do board' })).toBeNull()
    fireEvent.click(screen.getByRole('tab', { name: 'Board' }))
    // nothing of the summary takes room on the page
    expect(screen.queryByRole('region', { name: 'Board, resumo' })).toBeNull()
    expect(screen.queryByRole('heading', { name: 'Board · resumo' })).toBeNull()
    expect(summaryButton()).toBeTruthy()
    await screen.findByRole('heading', { level: 2, name: 'Board' }, { timeout: LAZY_BOARD_TIMEOUT })
    // the button is in the header, outside the tab panel and before it
    expect(screen.getByRole('tabpanel').contains(summaryButton())).toBe(false)
    fireEvent.click(screen.getByRole('tab', { name: 'Chats' }))
    expect(screen.queryByRole('button', { name: 'Resumo do board' })).toBeNull()
  })

  it('opens a modal with the same summary (scope and counts, no "Abrir board"), closes with the button and with Escape, and gives the focus back', async () => {
    await renderTab('Pessoal')
    fireEvent.click(screen.getByRole('tab', { name: 'Board' }))
    await screen.findByRole('heading', { level: 2, name: 'Board' }, { timeout: LAZY_BOARD_TIMEOUT })
    const trigger = summaryButton()
    trigger.focus()
    fireEvent.click(trigger)
    const dialog = await screen.findByRole('dialog', { name: 'Board · resumo' })
    expect(within(dialog).getByRole('heading', { name: 'Board · resumo' })).toBeTruthy()
    expect(within(dialog).getByText('Pessoal')).toBeTruthy()
    expect(within(dialog).queryByRole('button', { name: 'Abrir board' })).toBeNull()

    fireEvent.click(within(dialog).getByRole('button', { name: 'Fechar' }))
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(document.activeElement).toBe(summaryButton())

    fireEvent.click(summaryButton())
    await screen.findByRole('dialog', { name: 'Board · resumo' })
    fireEvent.keyDown(document.activeElement, { key: 'Escape' })
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(document.activeElement).toBe(summaryButton())
  })
})

describe('Chats tab without a route (compatibility)', () => {
  it('opens on the Chats tab by default', async () => {
    mockData()
    render(<Tree workspaceKey={undefined} sessions={{ ...INERT_SESSIONS, chats: CHATS }} />)
    await waitFor(() => expect(screen.queryByText('Carregando projetos…')).toBeNull())
    expect(screen.getByRole('tab', { name: 'Chats' }).getAttribute('aria-selected')).toBe('true')
    expect(screen.getByRole('tab', { name: 'Board' }).getAttribute('aria-selected')).toBe('false')
  })

  it('shows every session by location in every scope and never an idle-projects line', async () => {
    mockData()
    render(<Tree workspaceKey={undefined} sessions={{ ...INERT_SESSIONS, chats: CHATS }} />)
    await waitFor(() => expect(screen.queryByText('Carregando projetos…')).toBeNull())
    fireEvent.click(screen.getByRole('tab', { name: 'Chats' }))
    expect(groupOf('Pessoal › tn-sandbox')).toBeTruthy()
    expect(groupOf('Sem workspace › NewCo/api')).toBeTruthy()
    expect(screen.queryByText(/Projetos sem chat/)).toBeNull()
  })

  it('says "Nenhuma sessão ainda." when there is no session at all', async () => {
    mockData({ persisted: {}, active: {} })
    render(<Tree workspaceKey={undefined} sessions={INERT_SESSIONS} />)
    await waitFor(() => expect(screen.queryByText('Carregando projetos…')).toBeNull())
    fireEvent.click(screen.getByRole('tab', { name: 'Chats' }))
    expect(screen.getByRole('heading', { level: 2, name: 'Nenhuma sessão ainda.' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: /Novo chat/ })).toBeNull()
  })
})

describe('Chats tab: nothing but reads', () => {
  it('only sends GET requests to the six read endpoints with the tab open', async () => {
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
    render(<Tree workspaceKey="Pessoal" sessions={{ ...INERT_SESSIONS, chats: CHATS }} />)
    await screen.findByRole('region', { name: 'tn-sandbox' })
    fireEvent.click(within(groupOf('tn-sandbox')).getByRole('link'))
    expect(fetchSpy.mock.calls.length).toBeGreaterThanOrEqual(6)
    for (const [url, init] of fetchSpy.mock.calls) {
      expect(url in respond, `unexpected URL ${url}`).toBe(true)
      expect(init === undefined || init.method === undefined || init.method === 'GET', `non-GET to ${url}`).toBe(true)
    }
  })
})
