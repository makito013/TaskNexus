// "Todos" of Projetos (the chats of every project, one accordion section per folder): the folder filter, the fold of a
// folder and of all of them, the search forcing the folders open, and the filters that "Limpar filtros" does and does not
// reach. Read-only: nothing here writes a chat.
import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, screen, fireEvent, waitFor, within, cleanup, act } from '@testing-library/react'
import { api } from '../../../../services/api.js'
import { workspacesApi } from '../../../../services/workspacesApi.js'
import { installDialogElementStub } from '../../../../test/dialogElementStub.js'
import { IslandProvider } from '../../IslandContext.jsx'
import { ProjectsViewProvider, useProjectsView } from '../../ProjectsViewContext.jsx'
import { INERT_SESSIONS, ProjectsSessionsContext } from '../../sessions/useProjectsSessions.js'
import { POLL_INTERVAL_MS } from './useProjectsOverview.js'
import ProjectsScreen from './ProjectsScreen.jsx'

installDialogElementStub()
afterEach(() => {
  vi.useRealTimers()
  cleanup()
  vi.restoreAllMocks()
})

const folder = (id, path) => ({ id, path, is_primary: true, position: 0, exists: true })
const project = (id, key, name) => ({ id, key, name, origin: 'seed', archived: false, primary_locked: true, folders: [folder(id, `D:\\p\\${key}`)] })
const REGISTRY = {
  seeded: null,
  workspaces: [
    { id: 1, key: 'Pessoal', name: 'Pessoal', origin: 'seed', archived: false, projects: [project(1, 'Pessoal/alfa', 'alfa'), project(2, 'Pessoal/beta', 'beta')] },
    { id: 2, key: 'Estudos', name: 'Estudos', origin: 'user', archived: false, projects: [project(3, 'Estudos/gama', 'gama')] },
  ],
}
const PERSISTED = {
  'Pessoal/alfa::claude': { display_name: 'Aprovar migração', needs_attention: true },
  'Pessoal/beta::claude': { display_name: 'Ajustar zsh', needs_attention: false },
  'Estudos/gama::claude': { display_name: 'Ler paper', needs_attention: false },
}

function mockData(persisted = PERSISTED) {
  vi.spyOn(workspacesApi, 'fetchWorkspaces').mockResolvedValue(REGISTRY)
  vi.spyOn(api, 'fetchAgents').mockResolvedValue([{ id: 'claude', nome: 'Claude', ia: 'claude' }])
  vi.spyOn(api, 'fetchCards').mockResolvedValue([])
  vi.spyOn(api, 'fetchBoardColumns').mockResolvedValue([])
  vi.spyOn(api, 'fetchActiveSessions').mockResolvedValue({})
  vi.spyOn(api, 'fetchPersistedSessions').mockResolvedValue(persisted)
}

let seenView
function Probe() {
  seenView = useProjectsView()
  return null
}

async function renderTodos({ sessions = {}, persisted } = {}) {
  mockData(persisted)
  const openChat = vi.fn()
  const utils = render(
    <IslandProvider value={() => {}}>
      <ProjectsSessionsContext.Provider value={{ ...INERT_SESSIONS, openChat, goTo: vi.fn(), ...sessions }}>
        <ProjectsViewProvider>
          <Probe />
          <ProjectsScreen workspaceKey="" />
        </ProjectsViewProvider>
      </ProjectsSessionsContext.Provider>
    </IslandProvider>,
  )
  await waitFor(() => expect(screen.queryByText('Carregando projetos…')).toBeNull())
  return { ...utils, openChat }
}

const nameOf = (name) => (accessible) => accessible === name || accessible.startsWith(`${name},`)
const folderRegion = (name) => screen.getByRole('region', { name: nameOf(name) })
const folderToggle = (name) => within(folderRegion(name)).getByRole('button', { name: new RegExp(`^${name}`) })
const pickFolder = (optionName) => {
  fireEvent.click(screen.getByRole('combobox', { name: /^Pasta/ }))
  fireEvent.click(screen.getByRole('option', { name: new RegExp(`^${optionName}`) }))
}

describe('Projetos "Todos": the accordion', () => {
  it('draws one section per folder with its project, count and the people waiting, and opens a chat from its row', async () => {
    const { openChat } = await renderTodos()
    expect(within(folderRegion('alfa')).getByRole('button', { name: /^alfa,\s?Pessoal,\s?1 chat,\s?1 esperando você$/ })).toBeTruthy()
    expect(folderRegion('gama').querySelector('.v3-folders__project').textContent).toBe('· Estudos')
    fireEvent.click(within(folderRegion('alfa')).getByRole('link', { name: /Aprovar migração/ }))
    expect(openChat).toHaveBeenCalledWith('Pessoal/alfa::claude')
  })

  it('folds one folder on its header and keeps the others open', async () => {
    await renderTodos()
    fireEvent.click(folderToggle('beta'))
    expect(folderToggle('beta').getAttribute('aria-expanded')).toBe('false')
    expect(within(folderRegion('beta')).queryByRole('link')).toBeNull()
    expect(folderToggle('alfa').getAttribute('aria-expanded')).toBe('true')
    expect(seenView.getColumnState('@all-chats').collapsed).toEqual(['Pessoal/beta'])
  })

  it('"Esconder todos" folds every folder and turns into "Mostrar todos"', async () => {
    await renderTodos()
    fireEvent.click(screen.getByRole('button', { name: 'Esconder todos' }))
    for (const name of ['alfa', 'beta', 'gama']) expect(folderToggle(name).getAttribute('aria-expanded')).toBe('false')
    fireEvent.click(screen.getByRole('button', { name: 'Mostrar todos' }))
    for (const name of ['alfa', 'beta', 'gama']) expect(folderToggle(name).getAttribute('aria-expanded')).toBe('true')
  })

  it('the search opens every folder that matches, without writing the folds, and disables the toggle-all with the reason', async () => {
    await renderTodos()
    fireEvent.click(folderToggle('alfa'))
    fireEvent.change(screen.getByRole('searchbox', { name: 'Buscar chat' }), { target: { value: 'a' } })
    const region = folderRegion('alfa')
    expect(within(region).getByRole('link', { name: /Aprovar migração/ })).toBeTruthy()
    expect(within(region).queryByRole('button', { name: /^alfa/ })).toBeNull()
    expect(seenView.getColumnState('@all-chats').collapsed).toEqual(['Pessoal/alfa'])
    const all = screen.getByRole('button', { name: /^(Esconder|Mostrar) todos$/ })
    expect(all.getAttribute('aria-disabled')).toBe('true')
    expect(screen.getByText('Limpe a busca para esconder ou mostrar as pastas.')).toBeTruthy()
  })
})

describe('Projetos "Todos": the Pasta filter', () => {
  it('lists "Todas as pastas" and every folder with its project, and picking one leaves a single section with no toggle', async () => {
    await renderTodos()
    fireEvent.click(screen.getByRole('combobox', { name: /^Pasta/ }))
    const options = screen.getAllByRole('option').map((option) => option.textContent)
    expect(options[0].startsWith('Todas as pastas')).toBe(true)
    expect(options.some((text) => text.startsWith('alfa · Pessoal'))).toBe(true)
    fireEvent.click(screen.getByRole('option', { name: /^alfa/ }))
    expect(screen.getAllByRole('heading', { level: 2 }).filter((h) => /^(alfa|beta|gama)/.test(h.textContent))).toHaveLength(1)
    expect(screen.queryByRole('button', { name: /^(Esconder|Mostrar) todos$/ })).toBeNull()
    expect(screen.getByRole('heading', { level: 2, name: /^alfa/ })).toBeTruthy()
    expect(seenView.getChatsFilters('').folder).toBe('Pessoal/alfa')
  })

  it('a saved folder that is no longer in the scope reads as "Todas as pastas", is spoken once and is not rewritten', async () => {
    mockData()
    render(
      <IslandProvider value={() => {}}>
        <ProjectsSessionsContext.Provider value={{ ...INERT_SESSIONS, goTo: vi.fn() }}>
          <ProjectsViewProvider>
            <Probe />
            <Seed />
            <ProjectsScreen workspaceKey="" />
          </ProjectsViewProvider>
        </ProjectsSessionsContext.Provider>
      </IslandProvider>,
    )
    await waitFor(() => expect(screen.queryByText('Carregando projetos…')).toBeNull())
    expect(folderRegion('alfa')).toBeTruthy()
    expect(folderRegion('gama')).toBeTruthy()
    expect(screen.getByRole('status').textContent).toContain('Pasta anterior não está neste projeto. Mostrando todas as pastas.')
    expect(seenView.getChatsFilters('').folder).toBe('Sumiu/pasta')
  })

  it('"Limpar filtros" clears the search, the chips and the Pasta, and leaves the Projeto and archived alone', async () => {
    await renderTodos()
    pickFolder('alfa')
    fireEvent.change(screen.getByRole('searchbox', { name: 'Buscar chat' }), { target: { value: 'zzz-nada' } })
    fireEvent.click(await screen.findByRole('button', { name: 'Limpar filtros' }))
    expect(seenView.getChatsFilters('')).toEqual({ q: '', state: 'all', recent: 'all', folder: '' })
    expect(screen.getByRole('combobox', { name: /^Projeto/ }).textContent).toContain('Todos')
    expect(folderRegion('gama')).toBeTruthy()
  })

  it('a folder only hidden by "Só quem espera você" is not spoken as gone', async () => {
    await renderTodos()
    pickFolder('beta')
    fireEvent.click(screen.getByRole('checkbox', { name: 'Só quem espera você' }))
    expect(seenView.getChatsFilters('').folder).toBe('Pessoal/beta')
    expect(screen.queryByText(/Pasta anterior/)).toBeNull()
  })

  it('speaks again for each new fall of the saved folder, and not twice for the same one', async () => {
    await renderTodos()
    act(() => { seenView.setChatsFilters('', { folder: 'Sumiu/um' }) })
    expect(screen.getByRole('status').textContent).toContain('Pasta anterior não está neste projeto.')
    pickFolder('alfa')
    expect(screen.getByRole('status').textContent).toContain('Mostrando chats da pasta alfa.')
    act(() => { seenView.setChatsFilters('', { folder: 'Sumiu/dois' }) })
    expect(screen.getByRole('status').textContent).toContain('Pasta anterior não está neste projeto.')
  })

  it('two poll ticks keep the folded folder and the typed, focused search', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
    await renderTodos()
    fireEvent.click(folderToggle('beta'))
    const input = screen.getByRole('searchbox', { name: 'Buscar chat' })
    fireEvent.change(input, { target: { value: 'a' } })
    input.focus()
    const calls = api.fetchPersistedSessions.mock.calls.length
    for (let tick = 0; tick < 2; tick += 1) {
      await act(async () => { await vi.advanceTimersByTimeAsync(POLL_INTERVAL_MS) })
    }
    expect(api.fetchPersistedSessions.mock.calls.length).toBeGreaterThan(calls)
    expect(seenView.getColumnState('@all-chats').collapsed).toEqual(['Pessoal/beta'])
    expect(document.activeElement).toBe(screen.getByRole('searchbox', { name: 'Buscar chat' }))
    expect(screen.getByRole('searchbox', { name: 'Buscar chat' }).value).toBe('a')
  })
})

function Seed() {
  const view = useProjectsView()
  if (view.getChatsFilters('').folder === '') view.setChatsFilters('', { folder: 'Sumiu/pasta' })
  return null
}
