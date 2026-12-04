// "Gerenciar projetos": the registration actions that used to live in the Agentes tab. CA13 asks for one test
// per action, each one through the whole chain (button in the dialog -> the child dialog it opens, when there is
// one -> the registry API call -> the refetch), with workspacesApi mocked as ProjectsScreen.registration.test.jsx
// does. The Agentes tab is gone: nothing else offers these actions, so each test here is what proves the action
// was moved and not lost.
import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, screen, fireEvent, waitFor, within, cleanup } from '@testing-library/react'
import { api } from '../../../../services/api.js'
import { workspacesApi } from '../../../../services/workspacesApi.js'
import { installDialogElementStub } from '../../../../test/dialogElementStub.js'
import ManageProjectsDialog from './ManageProjectsDialog.jsx'
import ProjectsScreen from './ProjectsScreen.jsx'
import { buildRegistryIndex } from './registryIndex.js'

installDialogElementStub()
afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

const folder = (id, path) => ({ id, path, is_primary: true, position: 0, exists: true })
const project = (id, key, name, extra = {}) => ({
  id, key, name, origin: 'seed', archived: false, primary_locked: key.indexOf('.p') === -1,
  folders: [folder(id, `D:\\projetos\\${key}`)], ...extra,
})
const workspace = (id, key, name, projects = [], extra = {}) => ({ id, key, name, origin: 'seed', archived: false, projects, ...extra })

const REGISTRY = {
  seeded: null,
  workspaces: [
    workspace(1, 'Pessoal', 'Pessoal', [project(1, 'Pessoal/tn-sandbox', 'tn-sandbox'), project(4, 'Pessoal/old', 'old', { archived: true })]),
    workspace(3, '.w3', 'Estudos', []),
  ],
}
const AGENTS = [{ id: 'claude', nome: 'Claude', ia: 'claude' }]
const PERSISTED = {
  'Pessoal/tn-sandbox::claude': { display_name: 'Aprovar', needs_attention: false },
  'Pessoal/lab-voz::claude': { display_name: 'Explorar voz', needs_attention: false },
  'NewCo/api::claude': { display_name: 'Mapear API', needs_attention: false },
  '.w9/.p9::claude': { display_name: 'Perdido', needs_attention: false },
}
const DISCOVER = {
  root: 'D:\\projetos',
  scanned_in_ms: 2000,
  entries: [{
    legacy_key: 'Pessoal/lab-voz', name: 'lab-voz', path: 'D:\\projetos\\Pessoal\\lab-voz', client_key: 'Pessoal',
    used_by: [], adoptable_into_workspace_id: 1,
  }],
}

function mockData({ registry = REGISTRY, persisted = PERSISTED } = {}) {
  const fetchWorkspaces = vi.spyOn(workspacesApi, 'fetchWorkspaces').mockResolvedValue(registry)
  vi.spyOn(api, 'fetchAgents').mockResolvedValue(AGENTS)
  vi.spyOn(api, 'fetchCards').mockResolvedValue([])
  vi.spyOn(api, 'fetchBoardColumns').mockResolvedValue([])
  vi.spyOn(api, 'fetchActiveSessions').mockResolvedValue({})
  vi.spyOn(api, 'fetchPersistedSessions').mockResolvedValue(persisted)
  vi.spyOn(workspacesApi, 'discoverFolders').mockResolvedValue(DISCOVER)
  vi.spyOn(workspacesApi, 'inspectFolders').mockImplementation(async ({ paths }) => ({
    results: paths.map((path) => ({ input: path, path, ok: true, problems: [], used_by: [], in_this_project: false, nested_in: [], has_marker: false })),
  }))
  return { fetchWorkspaces }
}

async function renderManage(options = {}) {
  const spies = mockData(options)
  render(<ProjectsScreen />)
  await screen.findByRole('heading', { level: 1, name: 'Projetos e agentes' })
  await waitFor(() => expect(screen.queryByText('Carregando projetos…')).toBeNull())
  const trigger = screen.getByRole('button', { name: 'Gerenciar projetos' })
  trigger.focus()
  fireEvent.click(trigger)
  return { ...spies, trigger, manage: screen.getByRole('dialog', { name: 'Gerenciar projetos' }) }
}

const dialogs = () => [...document.querySelectorAll('dialog[open]')]
const topDialog = () => within(dialogs().at(-1))
const esc = () => fireEvent.keyDown(document.activeElement, { key: 'Escape' })

describe('Gerenciar projetos: the actions of the old Agentes tab (CA13, one test per action)', () => {
  it('edits a project: "Editar" opens the edit dialog and saving sends the new name', async () => {
    const { fetchWorkspaces } = await renderManage()
    const update = vi.spyOn(workspacesApi, 'updateProject').mockResolvedValue({ project: { id: 1 }, warnings: [] })
    const before = fetchWorkspaces.mock.calls.length
    fireEvent.click(within(screen.getByRole('region', { name: 'tn-sandbox' })).getByRole('button', { name: 'Editar' }))
    expect(screen.getByRole('heading', { name: 'Editar projeto', level: 2 })).toBeTruthy()
    fireEvent.change(screen.getByLabelText('Nome do projeto'), { target: { value: 'tn-sandbox-2' } })
    fireEvent.click(topDialog().getByRole('button', { name: 'Salvar alterações' }))
    await waitFor(() => expect(update).toHaveBeenCalledWith(1, { name: 'tn-sandbox-2' }))
    await waitFor(() => expect(dialogs()).toHaveLength(1))
    expect(fetchWorkspaces.mock.calls.length).toBeGreaterThan(before)
  })

  it('archives a project: "Arquivar" sends { archived: true } and refetches', async () => {
    const { fetchWorkspaces } = await renderManage()
    const update = vi.spyOn(workspacesApi, 'updateProject').mockResolvedValue({ project: { id: 1 }, warnings: [] })
    const before = fetchWorkspaces.mock.calls.length
    fireEvent.click(screen.getByRole('button', { name: 'Arquivar tn-sandbox' }))
    await waitFor(() => expect(update).toHaveBeenCalledWith(1, { archived: true }))
    await waitFor(() => expect(fetchWorkspaces.mock.calls.length).toBeGreaterThan(before))
  })

  it('unarchives a project: with "Mostrar arquivados", "Desarquivar" sends { archived: false }', async () => {
    mockData()
    render(<ProjectsScreen />)
    await screen.findByRole('heading', { level: 1, name: 'Projetos e agentes' })
    await waitFor(() => expect(screen.queryByText('Carregando projetos…')).toBeNull())
    fireEvent.click(screen.getByRole('checkbox', { name: 'Mostrar arquivados' }))
    fireEvent.click(screen.getByRole('button', { name: 'Gerenciar projetos' }))
    const update = vi.spyOn(workspacesApi, 'updateProject').mockResolvedValue({ project: { id: 4 }, warnings: [] })
    const manage = screen.getByRole('dialog', { name: 'Gerenciar projetos' })
    const silent = within(manage).getByText(/Sem sessões \(\d+\)/).closest('details')
    silent.open = true
    fireEvent.click(within(silent).getByRole('button', { name: 'Desarquivar projeto old' }))
    await waitFor(() => expect(update).toHaveBeenCalledWith(4, { archived: false }))
  })

  it('archives a workspace: asks inline, then sends { archived: true }', async () => {
    const { fetchWorkspaces } = await renderManage()
    const update = vi.spyOn(workspacesApi, 'updateWorkspace').mockResolvedValue({ workspace: { id: 3 } })
    const before = fetchWorkspaces.mock.calls.length
    fireEvent.click(screen.getByRole('button', { name: 'Arquivar workspace Estudos' }))
    expect(update).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Sim, arquivar' }))
    await waitFor(() => expect(update).toHaveBeenCalledWith(3, { archived: true }))
    await waitFor(() => expect(fetchWorkspaces.mock.calls.length).toBeGreaterThan(before))
  })

  it('unarchives a workspace: with "Mostrar arquivados", "Desarquivar" sends { archived: false }', async () => {
    const registry = { ...REGISTRY, workspaces: [REGISTRY.workspaces[0], workspace(3, '.w3', 'Estudos', [], { archived: true })] }
    mockData({ registry })
    render(<ProjectsScreen />)
    await screen.findByRole('heading', { level: 1, name: 'Projetos e agentes' })
    await waitFor(() => expect(screen.queryByText('Carregando projetos…')).toBeNull())
    fireEvent.click(screen.getByRole('checkbox', { name: 'Mostrar arquivados' }))
    fireEvent.click(screen.getByRole('button', { name: 'Gerenciar projetos' }))
    const update = vi.spyOn(workspacesApi, 'updateWorkspace').mockResolvedValue({ workspace: { id: 3 } })
    fireEvent.click(screen.getByRole('button', { name: 'Desarquivar workspace Estudos' }))
    await waitFor(() => expect(update).toHaveBeenCalledWith(3, { archived: false }))
  })

  it('registers an unregistered folder: "Cadastrar como projeto" opens the register dialog and creates the project', async () => {
    const { fetchWorkspaces } = await renderManage()
    const create = vi.spyOn(workspacesApi, 'createProject').mockResolvedValue({ project: { id: 50 }, warnings: [] })
    const before = fetchWorkspaces.mock.calls.length
    const group = screen.getByRole('group', { name: 'Pasta ainda não cadastrada: Pessoal/lab-voz' })
    fireEvent.click(within(group).getByRole('button', { name: 'Cadastrar como projeto' }))
    expect(screen.getByLabelText('Nome do projeto').value).toBe('lab-voz')
    await screen.findByText('D:\\projetos\\Pessoal\\lab-voz', { selector: '.v3-folder__path' })
    fireEvent.click(topDialog().getByRole('button', { name: 'Adicionar projeto' }))
    await waitFor(() => expect(create).toHaveBeenCalledWith(1, expect.objectContaining({ name: 'lab-voz' })))
    await waitFor(() => expect(fetchWorkspaces.mock.calls.length).toBeGreaterThan(before))
  })

  it('creates a workspace from a client without workspace: the key is adopted so the history stays', async () => {
    await renderManage()
    const create = vi.spyOn(workspacesApi, 'createWorkspace').mockResolvedValue({ workspace: { id: 8, key: 'NewCo', name: 'NewCo' } })
    const group = screen.getByRole('group', { name: 'NewCo sem workspace' })
    fireEvent.click(within(group).getByRole('button', { name: 'Criar workspace a partir de NewCo' }))
    expect(screen.getByLabelText('Nome do workspace').value).toBe('NewCo')
    fireEvent.click(screen.getByRole('button', { name: 'Criar workspace' }))
    await waitFor(() => expect(create).toHaveBeenCalledWith({ name: 'NewCo', adoptLegacyKey: 'NewCo' }))
  })

  it('adds a project to a workspace that has none: the CTA opens the dialog with that workspace preselected', async () => {
    await renderManage()
    const studies = screen.getByRole('region', { name: 'Workspace Estudos' })
    fireEvent.click(within(studies).getByRole('button', { name: 'Adicionar projeto' }))
    expect(within(dialogs().at(-1)).getByLabelText('Workspace').value).toBe('3')
    vi.spyOn(workspacesApi, 'createProject').mockResolvedValue({ project: { id: 60 }, warnings: [] })
    fireEvent.change(screen.getByLabelText('Nome do projeto'), { target: { value: 'novo' } })
    fireEvent.change(screen.getByLabelText('Adicionar pasta'), { target: { value: 'C:\\tmp\\novo' } })
    fireEvent.click(within(dialogs().at(-1)).getByRole('button', { name: 'Adicionar' }))
    await screen.findByText('C:\\tmp\\novo', { selector: '.v3-folder__path' })
    fireEvent.click(topDialog().getByRole('button', { name: 'Adicionar projeto' }))
    await waitFor(() => expect(workspacesApi.createProject).toHaveBeenCalledWith(3, {
      name: 'novo', folders: [{ path: 'C:\\tmp\\novo', isPrimary: true }],
    }))
  })

  it('creates a workspace from the empty state: "Novo workspace" when none is registered', async () => {
    await renderManage({ registry: { seeded: null, workspaces: [] }, persisted: {} })
    expect(screen.getByText('Nenhum workspace cadastrado')).toBeTruthy()
    const create = vi.spyOn(workspacesApi, 'createWorkspace').mockResolvedValue({ workspace: { id: 9, key: '.w9', name: 'Primeiro' } })
    const box = screen.getByText('Nenhum workspace cadastrado').closest('.v3-state-box')
    fireEvent.click(within(box).getByRole('button', { name: 'Novo workspace' }))
    fireEvent.change(screen.getByLabelText('Nome do workspace'), { target: { value: 'Primeiro' } })
    fireEvent.click(screen.getByRole('button', { name: 'Criar workspace' }))
    await waitFor(() => expect(create).toHaveBeenCalledWith({ name: 'Primeiro', adoptLegacyKey: null }))
  })
})

describe('Gerenciar projetos: what the dialog shows besides the actions', () => {
  it('shows the read-only "Projeto não encontrado" bucket, with no action button in it', async () => {
    await renderManage()
    const unknown = screen.getByRole('region', { name: 'Projeto não encontrado' })
    expect(within(unknown).getByRole('group', { name: '.w9/.p9' })).toBeTruthy()
    expect(within(unknown).queryByRole('button', { name: /Criar workspace|Cadastrar|Editar|Arquivar/ })).toBeNull()
  })

  it('shows the error of a failed archive inside the dialog, keeps the button and forgets it once closed', async () => {
    const { trigger } = await renderManage()
    vi.spyOn(workspacesApi, 'updateProject').mockRejectedValue(Object.assign(new Error('boom'), { status: 500 }))
    fireEvent.click(screen.getByRole('button', { name: 'Arquivar tn-sandbox' }))
    const alert = await screen.findByRole('alert')
    expect(dialogs()[0].contains(alert)).toBe(true)
    expect(alert.textContent).toContain('Não foi possível arquivar tn-sandbox.')
    expect(screen.getByRole('button', { name: 'Arquivar tn-sandbox' }).hasAttribute('aria-busy')).toBe(false)
    esc()
    await waitFor(() => expect(dialogs()).toHaveLength(0))
    fireEvent.click(trigger)
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it.each([
    ['unarchiving a project', 'updateProject', 'Desarquivar projeto old', 'Não foi possível desarquivar old.', 'project'],
    ['archiving a workspace', 'updateWorkspace', 'Sim, arquivar', 'Não foi possível arquivar Estudos.', 'archiveWorkspace'],
    ['unarchiving a workspace', 'updateWorkspace', 'Desarquivar workspace Estudos', 'Não foi possível desarquivar Estudos.', 'unarchiveWorkspace'],
  ])('shows the error of a failed action inside the dialog and keeps the focus in it: %s', async (_name, method, buttonName, message, scenario) => {
    const archivedWorkspace = scenario === 'unarchiveWorkspace'
    const registry = archivedWorkspace
      ? { ...REGISTRY, workspaces: [REGISTRY.workspaces[0], workspace(3, '.w3', 'Estudos', [], { archived: true })] }
      : REGISTRY
    mockData({ registry })
    render(<ProjectsScreen />)
    await screen.findByRole('heading', { level: 1, name: 'Projetos e agentes' })
    await waitFor(() => expect(screen.queryByText('Carregando projetos…')).toBeNull())
    if (archivedWorkspace || scenario === 'project') fireEvent.click(screen.getByRole('checkbox', { name: 'Mostrar arquivados' }))
    fireEvent.click(screen.getByRole('button', { name: 'Gerenciar projetos' }))
    const manage = screen.getByRole('dialog', { name: 'Gerenciar projetos' })
    vi.spyOn(workspacesApi, method).mockRejectedValue(Object.assign(new Error('boom'), { status: 500 }))
    if (scenario === 'project') {
      const silent = within(manage).getByText(/Sem sessões \(\d+\)/).closest('details')
      silent.open = true
    }
    if (scenario === 'archiveWorkspace') {
      fireEvent.click(within(manage).getByRole('button', { name: 'Arquivar workspace Estudos' }))
    }
    const button = within(manage).getByRole('button', { name: buttonName })
    button.focus()
    fireEvent.click(button)
    const alert = await within(manage).findByRole('alert')
    expect(alert.textContent).toContain(message)
    expect(dialogs()).toHaveLength(1)
    expect(manage.contains(document.activeElement)).toBe(true)
  })

  it('closes with Escape and gives the focus back to the "Gerenciar projetos" button', async () => {
    const { trigger } = await renderManage()
    expect(dialogs()).toHaveLength(1)
    esc()
    await waitFor(() => expect(dialogs()).toHaveLength(0))
    expect(document.activeElement).toBe(trigger)
  })

  it('closes with its own "Fechar" button too', async () => {
    const { manage, trigger } = await renderManage()
    fireEvent.click(within(manage).getByRole('button', { name: 'Fechar' }))
    await waitFor(() => expect(dialogs()).toHaveLength(0))
    expect(document.activeElement).toBe(trigger)
  })

  it('stacks the dialogs it opens on top of itself: Escape closes only the one on top', async () => {
    const { manage } = await renderManage()
    fireEvent.click(within(manage).getByRole('button', { name: 'Editar' }))
    expect(dialogs()).toHaveLength(2)
    esc()
    await waitFor(() => expect(dialogs()).toHaveLength(1))
    expect(dialogs()[0]).toBe(manage)
  })
})

describe('Gerenciar projetos: when every workspace is archived', () => {
  const ARCHIVED = {
    seeded: null,
    workspaces: [workspace(3, '.w3', 'Estudos', [], { archived: true })],
  }

  it('points to the "Mostrar arquivados" control inside the dialog, which shows the workspace and lets it be unarchived', async () => {
    const { manage } = await renderManage({ registry: ARCHIVED, persisted: {} })
    expect(within(manage).getByText('Todos os workspaces estão arquivados')).toBeTruthy()
    expect(within(manage).queryByRole('button', { name: 'Desarquivar workspace Estudos' })).toBeNull()
    const toggle = within(manage).getByRole('checkbox', { name: 'Mostrar arquivados' })
    expect(toggle.checked).toBe(false)
    fireEvent.click(toggle)
    // one single state: the checkbox of the page behind the dialog follows it
    expect(screen.getAllByRole('checkbox', { name: 'Mostrar arquivados' }).every((box) => box.checked)).toBe(true)
    const update = vi.spyOn(workspacesApi, 'updateWorkspace').mockResolvedValue({ workspace: { id: 3 } })
    fireEvent.click(within(manage).getByRole('button', { name: 'Desarquivar workspace Estudos' }))
    await waitFor(() => expect(update).toHaveBeenCalledWith(3, { archived: false }))
    expect(dialogs()).toHaveLength(1)
  })
})

describe('ManageProjectsDialog on its own', () => {
  const registry = buildRegistryIndex(REGISTRY)
  const nothing = { waiting: [], groups: [], unassigned: [], unknown: [], hasContent: false }

  it('says nothing is outside the workspaces in the "Sem workspace" scope when nothing is', () => {
    render(
      <ManageProjectsDialog
        filtered={nothing}
        registry={registry}
        actions={{}}
        nothingOutside
        onClose={() => {}}
      />,
    )
    expect(screen.getByText('Nada fora dos workspaces')).toBeTruthy()
    expect(screen.getByText('Nenhuma sessão ou cartão está fora de um workspace agora.')).toBeTruthy()
  })

  it('reports the "Mostrar arquivados" control it shows, bound to the value it was given', () => {
    const onShowArchivedChange = vi.fn()
    render(
      <ManageProjectsDialog
        filtered={nothing}
        registry={buildRegistryIndex({ seeded: null, workspaces: [workspace(3, '.w3', 'Estudos', [], { archived: true })] })}
        actions={{}}
        showArchived={false}
        onShowArchivedChange={onShowArchivedChange}
        onClose={() => {}}
      />,
    )
    fireEvent.click(screen.getByRole('checkbox', { name: 'Mostrar arquivados' }))
    expect(onShowArchivedChange).toHaveBeenCalledWith(true)
    expect(screen.getByText(/Marque "Mostrar arquivados" aqui no diálogo/)).toBeTruthy()
  })
})
