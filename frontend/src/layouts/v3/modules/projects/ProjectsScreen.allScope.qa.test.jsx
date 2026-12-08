// QA edges of the Projetos accordion (Phase 2 PR2): more than six folders, one folder, zero chats, the filters that hide the
// saved folder, the search against the folds, and the folds surviving a remount. Read-only.
import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, screen, fireEvent, waitFor, within, cleanup } from '@testing-library/react'
import { api } from '../../../../services/api.js'
import { workspacesApi } from '../../../../services/workspacesApi.js'
import { installDialogElementStub } from '../../../../test/dialogElementStub.js'
import { IslandProvider } from '../../IslandContext.jsx'
import { ProjectsViewProvider, useProjectsView } from '../../ProjectsViewContext.jsx'
import { INERT_SESSIONS, ProjectsSessionsContext } from '../../sessions/useProjectsSessions.js'
import ProjectsScreen from './ProjectsScreen.jsx'

installDialogElementStub()
afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

const folder = (id, path) => ({ id, path, is_primary: true, position: 0, exists: true })
const project = (id, key, name) => ({ id, key, name, origin: 'seed', archived: false, primary_locked: true, folders: [folder(id, `D:\\p\\${key}`)] })

function registryOf(names) {
  return {
    seeded: null,
    workspaces: [
      { id: 1, key: 'Pessoal', name: 'Pessoal', origin: 'seed', archived: false, projects: names.map((name, index) => project(index + 1, `Pessoal/${name}`, name)) },
    ],
  }
}
const persistedOf = (names, waiting = []) => Object.fromEntries(
  names.map((name) => [`Pessoal/${name}::claude`, { display_name: `Chat ${name}`, needs_attention: waiting.includes(name) }]),
)

let seenView
function Probe() {
  seenView = useProjectsView()
  return null
}

function mockData(names, persisted) {
  vi.spyOn(workspacesApi, 'fetchWorkspaces').mockResolvedValue(registryOf(names))
  vi.spyOn(api, 'fetchAgents').mockResolvedValue([{ id: 'claude', nome: 'Claude', ia: 'claude' }])
  vi.spyOn(api, 'fetchCards').mockResolvedValue([])
  vi.spyOn(api, 'fetchBoardColumns').mockResolvedValue([])
  vi.spyOn(api, 'fetchActiveSessions').mockResolvedValue({})
  vi.spyOn(api, 'fetchPersistedSessions').mockResolvedValue(persisted)
}

const tree = (workspaceKey) => (
  <IslandProvider value={() => {}}>
    <ProjectsSessionsContext.Provider value={{ ...INERT_SESSIONS, openChat: vi.fn(), goTo: vi.fn() }}>
      <ProjectsViewProvider>
        <Probe />
        <ProjectsScreen workspaceKey={workspaceKey} />
      </ProjectsViewProvider>
    </ProjectsSessionsContext.Provider>
  </IslandProvider>
)

async function renderScope({ names, persisted, workspaceKey = '' }) {
  mockData(names, persisted ?? persistedOf(names))
  const utils = render(tree(workspaceKey))
  await waitFor(() => expect(screen.queryByText('Carregando projetos…')).toBeNull())
  return utils
}

const toggleOf = (name) => screen.getByRole('button', { name: new RegExp(`^${name},`) })

describe('Projetos accordion edges', () => {
  it('draws seven folders as plain groups (no landmark flood) that still fold one by one and all at once', async () => {
    const names = ['a1', 'a2', 'a3', 'a4', 'a5', 'a6', 'a7']
    await renderScope({ names })
    expect(screen.queryAllByRole('region').filter((el) => el.tagName === 'SECTION')).toHaveLength(0)
    expect(screen.getAllByRole('group').filter((el) => el.className === 'v3-folders__folder')).toHaveLength(7)
    fireEvent.click(toggleOf('a3'))
    expect(toggleOf('a3').getAttribute('aria-expanded')).toBe('false')
    expect(screen.getByRole('button', { name: 'Mostrar todos' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Mostrar todos' }))
    expect(toggleOf('a3').getAttribute('aria-expanded')).toBe('true')
    fireEvent.click(screen.getByRole('button', { name: 'Esconder todos' }))
    for (const name of names) expect(toggleOf(name).getAttribute('aria-expanded')).toBe('false')
  })

  it('shows one folder as a plain heading, with no fold button and no toggle-all', async () => {
    await renderScope({ names: ['solo'] })
    expect(screen.getByRole('heading', { level: 2, name: /^solo/ })).toBeTruthy()
    expect(screen.queryByRole('button', { name: /^solo,/ })).toBeNull()
    expect(screen.queryByRole('button', { name: /^(Esconder|Mostrar) todos$/ })).toBeNull()
    expect(screen.getByRole('link', { name: /Chat solo/ })).toBeTruthy()
  })

  it('a folder folded before the filter picked it is shown open (the filter wins) and its fold survives', async () => {
    await renderScope({ names: ['alfa', 'beta'] })
    fireEvent.click(toggleOf('alfa'))
    fireEvent.click(screen.getByRole('combobox', { name: /^Pasta/ }))
    fireEvent.click(screen.getByRole('option', { name: /^alfa/ }))
    expect(screen.getByRole('link', { name: /Chat alfa/ })).toBeTruthy()
    expect(seenView.getColumnState('@all-chats').collapsed).toEqual(['Pessoal/alfa'])
    fireEvent.click(screen.getByRole('combobox', { name: /^Pasta/ }))
    fireEvent.click(screen.getByRole('option', { name: /^Todas as pastas/ }))
    expect(toggleOf('alfa').getAttribute('aria-expanded')).toBe('false')
  })

  it('zero chats shows the empty state and no accordion, no toggle-all and no summary', async () => {
    await renderScope({ names: ['alfa', 'beta'], persisted: {} })
    expect(screen.queryByRole('button', { name: /^(Esconder|Mostrar) todos$/ })).toBeNull()
    expect(document.querySelector('.v3-folders')).toBeNull()
    expect(screen.getByText('Nenhuma sessão ainda.')).toBeTruthy()
  })

  it('"Só quem espera você" that hides the picked folder falls back to all folders and gives the folder back when turned off', async () => {
    await renderScope({ names: ['alfa', 'beta'], persisted: persistedOf(['alfa', 'beta'], ['alfa']) })
    fireEvent.click(screen.getByRole('combobox', { name: /^Pasta/ }))
    fireEvent.click(screen.getByRole('option', { name: /^beta/ }))
    expect(screen.queryByRole('link', { name: /Chat alfa/ })).toBeNull()
    fireEvent.click(screen.getByRole('checkbox', { name: 'Só quem espera você' }))
    // beta has nobody waiting: the saved folder is derived away, not rewritten
    expect(seenView.getChatsFilters('').folder).toBe('Pessoal/beta')
    expect(screen.getByRole('link', { name: /Chat alfa/ })).toBeTruthy()
    fireEvent.click(screen.getByRole('checkbox', { name: 'Só quem espera você' }))
    expect(screen.queryByRole('link', { name: /Chat alfa/ })).toBeNull()
    expect(screen.getByRole('link', { name: /Chat beta/ })).toBeTruthy()
  })

  it('a search that matches one folder opens it even when folded, hides the other, and clearing it brings the folds back', async () => {
    await renderScope({ names: ['alfa', 'beta', 'gama'] })
    fireEvent.click(toggleOf('alfa'))
    fireEvent.change(screen.getByRole('searchbox', { name: 'Buscar chat' }), { target: { value: 'alfa' } })
    expect(screen.getByRole('link', { name: /Chat alfa/ })).toBeTruthy()
    expect(screen.queryByRole('link', { name: /Chat beta/ })).toBeNull()
    fireEvent.change(screen.getByRole('searchbox', { name: 'Buscar chat' }), { target: { value: '' } })
    expect(toggleOf('alfa').getAttribute('aria-expanded')).toBe('false')
    expect(screen.getByRole('link', { name: /Chat beta/ })).toBeTruthy()
  })

  it('a search with no result shows the empty-filter box and "Limpar filtros" restores the list', async () => {
    await renderScope({ names: ['alfa', 'beta'] })
    fireEvent.change(screen.getByRole('searchbox', { name: 'Buscar chat' }), { target: { value: 'zzzz' } })
    expect(screen.getByText('Nenhum chat neste filtro')).toBeTruthy()
    expect(document.querySelector('.v3-folders__folder')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Limpar filtros' }))
    expect(screen.getByRole('link', { name: /Chat alfa/ })).toBeTruthy()
  })

  it('the folds and the Pasta of a scope survive a remount of the screen (the "‹" of a chat)', async () => {
    mockData(['alfa', 'beta'], persistedOf(['alfa', 'beta']))
    function Host({ show }) {
      return show ? <ProjectsScreen workspaceKey="" /> : <p>chat open</p>
    }
    const wrap = (show) => (
      <IslandProvider value={() => {}}>
        <ProjectsSessionsContext.Provider value={{ ...INERT_SESSIONS, openChat: vi.fn(), goTo: vi.fn() }}>
          <ProjectsViewProvider>
            <Host show={show} />
          </ProjectsViewProvider>
        </ProjectsSessionsContext.Provider>
      </IslandProvider>
    )
    const { rerender } = render(wrap(true))
    await waitFor(() => expect(screen.queryByText('Carregando projetos…')).toBeNull())
    fireEvent.click(toggleOf('beta'))
    rerender(wrap(false))
    expect(screen.getByText('chat open')).toBeTruthy()
    rerender(wrap(true))
    await waitFor(() => expect(screen.queryByText('Carregando projetos…')).toBeNull())
    expect(toggleOf('beta').getAttribute('aria-expanded')).toBe('false')
    expect(toggleOf('alfa').getAttribute('aria-expanded')).toBe('true')
  })

  it('inside one project the folds live under the project key and the rows carry no "⋯" menu', async () => {
    await renderScope({ names: ['alfa', 'beta'], workspaceKey: 'Pessoal' })
    fireEvent.click(toggleOf('alfa'))
    expect(seenView.getColumnState('Pessoal').collapsed).toEqual(['Pessoal/alfa'])
    expect(seenView.getColumnState('@all-chats').collapsed).toEqual([])
    const betaRegion = toggleOf('beta').closest('section')
    expect(within(betaRegion).queryByRole('button', { name: /Mais ações|⋯/ })).toBeNull()
    expect(document.body.textContent).not.toContain('⋯')
  })
})
