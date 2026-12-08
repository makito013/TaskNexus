// QA edge cases for "Todos os chats" new chat: archived rows, filters, focus return, terminal agents, poll while open.
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { installDialogElementStub } from '../../../../test/dialogElementStub.js'
import { api } from '../../../../services/api.js'
import { chatApi } from '../../../../services/chatApi.js'
import { workspacesApi } from '../../../../services/workspacesApi.js'
import { useRoute } from '../../../../hooks/useRoute.js'
import { IslandProvider } from '../../IslandContext.jsx'
import { ProjectsViewProvider, useProjectsView } from '../../ProjectsViewContext.jsx'
import { INERT_SESSIONS, ProjectsSessionsContext } from '../../sessions/useProjectsSessions.js'
import AllChatsScreen from './AllChatsScreen.jsx'
import { chooseScope, scopeValue } from '../../../../test/scopeCombobox.js'

installDialogElementStub()

const folder = [{ id: 1, path: 'D:\\x', is_primary: true, position: 0, exists: true }]
const project = (id, key, name, archived = false) => ({ id, key, name, origin: 'seed', archived, primary_locked: false, folders: folder })
const REGISTRY = {
  seeded: null,
  workspaces: [
    { id: 1, key: 'Pessoal', name: 'Pessoal', origin: 'seed', archived: false, projects: [project(1, 'Pessoal/a', 'alfa'), project(9, 'Pessoal/old', 'velho', true)] },
    { id: 2, key: 'Estudos', name: 'Estudos', origin: 'user', archived: false, projects: [project(3, 'Estudos/x', 'xis')] },
    { id: 3, key: 'Antigo', name: 'Antigo', origin: 'user', archived: true, projects: [project(5, 'Antigo/z', 'zeta')] },
  ],
}
const AGENTS = [
  { id: 'claude', nome: 'Claude', ia: 'claude' },
  { id: 'codex', nome: 'Codex', ia: 'codex' },
]
const PERSISTED = {
  'Pessoal/a::claude': { display_name: 'Pix pago', needs_attention: true },
  'Pessoal/old::claude': { display_name: 'Velho chat', needs_attention: false },
  'Antigo/z::claude': { display_name: 'Zeta chat', needs_attention: false },
  'Estudos/x::claude': { display_name: 'Estudo', needs_attention: false },
}

function mockData(registry = REGISTRY) {
  vi.spyOn(workspacesApi, 'fetchWorkspaces').mockResolvedValue(registry)
  vi.spyOn(api, 'fetchAgents').mockResolvedValue(AGENTS)
  vi.spyOn(api, 'fetchCards').mockResolvedValue([])
  vi.spyOn(api, 'fetchBoardColumns').mockResolvedValue([])
  vi.spyOn(api, 'fetchActiveSessions').mockResolvedValue({})
  vi.spyOn(api, 'fetchPersistedSessions').mockResolvedValue(PERSISTED)
  vi.spyOn(chatApi, 'createSession').mockResolvedValue({ session_key: 'Estudos/x::claude::new9', status: 'new' })
}

function ShowArchived() {
  const { setShowArchived } = useProjectsView()
  return <button type="button" onClick={() => setShowArchived(true)}>qa-show-archived</button>
}
function Harness() {
  const [, navigate, replace, search] = useRoute()
  return <AllChatsScreen search={search} navigate={navigate} replace={replace} />
}

async function renderScreen() {
  window.history.replaceState({}, '', '/projects/chats')
  mockData()
  const registerCreated = vi.fn()
  const openChat = vi.fn()
  render(
    <IslandProvider value={() => {}}>
      <ProjectsSessionsContext.Provider value={{ ...INERT_SESSIONS, registerCreated, openChat, refresh: vi.fn() }}>
        <ProjectsViewProvider>
          <ShowArchived />
          <Harness />
        </ProjectsViewProvider>
      </ProjectsSessionsContext.Provider>
    </IslandProvider>,
  )
  await waitFor(() => expect(screen.queryByText('Carregando projetos…')).toBeNull())
  return { registerCreated, openChat }
}

const dialog = () => screen.getByRole('dialog', { name: 'Novo chat' })
// The Projeto field of the dialog is a combobox: its trigger and the choices it offers.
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

describe('AllChatsScreen new chat (QA edge cases)', () => {
  it('"Mostrar arquivados" never offers an archived project or workspace in the dialog and adds no "+" to them', async () => {
    await renderScreen()
    fireEvent.click(screen.getByText('qa-show-archived'))
    await waitFor(() => expect(screen.getByRole('heading', { level: 3, name: /velho/ })).toBeTruthy())
    const plusNames = screen.getAllByRole('button', { name: /^Novo chat em / }).map((button) => button.getAttribute('aria-label'))
    expect(plusNames).toEqual(['Novo chat em alfa', 'Novo chat em xis'])
    fireEvent.click(screen.getByRole('button', { name: '+ Novo chat' }))
    await waitForAgents()
    expect(projectChoices()).toEqual(['Pessoal', 'Estudos', 'Sem projeto'])
    expect(optionTexts(within(dialog()).getByLabelText('Pasta'))).toEqual(['alfa'])
  })

  it('an active search or chip filter does not change the dialog choices', async () => {
    await renderScreen()
    fireEvent.change(screen.getByLabelText('Buscar chat'), { target: { value: 'estudo' } })
    fireEvent.click(screen.getByRole('button', { name: '+ Novo chat' }))
    await waitForAgents()
    expect(projectChoices()).toEqual(['Pessoal', 'Estudos', 'Sem projeto'])
  })

  it('a search with no result still allows starting a new chat', async () => {
    await renderScreen()
    fireEvent.change(screen.getByLabelText('Buscar chat'), { target: { value: 'zzzzzz-nada' } })
    expect(screen.getByRole('button', { name: '+ Novo chat' })).toBeTruthy()
  })

  it('Esc closes the dialog without creating and returns focus to the button that opened it', async () => {
    await renderScreen()
    const trigger = screen.getByRole('button', { name: 'Novo chat em xis' })
    trigger.focus()
    fireEvent.click(trigger)
    await waitForAgents()
    fireEvent(dialog(), new Event('cancel', { cancelable: true }))
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Novo chat' })).toBeNull())
    expect(chatApi.createSession).not.toHaveBeenCalled()
    await waitFor(() => expect(document.activeElement).toBe(trigger))
  })

  it('opened from a "+" the project select is pre-selected and a Claude chat is created for that project', async () => {
    const { openChat } = await renderScreen()
    fireEvent.click(screen.getByRole('button', { name: 'Novo chat em xis' }))
    await waitForAgents()
    fireEvent.click(within(dialog()).getByRole('button', { name: 'Iniciar chat' }))
    await waitFor(() => expect(openChat).toHaveBeenCalledWith('Estudos/x::claude::new9'))
    expect(chatApi.createSession).toHaveBeenCalledWith({ projectRef: 'Estudos/x', agentId: 'claude' })
  })

  it('a terminal agent opens a terminal chat key for the chosen project without calling createSession', async () => {
    const { openChat, registerCreated } = await renderScreen()
    fireEvent.click(screen.getByRole('button', { name: 'Novo chat em xis' }))
    await waitForAgents()
    fireEvent.change(within(dialog()).getByLabelText('Agente'), { target: { value: 'codex' } })
    fireEvent.click(within(dialog()).getByRole('button', { name: 'Abrir terminal' }))
    await waitFor(() => expect(openChat).toHaveBeenCalled())
    expect(chatApi.createSession).not.toHaveBeenCalled()
    expect(openChat.mock.calls[0][0]).toContain('Estudos/x')
    expect(registerCreated).toHaveBeenCalled()
  })

  it('submission stays blocked after switching workspace until a project is picked', async () => {
    await renderScreen()
    fireEvent.click(screen.getByRole('button', { name: '+ Novo chat' }))
    await waitForAgents()
    chooseScope('Estudos', projectField())
    expect(within(dialog()).getByLabelText('Pasta').value).toBe('')
    fireEvent.click(within(dialog()).getByRole('button', { name: 'Iniciar chat' }))
    expect(chatApi.createSession).not.toHaveBeenCalled()
    fireEvent.change(within(dialog()).getByLabelText('Pasta'), { target: { value: 'Estudos/x' } })
    fireEvent.click(within(dialog()).getByRole('button', { name: 'Iniciar chat' }))
    await waitFor(() => expect(chatApi.createSession).toHaveBeenCalledWith({ projectRef: 'Estudos/x', agentId: 'claude' }))
  })

  it('a poll tick while the dialog is open keeps the chosen workspace and project', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
    const { POLL_INTERVAL_MS } = await import('./useProjectsOverview.js')
    await renderScreen()
    fireEvent.click(screen.getByRole('button', { name: '+ Novo chat' }))
    await waitFor(() => expect(within(dialog()).getByLabelText('Agente').getAttribute('aria-busy')).toBeNull())
    chooseScope('Estudos', projectField())
    fireEvent.change(within(dialog()).getByLabelText('Pasta'), { target: { value: 'Estudos/x' } })
    api.fetchPersistedSessions.mockResolvedValue({
      ...PERSISTED,
      'Estudos/x::claude::fresh1': { display_name: 'Chat novo do poll', needs_attention: false },
    })
    const callsBefore = api.fetchPersistedSessions.mock.calls.length
    for (let tick = 0; tick < 2; tick += 1) {
      await act(async () => { await vi.advanceTimersByTimeAsync(POLL_INTERVAL_MS) })
    }
    expect(api.fetchPersistedSessions.mock.calls.length).toBeGreaterThanOrEqual(callsBefore + 2)
    expect(await screen.findByRole('link', { name: /Chat novo do poll/ })).toBeTruthy()
    expect(scopeValue(projectField())).toBe('Estudos')
    expect(within(dialog()).getByLabelText('Pasta').value).toBe('Estudos/x')
  })
})
