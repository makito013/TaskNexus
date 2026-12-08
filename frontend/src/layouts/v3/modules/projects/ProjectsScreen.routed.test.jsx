// ProjectsScreen with a route scope (`workspaceKey` prop, level 2 of Projetos): the breadcrumb, the h1 with
// the workspace name, the actions, the select as a shortcut that navigates, the "not found" state and the
// one-way URL -> context sync. Without the prop the screen is unchanged (the other test files).
import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, screen, fireEvent, waitFor, within, cleanup } from '@testing-library/react'
import { api } from '../../../../services/api.js'
import { workspacesApi } from '../../../../services/workspacesApi.js'
import { installDialogElementStub } from '../../../../test/dialogElementStub.js'
import { IslandProvider } from '../../IslandContext.jsx'
import { ProjectsViewProvider, useProjectsView } from '../../ProjectsViewContext.jsx'
import { INERT_SESSIONS, ProjectsSessionsContext } from '../../sessions/useProjectsSessions.js'
import { chooseScope, scopeValue } from '../../../../test/scopeCombobox.js'
import ProjectsScreen from './ProjectsScreen.jsx'
import { resetProjectScopeMemoryForTests } from './projectScopeStorage.js'

installDialogElementStub()
afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  window.localStorage.clear()
  resetProjectScopeMemoryForTests()
})

const folder = (id, path) => ({ id, path, is_primary: true, position: 0, exists: true })
const project = (id, key, name, extra = {}) => ({
  id, key, name, origin: 'seed', archived: false, primary_locked: true, folders: [folder(id, `D:\\projetos\\${key}`)], ...extra,
})
const workspace = (id, key, name, projects = [], extra = {}) => ({ id, key, name, origin: 'seed', archived: false, projects, ...extra })

const REGISTRY = {
  seeded: null,
  workspaces: [
    workspace(1, 'Pessoal', 'Pessoal', [project(1, 'Pessoal/tn-sandbox', 'tn-sandbox'), project(2, 'Pessoal/silent-a', 'silent-a')]),
    workspace(2, 'Estudos', 'Estudos', [project(3, 'Estudos/x', 'x')]),
    workspace(3, 'Velho', 'Velho', [project(4, 'Velho/old', 'old')], { archived: true }),
  ],
}
const AGENTS = [{ id: 'claude', nome: 'Claude', ia: 'claude' }]
const PERSISTED = {
  'Pessoal/tn-sandbox::claude': { display_name: 'Aprovar migração', needs_attention: true },
  'Estudos/x::claude': { display_name: 'Ler o paper', needs_attention: false },
}

function mockData({ registry = REGISTRY, persisted = PERSISTED } = {}) {
  vi.spyOn(workspacesApi, 'fetchWorkspaces').mockResolvedValue(registry)
  vi.spyOn(api, 'fetchAgents').mockResolvedValue(AGENTS)
  vi.spyOn(api, 'fetchCards').mockResolvedValue([])
  vi.spyOn(api, 'fetchBoardColumns').mockResolvedValue([])
  vi.spyOn(api, 'fetchActiveSessions').mockResolvedValue({})
  vi.spyOn(api, 'fetchPersistedSessions').mockResolvedValue(persisted)
}

// What the test wants to look at from inside the provider.
let seenView
function Probe() {
  seenView = useProjectsView()
  return null
}

function Tree({ workspaceKey, goTo, reports, show = true }) {
  return (
    <IslandProvider value={(report) => reports.push(report)}>
      <ProjectsSessionsContext.Provider value={{ ...INERT_SESSIONS, goTo }}>
        <ProjectsViewProvider>
          <Probe />
          {show ? <ProjectsScreen workspaceKey={workspaceKey} /> : null}
        </ProjectsViewProvider>
      </ProjectsSessionsContext.Provider>
    </IslandProvider>
  )
}

async function renderRouted(workspaceKey, data = {}) {
  mockData(data)
  const goTo = vi.fn()
  const reports = []
  const utils = render(<Tree workspaceKey={workspaceKey} goTo={goTo} reports={reports} />)
  await waitFor(() => expect(screen.queryByText('Carregando projetos…')).toBeNull())
  return { ...utils, goTo, reports, lastReport: () => reports.filter(Boolean).at(-1), props: { workspaceKey, goTo, reports } }
}

// The workspaces of the registry (their projects, buckets and registration actions) are in "Gerenciar projetos".
const openManage = () => fireEvent.click(screen.getByRole('button', { name: 'Gerenciar pastas' }))

describe('ProjectsScreen routed to a workspace', () => {
  it('shows the breadcrumb, the workspace name as the only h1 and no "Novo workspace"', async () => {
    await renderRouted('Pessoal')
    const crumb = screen.getByRole('navigation', { name: 'Caminho' })
    const home = within(crumb).getByRole('link', { name: 'Projetos' })
    expect(home.getAttribute('href')).toBe('/projects')
    expect(within(crumb).getByText('Pessoal').getAttribute('aria-current')).toBe('page')
    expect(screen.getAllByRole('heading', { level: 1 })).toHaveLength(1)
    const h1 = screen.getByRole('heading', { level: 1, name: 'Pessoal' })
    expect(h1.getAttribute('tabindex')).toBe('-1')
    expect(screen.queryByRole('button', { name: 'Novo projeto' })).toBeNull()
    expect(screen.getByRole('button', { name: 'Adicionar pasta' }).className).toContain('v3-button--secondary')
    expect(screen.getByRole('button', { name: 'Gerenciar pastas' }).className).toContain('v3-button--secondary')
    expect(screen.getByText('2 pastas · 1 sessão')).toBeTruthy()
  })

  it('only shows the sessions and projects of that workspace', async () => {
    await renderRouted('Pessoal')
    openManage()
    expect(screen.getByRole('region', { name: 'Projeto Pessoal' })).toBeTruthy()
    expect(screen.queryByRole('region', { name: 'Projeto Estudos' })).toBeNull()
    expect(screen.getByRole('tablist', { name: 'Seções' })).toBeTruthy()
  })

  it('goes back to the Workspaces with a plain click on the breadcrumb, not with a modified one', async () => {
    const { goTo } = await renderRouted('Pessoal')
    const home = screen.getByRole('link', { name: 'Projetos' })
    const swallow = (event) => event.preventDefault()
    document.addEventListener('click', swallow)
    try {
      fireEvent.click(home, { ctrlKey: true })
      expect(goTo).not.toHaveBeenCalled()
      fireEvent.click(home)
      expect(goTo).toHaveBeenCalledWith('/projects')
    } finally {
      document.removeEventListener('click', swallow)
    }
  })

  it('the Projeto selector navigates, and "Todos" goes to /projects, saving the choice before it navigates', async () => {
    const { goTo } = await renderRouted('Pessoal')
    expect(scopeValue()).toBe('Pessoal')
    chooseScope('Estudos')
    expect(goTo).toHaveBeenLastCalledWith('/projects/w/Estudos')
    expect(window.localStorage.getItem('tasknexus.v3.projectScope.projects')).toBe('Estudos')
    chooseScope('Todos')
    expect(goTo).toHaveBeenLastCalledWith('/projects')
    expect(window.localStorage.getItem('tasknexus.v3.projectScope.projects')).toBe('')
  })

  it('does not fall back to "all" or navigate by itself while the options settle (no loop)', async () => {
    const { goTo } = await renderRouted('Estudos')
    expect(scopeValue()).toBe('Estudos')
    expect(goTo).not.toHaveBeenCalled()
    expect(seenView.workspaceKey).toBe('Estudos')
  })

  it('says "Workspace não encontrado" for a key that is not in the registry, with a way back and no loop', async () => {
    const { goTo } = await renderRouted('Fantasma')
    expect(screen.getAllByRole('heading', { level: 1 })).toHaveLength(1)
    expect(screen.getByRole('heading', { level: 1, name: 'Projeto não encontrado' })).toBeTruthy()
    expect(screen.getByRole('link', { name: 'Voltar para Projetos' }).getAttribute('href')).toBe('/projects')
    expect(screen.queryByRole('tablist')).toBeNull()
    expect(screen.queryByRole('group', { name: 'Filtros' })).toBeNull()
    expect(goTo).not.toHaveBeenCalled()
  })

  it('shows an archived workspace of the route without asking to "Mostrar arquivados"', async () => {
    await renderRouted('Velho')
    openManage()
    expect(screen.getByRole('heading', { level: 1, name: 'Velho' })).toBeTruthy()
    expect(screen.getByRole('region', { name: 'Projeto Velho' })).toBeTruthy()
    expect(scopeValue()).toBe('Velho')
    expect(screen.queryByRole('button', { name: 'Adicionar pasta' })).toBeNull()
  })

  it('the "Sem workspace" scope shows the buckets outside the workspaces', async () => {
    await renderRouted('__none', {
      persisted: {
        'NewCo/api::claude': { display_name: 'Mapear API', needs_attention: false },
        '.w9/.p9::claude': { display_name: 'Perdido', needs_attention: false },
      },
    })
    openManage()
    expect(screen.getByRole('heading', { level: 1, name: 'Sem projeto' })).toBeTruthy()
    expect(screen.getByRole('region', { name: 'Sem projeto' })).toBeTruthy()
    expect(screen.getByRole('region', { name: 'Pasta não encontrada' })).toBeTruthy()
    expect(screen.queryByRole('region', { name: 'Projeto Pessoal' })).toBeNull()
  })

  it('"Ver quem espera" goes to the level 1 when nobody waits in this workspace', async () => {
    const { goTo, lastReport } = await renderRouted('Estudos')
    await waitFor(() => expect(lastReport()?.actions?.map((action) => action.label)).toEqual(['Ver quem espera']))
    lastReport().actions[0].onClick()
    expect(goTo).toHaveBeenCalledWith('/projects')
  })

  it('"Ver quem espera" stays in the workspace and focuses the strip when someone waits here', async () => {
    const { goTo, lastReport } = await renderRouted('Pessoal')
    await waitFor(() => expect(lastReport()?.actions?.map((action) => action.label)).toEqual(['Ver quem espera']))
    lastReport().actions[0].onClick()
    expect(goTo).not.toHaveBeenCalled()
    await waitFor(() => expect(document.activeElement?.id).toBe('waiting'))
    expect(seenView.workspaceKey).toBe('Pessoal')
  })
})

describe('the route decides the scope, one way (URL to context)', () => {
  it('copies the key of the route to the view context', async () => {
    await renderRouted('Pessoal')
    expect(seenView.workspaceKey).toBe('Pessoal')
  })

  it('opens on the entry tab when entering a workspace, whatever tab the context had', async () => {
    mockData()
    const goTo = vi.fn()
    const reports = []
    const { rerender } = render(<Tree workspaceKey="Pessoal" goTo={goTo} reports={reports} show={false} />)
    seenView.setTab('board')
    rerender(<Tree workspaceKey="Pessoal" goTo={goTo} reports={reports} />)
    await waitFor(() => expect(screen.queryByText('Carregando projetos…')).toBeNull())
    expect(screen.getByRole('tab', { name: 'Chats' }).getAttribute('aria-selected')).toBe('true')
    expect(screen.getByRole('tab', { name: 'Artefatos' }).getAttribute('aria-selected')).toBe('false')
  })

  it('keeps the chosen tab when the same workspace is reached again (back from a chat)', async () => {
    mockData()
    const goTo = vi.fn()
    const reports = []
    const { rerender } = render(<Tree workspaceKey="Pessoal" goTo={goTo} reports={reports} />)
    await waitFor(() => expect(screen.queryByText('Carregando projetos…')).toBeNull())
    fireEvent.click(screen.getByRole('tab', { name: 'Artefatos' }))
    expect(seenView.tab).toBe('artifacts')

    rerender(<Tree workspaceKey="Pessoal" goTo={goTo} reports={reports} show={false} />)
    rerender(<Tree workspaceKey="Pessoal" goTo={goTo} reports={reports} />)
    await waitFor(() => expect(screen.queryByText('Carregando projetos…')).toBeNull())
    expect(screen.getByRole('tab', { name: 'Artefatos' }).getAttribute('aria-selected')).toBe('true')
  })

  it('goes back to the entry tab when another workspace is entered', async () => {
    mockData()
    const goTo = vi.fn()
    const reports = []
    const { rerender } = render(<Tree workspaceKey="Pessoal" goTo={goTo} reports={reports} />)
    await waitFor(() => expect(screen.queryByText('Carregando projetos…')).toBeNull())
    fireEvent.click(screen.getByRole('tab', { name: 'Artefatos' }))

    rerender(<Tree workspaceKey="Pessoal" goTo={goTo} reports={reports} show={false} />)
    rerender(<Tree workspaceKey="Estudos" goTo={goTo} reports={reports} />)
    await waitFor(() => expect(screen.queryByText('Carregando projetos…')).toBeNull())
    expect(screen.getByRole('tab', { name: 'Chats' }).getAttribute('aria-selected')).toBe('true')
    expect(seenView.workspaceKey).toBe('Estudos')
  })
})
