// "Todos os chats": starting a chat in any workspace. "+ Novo chat" at the top and the "+" of a project group open
// the dialog in its workspace-picker mode; creating registers the chat, opens it and the list shows it in its group.
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { installDialogElementStub } from '../../../../test/dialogElementStub.js'
import { api } from '../../../../services/api.js'
import { chatApi } from '../../../../services/chatApi.js'
import { workspacesApi } from '../../../../services/workspacesApi.js'
import { useRoute } from '../../../../hooks/useRoute.js'
import { IslandProvider } from '../../IslandContext.jsx'
import { ProjectsViewProvider } from '../../ProjectsViewContext.jsx'
import { INERT_SESSIONS, ProjectsSessionsContext } from '../../sessions/useProjectsSessions.js'
import AllChatsScreen from './AllChatsScreen.jsx'
import { chooseScope, scopeValue } from '../../../../test/scopeCombobox.js'

installDialogElementStub()

const folder = [{ id: 1, path: 'D:\\x', is_primary: true, position: 0, exists: true }]
const project = (id, key, name, archived = false) => ({ id, key, name, origin: 'seed', archived, primary_locked: false, folders: folder })
const REGISTRY = {
  seeded: null,
  workspaces: [
    { id: 1, key: 'Pessoal', name: 'Pessoal', origin: 'seed', archived: false, projects: [project(1, 'Pessoal/a', 'alfa'), project(2, 'Pessoal/b', 'beta'), project(9, 'Pessoal/old', 'velho', true)] },
    { id: 2, key: 'Estudos', name: 'Estudos', origin: 'user', archived: false, projects: [project(3, 'Estudos/x', 'xis'), project(4, 'Estudos/y', 'ípsilon')] },
    { id: 3, key: 'Antigo', name: 'Antigo', origin: 'user', archived: true, projects: [project(5, 'Antigo/z', 'zeta')] },
  ],
}
const AGENTS = [
  { id: 'claude', nome: 'Claude', ia: 'claude' },
  { id: 'codex', nome: 'Codex', ia: 'codex' },
]
const PERSISTED = {
  'Pessoal/a::claude': { display_name: 'Pix pago', needs_attention: true },
  Pessoal: { display_name: 'Raiz', needs_attention: false },
  'Estudos/x::claude': { display_name: 'Estudo', needs_attention: false },
  'NewCo/y::claude': { display_name: 'Fora', needs_attention: false },
}

function mockData(persisted = PERSISTED) {
  vi.spyOn(workspacesApi, 'fetchWorkspaces').mockResolvedValue(REGISTRY)
  vi.spyOn(api, 'fetchAgents').mockResolvedValue(AGENTS)
  vi.spyOn(api, 'fetchCards').mockResolvedValue([])
  vi.spyOn(api, 'fetchBoardColumns').mockResolvedValue([])
  vi.spyOn(api, 'fetchActiveSessions').mockResolvedValue({})
  vi.spyOn(api, 'fetchPersistedSessions').mockResolvedValue(persisted)
  vi.spyOn(chatApi, 'createSession').mockResolvedValue({ session_key: 'Estudos/y::claude::new001', status: 'new' })
  vi.spyOn(chatApi, 'renameSession').mockResolvedValue({})
}

function Harness() {
  const [, navigate, replace, search] = useRoute()
  return <AllChatsScreen search={search} navigate={navigate} replace={replace} />
}

async function renderScreen({ sessions = {}, persisted } = {}) {
  window.history.replaceState({}, '', '/projects/chats')
  mockData(persisted)
  const registerCreated = vi.fn()
  const openChat = vi.fn()
  const refresh = vi.fn()
  const utils = render(
    <IslandProvider value={() => {}}>
      <ProjectsSessionsContext.Provider value={{ ...INERT_SESSIONS, registerCreated, openChat, refresh, ...sessions }}>
        <ProjectsViewProvider>
          <Harness />
        </ProjectsViewProvider>
      </ProjectsSessionsContext.Provider>
    </IslandProvider>,
  )
  await waitFor(() => expect(screen.queryByText('Carregando projetos…')).toBeNull())
  return { ...utils, registerCreated, openChat, refresh }
}

const dialog = () => screen.getByRole('dialog', { name: 'Novo chat' })
// The Projeto field of the dialog is a combobox: its trigger, the text it shows and the choices it offers.
const projectField = () => within(dialog()).getByRole('combobox', { name: /^Projeto/ })
const projectChoices = () => {
  const trigger = projectField()
  fireEvent.click(trigger)
  const names = screen.getAllByRole('option').filter((option) => option.hasAttribute('aria-selected'))
    .map((option) => option.querySelector('.v3-scope-combobox__text').textContent)
  fireEvent.click(trigger)
  return names
}
const optionTexts = (select) => within(select).getAllByRole('option').map((option) => option.textContent)
const waitForAgents = () => waitFor(() => expect(within(dialog()).getByLabelText('Agente').getAttribute('aria-busy')).toBeNull())

afterEach(() => {
  vi.useRealTimers()
  cleanup()
  vi.restoreAllMocks()
  window.history.replaceState({}, '', '/')
})

describe('AllChatsScreen: new chat', () => {
  it('"+ Novo chat" opens the dialog with every usable workspace, the most active first, none archived (CA11)', async () => {
    await renderScreen()
    fireEvent.click(screen.getByRole('button', { name: '+ Novo chat' }))
    await waitForAgents()
    // no "Todos" (a chat is born in one project), the archived project is out, "Sem projeto" is always there
    expect(projectChoices()).toEqual(['Pessoal', 'Estudos', 'Sem projeto'])
    expect(scopeValue(projectField())).toBe('Pessoal')
    expect(optionTexts(within(dialog()).getByLabelText('Pasta'))).toEqual(['alfa', 'beta'])
  })

  it('creating in a project of ANOTHER workspace registers the chat and opens it (CA08)', async () => {
    const { registerCreated, openChat } = await renderScreen()
    fireEvent.click(screen.getByRole('button', { name: '+ Novo chat' }))
    await waitForAgents()
    chooseScope('Estudos', projectField())
    fireEvent.change(within(dialog()).getByLabelText('Pasta'), { target: { value: 'Estudos/y' } })
    fireEvent.click(within(dialog()).getByRole('button', { name: 'Iniciar chat' }))
    await waitFor(() => expect(openChat).toHaveBeenCalledWith('Estudos/y::claude::new001'))
    expect(chatApi.createSession).toHaveBeenCalledWith({ projectRef: 'Estudos/y', agentId: 'claude' })
    expect(registerCreated).toHaveBeenCalledWith('Estudos/y::claude::new001')
  })

  it('the new chat shows in the right group after the next poll (CA08)', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
    const { POLL_INTERVAL_MS } = await import('./useProjectsOverview.js')
    await renderScreen()
    expect(screen.queryByRole('link', { name: /Nova conversa/ })).toBeNull()
    api.fetchPersistedSessions.mockResolvedValue({
      ...PERSISTED,
      'Estudos/y::claude::new001': { display_name: 'Nova conversa', needs_attention: false },
    })
    await act(async () => { await vi.advanceTimersByTimeAsync(POLL_INTERVAL_MS) })
    const group = screen.getByRole('heading', { level: 3, name: /ípsilon/ }).closest('section')
    expect(within(group).getByRole('link', { name: /Nova conversa/ })).toBeTruthy()
  })

  it('the "+" of a project group opens the dialog on that workspace and project, focusing the agent', async () => {
    await renderScreen()
    fireEvent.click(screen.getByRole('button', { name: 'Novo chat em xis' }))
    await waitForAgents()
    expect(scopeValue(projectField())).toBe('Estudos')
    expect(within(dialog()).getByLabelText('Pasta').value).toBe('Estudos/x')
    await waitFor(() => expect(document.activeElement).toBe(within(dialog()).getByLabelText('Agente')))
  })

  it('"Sem projeto", the unregistered folder and "Sem workspace" have no "+" (CA11)', async () => {
    await renderScreen()
    const plusNames = screen.getAllByRole('button', { name: /^Novo chat em / }).map((button) => button.getAttribute('aria-label'))
    expect(plusNames).toEqual(['Novo chat em alfa', 'Novo chat em xis'])
    const root = screen.getByRole('heading', { level: 3, name: /Sem pasta/ }).closest('section')
    expect(within(root).queryByRole('button', { name: /Novo chat/ })).toBeNull()
  })

  it('without any usable project there is no "+ Novo chat" button', async () => {
    window.history.replaceState({}, '', '/projects/chats')
    mockData()
    vi.spyOn(workspacesApi, 'fetchWorkspaces').mockResolvedValue({ seeded: null, workspaces: [] })
    render(
      <IslandProvider value={() => {}}>
        <ProjectsSessionsContext.Provider value={INERT_SESSIONS}>
          <ProjectsViewProvider><Harness /></ProjectsViewProvider>
        </ProjectsSessionsContext.Provider>
      </IslandProvider>,
    )
    await waitFor(() => expect(screen.queryByText('Carregando projetos…')).toBeNull())
    expect(screen.queryByRole('button', { name: '+ Novo chat' })).toBeNull()
  })

  it('Cancelar closes the dialog without creating anything', async () => {
    const { openChat } = await renderScreen()
    fireEvent.click(screen.getByRole('button', { name: '+ Novo chat' }))
    await waitForAgents()
    fireEvent.click(within(dialog()).getByRole('button', { name: 'Cancelar' }))
    expect(screen.queryByRole('dialog', { name: 'Novo chat' })).toBeNull()
    expect(chatApi.createSession).not.toHaveBeenCalled()
    expect(openChat).not.toHaveBeenCalled()
  })
})
