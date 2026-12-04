// "Todos os chats": the filters live in the address (search = replace, chips = push), the list is grouped
// workspace > project, a poll tick keeps the collapses and the typed text, and the heading takes the focus.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { api } from '../../../../services/api.js'
import { workspacesApi } from '../../../../services/workspacesApi.js'
import { useRoute } from '../../../../hooks/useRoute.js'
import { IslandProvider } from '../../IslandContext.jsx'
import { ProjectsViewProvider } from '../../ProjectsViewContext.jsx'
import { INERT_SESSIONS, ProjectsSessionsContext } from '../../sessions/useProjectsSessions.js'
import AllChatsScreen from './AllChatsScreen.jsx'
import { POLL_INTERVAL_MS } from './useProjectsOverview.js'

const folder = [{ id: 1, path: 'D:\\x', is_primary: true, position: 0, exists: true }]
const project = (id, key, name) => ({ id, key, name, origin: 'seed', archived: false, primary_locked: false, folders: folder })
const REGISTRY = {
  seeded: null,
  workspaces: [
    { id: 1, key: 'Pessoal', name: 'Pessoal', origin: 'seed', archived: false, projects: [project(1, 'Pessoal/a', 'alfa'), project(2, 'Pessoal/b', 'beta')] },
    { id: 2, key: 'Estudos', name: 'Estudos', origin: 'user', archived: false, projects: [project(3, 'Estudos/x', 'xis')] },
  ],
}
const AGENTS = [{ id: 'claude', nome: 'Claude', ia: 'claude' }]
const PERSISTED = {
  'Pessoal/a::claude': { display_name: 'Pix pago', needs_attention: true },
  'Pessoal/b::claude': { display_name: 'Rotina', needs_attention: false },
  Pessoal: { display_name: 'Raiz', needs_attention: false },
  'Estudos/x::claude': { display_name: 'Estudo', needs_attention: false },
  'NewCo/y::claude': { display_name: 'Fora', needs_attention: false },
}
const ACTIVE = { 'Pessoal/b::claude': { status: 'running', connected: true, needs_attention: false } }

function mockData({ persisted = PERSISTED, active = ACTIVE } = {}) {
  vi.spyOn(workspacesApi, 'fetchWorkspaces').mockResolvedValue(REGISTRY)
  vi.spyOn(api, 'fetchAgents').mockResolvedValue(AGENTS)
  vi.spyOn(api, 'fetchCards').mockResolvedValue([])
  vi.spyOn(api, 'fetchBoardColumns').mockResolvedValue([])
  vi.spyOn(api, 'fetchActiveSessions').mockResolvedValue(active)
  vi.spyOn(api, 'fetchPersistedSessions').mockResolvedValue(persisted)
}

// What the shell does: reads the address with the real router and hands the screen its three props.
function Harness({ onPush }) {
  const [, navigate, replace, search] = useRoute()
  const push = (to) => { onPush?.(to); navigate(to) }
  return <AllChatsScreen search={search} navigate={push} replace={replace} />
}

async function renderScreen({ url = '/projects/chats', sessions = {}, ...data } = {}) {
  window.history.replaceState({}, '', url)
  mockData(data)
  const reports = []
  const goTo = vi.fn()
  const openChat = vi.fn()
  const onPush = vi.fn()
  const utils = render(
    <IslandProvider value={(report) => reports.push(report)}>
      <ProjectsSessionsContext.Provider value={{ ...INERT_SESSIONS, goTo, openChat, ...sessions }}>
        <ProjectsViewProvider>
          <Harness onPush={onPush} />
        </ProjectsViewProvider>
      </ProjectsSessionsContext.Provider>
    </IslandProvider>,
  )
  await waitFor(() => expect(screen.queryByText('Carregando projetos…')).toBeNull())
  return { ...utils, goTo, openChat, onPush, lastReport: () => reports.filter(Boolean).at(-1) }
}

const rowTitles = () => [...document.querySelectorAll('.v3-ws-chat__title b')].map((node) => node.textContent)
const address = () => window.location.pathname + window.location.search

beforeEach(() => { window.localStorage.clear() })
afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.restoreAllMocks()
  window.history.replaceState({}, '', '/')
  document.title = ''
})

describe('AllChatsScreen: address and filters', () => {
  it('opens already filtered by the address (CA01)', async () => {
    await renderScreen({ url: '/projects/chats?state=needs_you&q=pix' })
    expect(rowTitles()).toEqual(['Pix pago'])
    expect(screen.getByRole('searchbox', { name: 'Buscar chat' }).value).toBe('pix')
    expect(screen.getByRole('button', { name: /Esperando você/ }).getAttribute('aria-pressed')).toBe('true')
  })

  it('ignores an invalid value in the address and lists everything (CA01)', async () => {
    await renderScreen({ url: '/projects/chats?state=bogus&live=nope' })
    expect(rowTitles()).toHaveLength(5)
    expect(screen.getByRole('button', { name: /^Todos/ }).getAttribute('aria-pressed')).toBe('true')
  })

  it('typing in the search replaces the address, with no new history entry (CA02)', async () => {
    const { onPush } = await renderScreen()
    const before = window.history.length
    fireEvent.change(screen.getByRole('searchbox', { name: 'Buscar chat' }), { target: { value: 'estudo' } })
    expect(address()).toBe('/projects/chats?q=estudo')
    expect(window.history.length).toBe(before)
    expect(onPush).not.toHaveBeenCalled()
    expect(rowTitles()).toEqual(['Estudo'])
  })

  it('a chip pushes a new entry to the address (CA02)', async () => {
    const { onPush } = await renderScreen()
    const before = window.history.length
    fireEvent.click(screen.getByRole('button', { name: /Rodando/ }))
    expect(onPush).toHaveBeenCalledWith('/projects/chats?state=running')
    expect(address()).toBe('/projects/chats?state=running')
    expect(window.history.length).toBe(before + 1)
    expect(rowTitles()).toEqual(['Rotina'])
  })

  it('the Ativas / Salvas chips write live to the address and keep the other filters', async () => {
    await renderScreen({ url: '/projects/chats?state=needs_you' })
    fireEvent.click(screen.getByRole('button', { name: 'Salvas' }))
    expect(address()).toBe('/projects/chats?state=needs_you&live=saved')
  })

  it('shows the counts on the state chips', async () => {
    await renderScreen()
    expect(within(screen.getByRole('button', { name: /^Todos/ })).getByText('5')).toBeTruthy()
    expect(within(screen.getByRole('button', { name: /Esperando você/ })).getByText('1')).toBeTruthy()
    expect(within(screen.getByRole('button', { name: /Rodando/ })).getByText('1')).toBeTruthy()
  })

  it('keeps the header totals unfiltered whatever the search and chips say', async () => {
    await renderScreen({ url: '/projects/chats?state=running&live=active&q=rotina' })
    expect(screen.getByText('5 chats · 1 esperando você')).toBeTruthy()
  })

  it('goes back to the previous filter on the browser Back button, text included (CA01)', async () => {
    await renderScreen()
    fireEvent.click(screen.getByRole('button', { name: /Rodando/ }))
    expect(rowTitles()).toEqual(['Rotina'])
    act(() => {
      window.history.replaceState({}, '', '/projects/chats?state=needs_you&q=pix')
      window.dispatchEvent(new PopStateEvent('popstate'))
    })
    expect(rowTitles()).toEqual(['Pix pago'])
    expect(screen.getByRole('searchbox', { name: 'Buscar chat' }).value).toBe('pix')
  })

  it('keeps what is being typed (a trailing space) while the address holds the trimmed text', async () => {
    await renderScreen()
    const input = screen.getByRole('searchbox', { name: 'Buscar chat' })
    fireEvent.change(input, { target: { value: 'pix ' } })
    expect(input.value).toBe('pix ')
    expect(address()).toBe('/projects/chats?q=pix')
  })

  it('clears the filters from the "no result" state', async () => {
    await renderScreen({ url: '/projects/chats?q=nada+disso' })
    expect(screen.getByText('Nenhum resultado para os filtros')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Limpar filtros' }))
    expect(address()).toBe('/projects/chats')
    expect(rowTitles()).toHaveLength(5)
  })
})

describe('AllChatsScreen: list', () => {
  it('groups workspace > project, "Sem projeto" without "+", and "Sem workspace" last (CA05)', async () => {
    await renderScreen()
    const sections = [...document.querySelectorAll('.v3-allchats__workspace')]
    expect(sections.map((section) => within(section).getByRole('heading', { level: 2 }).textContent.trim())).toEqual([
      expect.stringContaining('Pessoal'), expect.stringContaining('Estudos'), expect.stringContaining('Sem workspace'),
    ])
    const root = screen.getByRole('heading', { level: 3, name: /Sem projeto/ }).closest('section')
    expect(within(root).queryByRole('button', { name: /Novo chat/ })).toBeNull()
  })

  it('opens a chat with a plain click on its row (CA03)', async () => {
    const { openChat } = await renderScreen()
    fireEvent.click(screen.getByRole('link', { name: /Estudo/ }), { button: 0 })
    expect(openChat).toHaveBeenCalledWith('Estudos/x::claude')
  })

  it('the heading is "Todos os chats", focusable, and the title is the Projetos one (CA07)', async () => {
    await renderScreen()
    const heading = screen.getByRole('heading', { level: 1, name: 'Todos os chats' })
    expect(heading.getAttribute('tabindex')).toBe('-1')
    expect(document.title).toBe('Projetos · TaskNexus')
  })

  it('has the navigation with "Todos os chats" as the current page', async () => {
    await renderScreen()
    const nav = screen.getByRole('navigation', { name: 'Projetos' })
    expect(within(nav).getByRole('link', { name: /Todos os chats/ }).getAttribute('aria-current')).toBe('page')
    expect(within(nav).getByRole('link', { name: 'Workspaces' }).getAttribute('href')).toBe('/projects')
  })

  it('shows the failure state without the registry', async () => {
    mockData()
    vi.spyOn(workspacesApi, 'fetchWorkspaces').mockRejectedValue(Object.assign(new Error('x'), { status: 500 }))
    window.history.replaceState({}, '', '/projects/chats')
    render(
      <ProjectsSessionsContext.Provider value={INERT_SESSIONS}>
        <ProjectsViewProvider><Harness /></ProjectsViewProvider>
      </ProjectsSessionsContext.Provider>,
    )
    expect(await screen.findByRole('alert')).toBeTruthy()
    expect(screen.getByRole('heading', { level: 1, name: 'Todos os chats' })).toBeTruthy()
  })
})

describe('AllChatsScreen: island', () => {
  it('"Ver quem espera" opens the list filtered by who waits', async () => {
    const { lastReport, onPush } = await renderScreen()
    await waitFor(() => expect(lastReport()?.actions?.map((action) => action.label)).toEqual(['Ver quem espera']))
    act(() => { lastReport().actions[0].onClick() })
    expect(onPush).toHaveBeenCalledWith('/projects/chats?state=needs_you')
    expect(rowTitles()).toEqual(['Pix pago'])
  })
})

describe('AllChatsScreen: poll (CA06)', () => {
  it('two ticks keep the collapsed group and the focused, typed search box', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
    await renderScreen()
    const toggle = screen.getByRole('button', { name: /^alfa/ })
    fireEvent.click(toggle)
    expect(screen.queryByRole('link', { name: /Pix pago/ })).toBeNull()
    const input = screen.getByRole('searchbox', { name: 'Buscar chat' })
    fireEvent.change(input, { target: { value: 'c' } })
    input.focus()

    for (let tick = 0; tick < 2; tick += 1) {
      await act(async () => { await vi.advanceTimersByTimeAsync(POLL_INTERVAL_MS) })
    }
    expect(api.fetchPersistedSessions.mock.calls.length).toBeGreaterThanOrEqual(3)
    expect(screen.getByRole('button', { name: /^alfa/ }).getAttribute('aria-expanded')).toBe('false')
    expect(document.activeElement).toBe(screen.getByRole('searchbox', { name: 'Buscar chat' }))
    expect(screen.getByRole('searchbox', { name: 'Buscar chat' }).value).toBe('c')
  })
})
