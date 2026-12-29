// "Novo chat" from level 2 of Projetos: the header button, the "+" of a project group, the buttons of "Projetos
// sem chat" and the empty state. The dialog is the real one (modules/chat/NewChatDialog.jsx) over a mocked
// chatApi; the sessions provider is a spy so that what happens after the answer can be told.
import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, screen, fireEvent, waitFor, within, cleanup, act } from '@testing-library/react'
import { api } from '../../../../services/api.js'
import { chatApi } from '../../../../services/chatApi.js'
import { workspacesApi } from '../../../../services/workspacesApi.js'
import { installDialogElementStub } from '../../../../test/dialogElementStub.js'
import { IslandProvider } from '../../IslandContext.jsx'
import { ProjectsViewProvider } from '../../ProjectsViewContext.jsx'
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
      // the workspace's own folder, registered as a project of the same key: it is the root, never an option
      project(1, 'Pessoal', 'Pessoal'),
      project(2, 'Pessoal/tn-sandbox', 'tn-sandbox'),
      project(3, 'Pessoal/dotfiles', 'dotfiles'),
      project(4, 'Pessoal/silent', 'silent'),
      project(5, 'Pessoal/old', 'old', { archived: true }),
    ]),
    // only the root: there is no project to start a chat in
    workspace(2, 'Solo', 'Solo', [project(6, 'Solo', 'Solo')]),
    workspace(3, 'Vazio', 'Vazio', []),
    workspace(4, 'Antigo', 'Antigo', [project(7, 'Antigo/a', 'a')], { archived: true }),
  ],
}
const AGENTS = [{ id: 'claude', nome: 'Claude', ia: 'claude' }]
const PERSISTED = {
  'Pessoal/tn-sandbox::claude': { display_name: 'Aprovar migração', needs_attention: true },
  'Pessoal/dotfiles::claude': { display_name: 'Ajustar zsh', needs_attention: false },
  'Pessoal::claude': { display_name: 'Conversa na raiz', needs_attention: false },
  'Solo::claude': { display_name: 'Conversa do Solo', needs_attention: false },
}

function mockData({ persisted = PERSISTED } = {}) {
  vi.spyOn(workspacesApi, 'fetchWorkspaces').mockResolvedValue(REGISTRY)
  vi.spyOn(api, 'fetchAgents').mockResolvedValue(AGENTS)
  vi.spyOn(api, 'fetchCards').mockResolvedValue([])
  vi.spyOn(api, 'fetchBoardColumns').mockResolvedValue([])
  vi.spyOn(api, 'fetchActiveSessions').mockResolvedValue({})
  vi.spyOn(api, 'fetchPersistedSessions').mockResolvedValue(persisted)
  vi.spyOn(chatApi, 'createSession').mockResolvedValue({ session_key: 'Pessoal/dotfiles::claude::new001', status: 'new' })
  vi.spyOn(chatApi, 'renameSession').mockResolvedValue({})
  vi.spyOn(chatApi, 'fetchModels').mockResolvedValue([])
}

const screenTree = (sessions, workspaceKey) => (
  <IslandProvider value={() => {}}>
    <ProjectsSessionsContext.Provider value={sessions}>
      <ProjectsViewProvider>
        <ProjectsScreen key={workspaceKey} workspaceKey={workspaceKey} />
      </ProjectsViewProvider>
    </ProjectsSessionsContext.Provider>
  </IslandProvider>
)

async function renderWorkspace(workspaceKey, { data } = {}) {
  mockData(data)
  const spies = { openChat: vi.fn(), registerCreated: vi.fn(), refresh: vi.fn(), goTo: vi.fn() }
  const sessions = { ...INERT_SESSIONS, ...spies }
  const utils = render(screenTree(sessions, workspaceKey))
  utils.sessions = sessions
  await waitFor(() => expect(screen.queryByText('Carregando projetos…')).toBeNull())
  return { ...utils, ...spies }
}

const dialog = () => screen.getByRole('dialog', { name: 'Novo chat' })
const projectSelect = () => within(dialog()).getByLabelText('Pasta')
const readyDialog = () => waitFor(() => expect(within(dialog()).getByLabelText('Agente').getAttribute('aria-busy')).toBeNull())
const optionNames = () => within(projectSelect()).getAllByRole('option').map((option) => option.textContent)
const start = () => within(dialog()).getByRole('button', { name: 'Iniciar chat' })
const esc = () => fireEvent.keyDown(document.activeElement, { key: 'Escape' })

describe('Novo chat on a workspace', () => {
  it('"+" of a project group opens the dialog with that project selected', async () => {
    await renderWorkspace('Pessoal')
    fireEvent.click(screen.getByRole('button', { name: 'Novo chat em dotfiles' }))
    await readyDialog()
    expect(projectSelect().value).toBe('Pessoal/dotfiles')
    expect(within(dialog()).getByText('Projeto')).toBeTruthy()
  })

  it('the header button opens on the most active project: the first group of the Chats tab', async () => {
    await renderWorkspace('Pessoal')
    fireEvent.click(screen.getByRole('button', { name: 'Novo chat' }))
    await readyDialog()
    expect(projectSelect().value).toBe('Pessoal/tn-sandbox')
    // the projects with a chat first (by activity), then the others by name
    expect(optionNames()).toEqual(['tn-sandbox', 'dotfiles', 'silent'])
  })

  it('a project without a chat is a button that opens the dialog with it selected', async () => {
    await renderWorkspace('Pessoal')
    const line = screen.getByText(/Pastas sem chat:/).closest('p')
    fireEvent.click(within(line).getByRole('button', { name: 'Novo chat em silent' }))
    await readyDialog()
    expect(projectSelect().value).toBe('Pessoal/silent')
  })

  it('never offers the root of the workspace (the project of the same key) nor an archived project', async () => {
    await renderWorkspace('Pessoal')
    const line = screen.getByText(/Pastas sem chat:/).closest('p')
    expect(within(line).queryByRole('button', { name: 'Novo chat em Pessoal' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Novo chat em Pessoal' })).toBeNull()
    expect(line.textContent).not.toContain('old')
    fireEvent.click(screen.getByRole('button', { name: 'Novo chat' }))
    await readyDialog()
    expect(optionNames()).not.toContain('Pessoal')
    expect(optionNames()).not.toContain('old')
  })

  it('puts the chats of the root in "Sem projeto", with no "+" on that group', async () => {
    await renderWorkspace('Pessoal')
    const group = screen.getByRole('region', { name: (accessible) => accessible.startsWith('Sem pasta') })
    expect(within(group).getByText('Conversa na raiz')).toBeTruthy()
    // its header is the fold button; there is no "Novo chat em ..." beside it
    expect(within(group).queryByRole('button', { name: /^Novo chat/ })).toBeNull()
    expect(screen.queryByRole('region', { name: 'Pessoal' })).toBeNull()
  })

  it('creating a chat registers it and opens the conversation', async () => {
    const { registerCreated, openChat } = await renderWorkspace('Pessoal')
    fireEvent.click(screen.getByRole('button', { name: 'Novo chat em dotfiles' }))
    await readyDialog()
    fireEvent.click(start())
    await waitFor(() => expect(openChat).toHaveBeenCalledWith('Pessoal/dotfiles::claude::new001'))
    expect(registerCreated).toHaveBeenCalledWith('Pessoal/dotfiles::claude::new001')
    expect(chatApi.createSession).toHaveBeenCalledWith({ projectRef: 'Pessoal/dotfiles', agentId: 'claude' })
    expect(screen.queryByRole('dialog', { name: 'Novo chat' })).toBeNull()
  })

  it('a creation answered after "Cancelar" registers the chat but neither navigates nor closes a newer dialog', async () => {
    const { registerCreated, openChat, refresh } = await renderWorkspace('Pessoal')
    let answer
    chatApi.createSession.mockImplementationOnce(() => new Promise((resolve) => { answer = resolve }))
    fireEvent.click(screen.getByRole('button', { name: 'Novo chat em dotfiles' }))
    await readyDialog()
    fireEvent.click(start())
    await waitFor(() => expect(chatApi.createSession).toHaveBeenCalledTimes(1))
    fireEvent.click(within(dialog()).getByRole('button', { name: 'Cancelar' }))
    expect(screen.queryByRole('dialog', { name: 'Novo chat' })).toBeNull()

    // a second opening, still open when the first one answers
    fireEvent.click(screen.getByRole('button', { name: 'Novo chat em tn-sandbox' }))
    await readyDialog()
    await act(async () => { answer({ session_key: 'Pessoal/dotfiles::claude::late01', status: 'new' }) })

    expect(registerCreated).toHaveBeenCalledWith('Pessoal/dotfiles::claude::late01')
    expect(refresh).toHaveBeenCalled()
    expect(openChat).not.toHaveBeenCalled()
    expect(screen.getByRole('dialog', { name: 'Novo chat' })).toBeTruthy()
    expect(projectSelect().value).toBe('Pessoal/tn-sandbox')
  })

  it('a creation answered after the screen unmounted registers and refreshes but does not navigate', async () => {
    const { registerCreated, openChat, refresh, rerender, sessions } = await renderWorkspace('Pessoal')
    let answer
    chatApi.createSession.mockImplementationOnce(() => new Promise((resolve) => { answer = resolve }))
    fireEvent.click(screen.getByRole('button', { name: 'Novo chat em dotfiles' }))
    await readyDialog()
    fireEvent.click(start())
    await waitFor(() => expect(chatApi.createSession).toHaveBeenCalledTimes(1))

    // the route moves to another workspace: the keyed screen is unmounted with the creation still in flight
    rerender(screenTree(sessions, 'Solo'))
    await act(async () => { answer({ session_key: 'Pessoal/dotfiles::claude::gone01', status: 'new' }) })

    expect(openChat).not.toHaveBeenCalled()
    expect(registerCreated).toHaveBeenCalledWith('Pessoal/dotfiles::claude::gone01')
    expect(refresh).toHaveBeenCalledTimes(1)
  })

  it('Escape gives the focus back to the "+" that opened it', async () => {
    await renderWorkspace('Pessoal')
    const plus = screen.getByRole('button', { name: 'Novo chat em dotfiles' })
    plus.focus()
    fireEvent.click(plus)
    await readyDialog()
    esc()
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Novo chat' })).toBeNull())
    expect(document.activeElement).toBe(plus)
  })

  it('writes nothing and reads nothing from the chat API until a dialog is submitted', async () => {
    await renderWorkspace('Pessoal')
    fireEvent.click(screen.getByRole('button', { name: 'Novo chat' }))
    await readyDialog()
    esc()
    expect(chatApi.createSession).not.toHaveBeenCalled()
    expect(chatApi.renameSession).not.toHaveBeenCalled()
  })

  it('keeps the way to start a chat while "Só quem espera você" hides the idle projects', async () => {
    await renderWorkspace('Pessoal')
    fireEvent.click(screen.getByRole('checkbox', { name: /Só quem espera você/ }))
    expect(screen.queryByText(/Pastas sem chat/)).toBeNull()
    // the project that waits keeps its "+", and the header button still lists every project
    expect(screen.getByRole('button', { name: 'Novo chat em tn-sandbox' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Novo chat' }))
    await readyDialog()
    expect(optionNames()).toEqual(['tn-sandbox', 'dotfiles', 'silent'])
  })
})

describe('Novo chat where there is no project to use', () => {
  it('a workspace with only its root has no "Novo chat", and its empty state asks for a project', async () => {
    await renderWorkspace('Solo', { data: { persisted: {} } })
    expect(screen.queryByRole('button', { name: /Novo chat/ })).toBeNull()
    expect(screen.getByText('Adicione uma pasta para começar ou veja os chats de todos os projetos.')).toBeTruthy()
    const add = screen.getAllByRole('button', { name: 'Adicionar pasta' })
    expect(add.length).toBe(2)
    fireEvent.click(add[1])
    await waitFor(() => expect(screen.getByRole('dialog')).toBeTruthy())
    expect(screen.queryByRole('dialog', { name: 'Novo chat' })).toBeNull()
  })

  it('the root with a chat still gives no "Novo chat" (that chat is under "Sem projeto")', async () => {
    await renderWorkspace('Solo')
    expect(screen.queryByRole('button', { name: /Novo chat/ })).toBeNull()
    expect(within(screen.getByRole('region', { name: (accessible) => accessible.startsWith('Sem pasta') })).getByText('Conversa do Solo')).toBeTruthy()
  })

  it('a workspace without any project asks for one', async () => {
    await renderWorkspace('Vazio', { data: { persisted: {} } })
    expect(screen.queryByRole('button', { name: /Novo chat/ })).toBeNull()
    expect(screen.getByText('Adicione uma pasta para começar ou veja os chats de todos os projetos.')).toBeTruthy()
  })

  it('an archived workspace offers no new chat at all', async () => {
    await renderWorkspace('Antigo', { data: { persisted: {} } })
    expect(screen.queryByRole('button', { name: /Novo chat/ })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Adicionar pasta' })).toBeNull()
  })

  it('an empty workspace with a project has "Novo chat" in its empty state too', async () => {
    await renderWorkspace('Pessoal', { data: { persisted: {} } })
    expect(screen.getByRole('heading', { level: 2, name: 'Este projeto ainda não tem chats' })).toBeTruthy()
    const buttons = screen.getAllByRole('button', { name: 'Novo chat' })
    expect(buttons.length).toBe(2)
    fireEvent.click(buttons[1])
    await readyDialog()
    expect(optionNames()).toEqual(['dotfiles', 'silent', 'tn-sandbox'])
  })
})
