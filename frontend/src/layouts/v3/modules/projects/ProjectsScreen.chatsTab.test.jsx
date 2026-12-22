// The Chats tab of level 2 of Projetos: the sessions of the workspace grouped by project, one link per row
// (title, agent, state chip, time), the projects that have no chat yet, the empty states, the entry tab and
// the compatibility of the tab-less (unrouted) screen.
import { describe, it, expect, vi, afterEach } from 'vitest'
import { act, render, screen, fireEvent, waitFor, within, cleanup } from '@testing-library/react'
import { api } from '../../../../services/api.js'
import { workspacesApi } from '../../../../services/workspacesApi.js'
import { installDialogElementStub } from '../../../../test/dialogElementStub.js'
import { IslandProvider } from '../../IslandContext.jsx'
import { NARROW_WINDOW_QUERY } from '../../components/NarrowNotice/NarrowNotice.jsx'
import { ProjectsViewProvider, useProjectsView } from '../../ProjectsViewContext.jsx'
import { chatPath } from '../../sessions/ProjectsSessionsProvider.jsx'
import { INERT_SESSIONS, ProjectsSessionsContext } from '../../sessions/useProjectsSessions.js'
import ProjectsScreen from './ProjectsScreen.jsx'

installDialogElementStub()
afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  delete window.matchMedia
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

async function renderTab(workspaceKey, { data = {}, chats = CHATS, hiddenKeys = INERT_SESSIONS.hiddenKeys } = {}) {
  mockData(data)
  const openChat = vi.fn()
  const sessions = { ...INERT_SESSIONS, chats, hiddenKeys, openChat, goTo: vi.fn() }
  const utils = render(<Tree workspaceKey={workspaceKey} sessions={sessions} />)
  await waitFor(() => expect(screen.queryByText('Carregando projetos…')).toBeNull())
  return { ...utils, openChat, sessions }
}

// A folder is a region named by its header: "{folder}, {project}, {N} chats, {N} esperando você" (the part after the folder
// name changes with the data, so the folder is found by the start of the name).
const nameOf = (folder) => (accessible) => accessible === folder || accessible.startsWith(`${folder},`)
const groupOf = (name) => screen.getByRole('region', { name: nameOf(name) })

describe('Chats tab (level 2)', () => {
  it('is the whole screen of a workspace: no tabs (Artefatos is a module of its own), no Agentes, no Sessões (CA14)', async () => {
    await renderTab('Pessoal')
    expect(screen.queryByRole('tablist')).toBeNull()
    expect(screen.queryByRole('tab')).toBeNull()
    expect(screen.queryByRole('tabpanel')).toBeNull()
    expect(document.querySelector('.v3-ws-chats')).toBeTruthy()
  })

  it('keeps working below 1024 px: the chats are listed, with no "Abra no computador"', async () => {
    window.matchMedia = (query) => ({
      media: query,
      matches: query === NARROW_WINDOW_QUERY,
      addEventListener: () => {},
      removeEventListener: () => {},
    })
    await renderTab('Pessoal')
    expect(within(groupOf('tn-sandbox')).getByRole('link', { name: /Aprovar migração/ })).toBeTruthy()
    expect(screen.queryByRole('heading', { name: 'Abra no computador' })).toBeNull()
  })

  it('groups the chats by project with a heading and a count each', async () => {
    await renderTab('Pessoal')
    const sandbox = groupOf('tn-sandbox')
    expect(within(sandbox).getByRole('heading', { level: 2, name: nameOf('tn-sandbox') })).toBeTruthy()
    expect(within(sandbox).getByText('1 chat')).toBeTruthy()
    expect(groupOf('dotfiles')).toBeTruthy()
    expect(groupOf('Sem pasta')).toBeTruthy()
    expect(within(groupOf('Sem pasta')).getByText('Conversa na raiz')).toBeTruthy()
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
    // the whole line is the link, and its name has every visible word: "{title}, {agent}, {state}, {time}" (2.5.3)
    expect(chat.getAttribute('aria-label')).toBe('Aprovar migração, Claude, precisa de você · retomável, há 5 min')

    const terminal = within(groupOf('dotfiles')).getByRole('link')
    expect(within(terminal).getByText('Codex')).toBeTruthy()
    expect(within(terminal).getByText('rodando')).toBeTruthy()
    expect(within(terminal).getByText('—').getAttribute('aria-hidden')).toBe('true')
    expect(terminal.getAttribute('aria-label')).toBe('Ajustar zsh, Codex, rodando, sem horário')
    // the line has neither the folder, nor the project, nor a menu
    expect(within(chat).queryByText('tn-sandbox')).toBeNull()
    expect(within(chat).queryByText('Pessoal')).toBeNull()
    expect(within(groupOf('tn-sandbox')).queryByRole('button', { name: /mais ações|⋯/i })).toBeNull()
  })

  it('lists the folders in a fixed order, by name (the one that needs you does not jump up), and "Sem pasta" last', async () => {
    await renderTab('Pessoal')
    // the groups of the list, not the "Esperando você" strip that sits above it
    const headings = [...document.querySelectorAll('.v3-ws-chats .v3-folders__name')].map((node) => node.textContent)
    expect(headings.indexOf('dotfiles')).toBeLessThan(headings.indexOf('tn-sandbox'))
    expect(headings.at(-1)).toBe('Sem pasta')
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
    const line = screen.getByText(/Pastas sem chat:/).closest('p')
    expect(line.textContent).toContain('silent')
    expect(line.textContent).not.toContain('tn-sandbox')
    expect(within(line).getByRole('button', { name: 'Novo chat em silent' })).toBeTruthy()
  })

  it('renders project names and titles as text, never as HTML', async () => {
    await renderTab('Pessoal')
    const group = groupOf('<b>x</b> ' + String.fromCharCode(0x202e) + 'abc')
    expect(within(group).getByText('Título <i>html</i>')).toBeTruthy()
    // the only <b> is the title of the row itself
    expect([...group.querySelectorAll('b')].map((node) => node.textContent)).toEqual(['Título <i>html</i>'])
    expect(group.querySelector('i')).toBeNull()
  })

  it('says there is no chat yet, with the workspace name, when the workspace has none', async () => {
    await renderTab('Estudos')
    expect(screen.getByRole('heading', { level: 2, name: 'Este projeto ainda não tem chats' })).toBeTruthy()
    expect(screen.getByText('Comece um chat nele ou veja os chats de todos os projetos.')).toBeTruthy()
    expect(screen.getByText(/Pastas sem chat:/).closest('p').textContent).toContain('x')
  })

  it('says nothing is outside the workspaces in the "Sem workspace" scope when nothing is', async () => {
    await renderTab('__none', { data: { persisted: {}, active: {} } })
    expect(screen.getByRole('heading', { level: 2, name: 'Nenhuma sessão fora dos projetos.' })).toBeTruthy()
    expect(screen.queryByText(/Pastas sem chat/)).toBeNull()
  })

  it('lists the sessions outside the workspaces by their location in the "Sem workspace" scope', async () => {
    await renderTab('__none')
    expect(groupOf('Sem projeto › NewCo/api')).toBeTruthy()
    expect(screen.queryByText(/Pastas sem chat/)).toBeNull()
  })

  it('a tab left in the view state by an older screen reads as Chats, on the same workspace and on another one (CA14)', async () => {
    mockData()
    const sessions = { ...INERT_SESSIONS, chats: CHATS }
    const { rerender } = render(<Tree workspaceKey="Pessoal" sessions={sessions} show={false} />)
    act(() => seenView.setTab('artifacts'))
    rerender(<Tree workspaceKey="Pessoal" sessions={sessions} />)
    await waitFor(() => expect(screen.queryByText('Carregando projetos…')).toBeNull())
    expect(screen.queryByRole('tab')).toBeNull()
    expect(document.querySelector('.v3-ws-chats')).toBeTruthy()

    rerender(<Tree workspaceKey="Pessoal" sessions={sessions} show={false} />)
    rerender(<Tree workspaceKey="Estudos" sessions={sessions} />)
    await waitFor(() => expect(screen.queryByText('Carregando projetos…')).toBeNull())
    expect(screen.queryByRole('tab')).toBeNull()
    expect(screen.getByRole('checkbox', { name: 'Só quem espera você' })).toBeTruthy()
  })

  it('applies "Só quem espera você" to the chats, and says so when nobody waits', async () => {
    await renderTab('Pessoal')
    fireEvent.click(screen.getByRole('checkbox', { name: 'Só quem espera você' }))
    expect(screen.getByText('Aprovar migração')).toBeTruthy()
    expect(screen.queryByText('Ajustar zsh')).toBeNull()
    expect(screen.queryByText(/Pastas sem chat/)).toBeNull()
  })

  it('shows the filter empty state when the filter leaves no chat', async () => {
    await renderTab('Estudos')
    fireEvent.click(screen.getByRole('checkbox', { name: 'Só quem espera você' }))
    expect(screen.getByRole('heading', { name: 'Ninguém está esperando você aqui' })).toBeTruthy()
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

  it('"Recente" keeps the chats active in the last 24 hours; a terminal, which has no time, comes back when it is off', async () => {
    const chats = [...CHATS, { session_key: 'Pessoal::claude', updated_at: Math.floor(Date.now() / 1000) - 30 * 3600 }]
    await renderTab('Pessoal', { chats })
    fireEvent.click(screen.getByRole('button', { name: 'Recente' }))
    expect(pressed('Recente')).toBe('true')
    expect(screen.getByText('Aprovar migração')).toBeTruthy()
    expect(screen.queryByText('Conversa na raiz')).toBeNull()
    expect(screen.queryByText('Ajustar zsh')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Recente' }))
    expect(pressed('Recente')).toBe('false')
    expect(screen.getByText('Ajustar zsh')).toBeTruthy()
    expect(screen.getByText('Conversa na raiz')).toBeTruthy()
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
    expect(screen.queryByText(/Pastas sem chat/)).toBeNull()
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
    expect(screen.getByRole('heading', { level: 2, name: 'Nenhum chat neste filtro' })).toBeTruthy()
    expect(screen.queryByRole('heading', { name: /^Este projeto ainda não tem chats/ })).toBeNull()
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
    fireEvent.click(screen.getByRole('button', { name: 'Recente' }))

    rerender(<Tree workspaceKey="Pessoal" sessions={sessions} show={false} />)
    rerender(<Tree workspaceKey="Pessoal" sessions={sessions} />)
    await waitFor(() => expect(screen.queryByText('Carregando projetos…')).toBeNull())
    expect(screen.getByRole('searchbox', { name: 'Buscar chat' }).value).toBe('zsh')
    expect(pressed('Recente')).toBe('true')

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
    expect(screen.getByRole('heading', { name: 'Ninguém está esperando você aqui' })).toBeTruthy()
    expect(screen.getByRole('searchbox', { name: 'Buscar chat' }).value).toBe('zzzz')
    expect(screen.getByRole('button', { name: /^Rodando/ }).getAttribute('aria-pressed')).toBe('true')
    fireEvent.click(screen.getByRole('button', { name: /^Rodando/ }))
    fireEvent.change(screen.getByRole('searchbox', { name: 'Buscar chat' }), { target: { value: '' } })
    expect(seenView.getChatsFilters('Estudos')).toEqual({ q: '', state: 'all', recent: 'all', folder: '' })
  })

  it('"Limpar filtros" of the waiting-only empty state clears the search and chips of the workspace too', async () => {
    await renderTab('Estudos')
    act(() => seenView.setChatsFilters('Estudos', { q: 'zzzz', recent: '24h' }))
    fireEvent.click(screen.getByRole('checkbox', { name: 'Só quem espera você' }))
    fireEvent.click(screen.getByRole('button', { name: 'Limpar filtros' }))
    expect(screen.getByRole('checkbox', { name: 'Só quem espera você' }).checked).toBe(false)
    expect(seenView.getChatsFilters('Estudos')).toEqual({ q: '', state: 'all', recent: 'all', folder: '' })
    expect(screen.getByRole('heading', { level: 2, name: 'Este projeto ainda não tem chats' })).toBeTruthy()
  })

  it('shows the plain empty state, not "Nenhum chat para esses filtros", when the list is empty without the filters', async () => {
    await renderTab('Estudos')
    act(() => seenView.setChatsFilters('Estudos', { q: 'zzzz' }))
    expect(screen.getByRole('heading', { level: 2, name: 'Este projeto ainda não tem chats' })).toBeTruthy()
    expect(screen.queryByRole('heading', { name: 'Nenhum chat neste filtro' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Limpar filtros' })).toBeNull()
  })
})

// The Board and its summary are a module of their own: modules/board/BoardScreen.test.jsx.
describe('Chats tab in "Todos" (no project in the address)', () => {
  it('shows the chats and no tabs by default', async () => {
    mockData()
    render(<Tree workspaceKey={undefined} sessions={{ ...INERT_SESSIONS, chats: CHATS }} />)
    await waitFor(() => expect(screen.queryByText('Carregando projetos…')).toBeNull())
    expect(screen.queryByRole('tab')).toBeNull()
    expect(document.querySelector('.v3-ws-chats')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Resumo do board' })).toBeNull()
  })

  it('shows every folder of every project, with its project beside the name, and never an idle-folders line', async () => {
    mockData()
    render(<Tree workspaceKey={undefined} sessions={{ ...INERT_SESSIONS, chats: CHATS }} />)
    await waitFor(() => expect(screen.queryByText('Carregando projetos…')).toBeNull())
    const sandbox = groupOf('tn-sandbox')
    expect(sandbox.querySelector('.v3-folders__project').textContent).toBe('· Pessoal')
    expect(within(sandbox).getByRole('button', { name: /^tn-sandbox,\s?Pessoal,\s?1 chat,\s?1 esperando você$/ })).toBeTruthy()
    // a folder outside every project already carries its location: no project label
    const outside = groupOf('Sem projeto › NewCo/api')
    expect(outside.querySelector('.v3-folders__project')).toBeNull()
    expect(screen.queryByText(/Pastas sem chat/)).toBeNull()
  })

  it('says "Nenhuma sessão ainda." when there is no session at all', async () => {
    mockData({ persisted: {}, active: {} })
    render(<Tree workspaceKey={undefined} sessions={INERT_SESSIONS} />)
    await waitFor(() => expect(screen.queryByText('Carregando projetos…')).toBeNull())
    expect(screen.getByRole('heading', { level: 2, name: 'Nenhuma sessão ainda.' })).toBeTruthy()
    // "Todos" has no empty-state button of its own: "Novo chat" is the one of the header
    expect(within(document.querySelector('.v3-ws-chats')).queryByRole('button', { name: /Novo chat/ })).toBeNull()
  })
})

describe('Chats tab: nothing but reads', () => {
  it('only sends GET requests to the four read endpoints with the tab open', async () => {
    const respond = {
      '/api/workspaces?include_archived=1': REGISTRY,
      '/api/agents': AGENTS,
      '/api/sessions/active': ACTIVE,
      '/api/sessions/persisted': PERSISTED,
    }
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (url) => {
      if (!(url in respond)) throw new Error(`unexpected request: ${url}`)
      return { ok: true, status: 200, json: async () => respond[url] }
    })
    render(<Tree workspaceKey="Pessoal" sessions={{ ...INERT_SESSIONS, chats: CHATS }} />)
    await screen.findByRole('region', { name: nameOf('tn-sandbox') })
    fireEvent.click(within(groupOf('tn-sandbox')).getByRole('link'))
    expect(fetchSpy.mock.calls.length).toBeGreaterThanOrEqual(4)
    for (const [url, init] of fetchSpy.mock.calls) {
      expect(url in respond, `unexpected URL ${url}`).toBe(true)
      expect(init === undefined || init.method === undefined || init.method === 'GET', `non-GET to ${url}`).toBe(true)
    }
  })
})

describe('automation chats are not listed (card 413)', () => {
  const AUTO = 'Pessoal/tn-sandbox::claude::auto1'
  const IN_TERMINAL = 'Pessoal/dotfiles::claude::auto2'
  const data = {
    persisted: {
      ...PERSISTED,
      [AUTO]: { display_name: 'Rotina diária', needs_attention: true },
      [IN_TERMINAL]: { display_name: 'Rotina no terminal', needs_attention: true },
    },
  }

  it('shows them nowhere: list, strip, folder selector and counts; the manual ones keep their names', async () => {
    await renderTab('Pessoal', { data, hiddenKeys: new Set([AUTO, IN_TERMINAL]) })
    expect(screen.queryByText('Rotina diária')).toBeNull()
    expect(screen.queryByText('Rotina no terminal')).toBeNull()
    expect(within(groupOf('tn-sandbox')).getByText('1 chat')).toBeTruthy()
    expect(within(groupOf('tn-sandbox')).getByText('Aprovar migração')).toBeTruthy()
    const strip = screen.getByRole('region', { name: 'Esperando você' })
    expect(within(strip).queryByText(/dotfiles/)).toBeNull()
  })

  it('takes a folder with only automation chats as a folder without a chat', async () => {
    await renderTab('Pessoal', {
      data: { persisted: { [AUTO]: { display_name: 'Rotina diária', needs_attention: false } }, active: {} },
      hiddenKeys: new Set([AUTO]),
    })
    expect(screen.queryByText('Rotina diária')).toBeNull()
    expect(screen.getByText(/Pastas sem chat:/).closest('p').textContent).toContain('tn-sandbox')
  })
})
