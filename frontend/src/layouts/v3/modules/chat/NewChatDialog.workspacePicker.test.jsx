// "Novo chat" in its third mode: the person picks the Workspace and then the Projeto (the "Todos os chats" screen,
// where no workspace is open). Changing the workspace reloads the projects and clears the project choice.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, fireEvent, cleanup, waitFor, within } from '@testing-library/react'
import { installDialogElementStub } from '../../../../test/dialogElementStub.js'
import { api } from '../../../../services/api.js'
import { chatApi } from '../../../../services/chatApi.js'
import NewChatDialog from './NewChatDialog.jsx'

installDialogElementStub()

const AGENTS = [
  { id: 'claude', nome: 'Claude', ia: 'claude' },
  { id: 'codex', nome: 'Codex', ia: 'codex' },
]
const WORKSPACES = [
  { key: 'Pessoal', name: 'Pessoal', projects: [{ ref: 'Pessoal/alpha', name: 'alpha' }, { ref: 'Pessoal/beta', name: 'beta' }] },
  { key: 'Estudos', name: 'Estudos', projects: [{ ref: 'Estudos/xis', name: 'xis' }] },
]

beforeEach(() => {
  vi.spyOn(api, 'fetchAgents').mockResolvedValue(AGENTS)
  vi.spyOn(chatApi, 'createSession').mockResolvedValue({ session_key: 'Estudos/xis::claude::new001', status: 'new' })
  vi.spyOn(chatApi, 'renameSession').mockResolvedValue({})
})

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

function setup(props = {}) {
  const handlers = { onClose: vi.fn(), onCreated: vi.fn() }
  const view = render(<NewChatDialog workspaces={WORKSPACES} {...handlers} {...props} />)
  return { ...handlers, ...view }
}

const workspaceSelect = () => screen.getByLabelText('Workspace')
const projectSelect = () => screen.getByLabelText('Projeto')
const agentSelect = () => screen.getByLabelText('Agente')
const startButton = () => screen.getByRole('button', { name: /Iniciar chat|Iniciando|Abrir terminal/ })
const ready = () => waitFor(() => expect(agentSelect().getAttribute('aria-busy')).toBeNull())
const optionTexts = (select) => within(select).getAllByRole('option').map((option) => option.textContent)

describe('NewChatDialog with a workspace to pick', () => {
  it('shows a select of workspaces and a select of the projects of the chosen one', async () => {
    setup()
    await ready()
    expect(workspaceSelect().tagName).toBe('SELECT')
    expect(optionTexts(workspaceSelect())).toEqual(['Pessoal', 'Estudos'])
    expect(workspaceSelect().value).toBe('Pessoal')
    expect(optionTexts(projectSelect())).toEqual(['alpha', 'beta'])
    expect(projectSelect().value).toBe('Pessoal/alpha')
  })

  it('opens pre-selected on the workspace and the project given, and focuses the agent field', async () => {
    setup({ initialWorkspaceKey: 'Estudos', initialProjectRef: 'Estudos/xis' })
    await ready()
    expect(workspaceSelect().value).toBe('Estudos')
    expect(projectSelect().value).toBe('Estudos/xis')
    await waitFor(() => expect(document.activeElement).toBe(agentSelect()))
  })

  it('focuses the workspace field when nothing is pre-selected', async () => {
    setup()
    await ready()
    await waitFor(() => expect(document.activeElement).toBe(workspaceSelect()))
  })

  it('falls back to the first workspace when the key given is not in the list', async () => {
    setup({ initialWorkspaceKey: 'Gone', initialProjectRef: 'Gone/p' })
    await ready()
    expect(workspaceSelect().value).toBe('Pessoal')
    expect(projectSelect().value).toBe('Pessoal/alpha')
  })

  it('changing the workspace swaps the projects and clears the choice, blocking the start (CA09)', async () => {
    const { onCreated } = setup({ initialWorkspaceKey: 'Pessoal', initialProjectRef: 'Pessoal/beta' })
    await ready()
    fireEvent.change(workspaceSelect(), { target: { value: 'Estudos' } })
    expect(optionTexts(projectSelect())).toEqual(['Escolha um projeto', 'xis'])
    expect(projectSelect().value).toBe('')
    const start = startButton()
    expect(start.getAttribute('aria-disabled')).toBe('true')
    fireEvent.click(start)
    expect(chatApi.createSession).not.toHaveBeenCalled()
    expect(onCreated).not.toHaveBeenCalled()
  })

  it('creates the chat in the project of the workspace that was switched to (CA08)', async () => {
    const { onCreated } = setup({ initialWorkspaceKey: 'Pessoal', initialProjectRef: 'Pessoal/beta' })
    await ready()
    fireEvent.change(workspaceSelect(), { target: { value: 'Estudos' } })
    fireEvent.change(projectSelect(), { target: { value: 'Estudos/xis' } })
    expect(startButton().getAttribute('aria-disabled')).toBeNull()
    fireEvent.click(startButton())
    await waitFor(() => expect(onCreated).toHaveBeenCalledWith('Estudos/xis::claude::new001'))
    expect(chatApi.createSession).toHaveBeenCalledWith({ projectRef: 'Estudos/xis', agentId: 'claude' })
  })

  it('a terminal agent gets the PTY key of the project that was chosen (CA10)', async () => {
    const { onCreated } = setup({ initialWorkspaceKey: 'Pessoal', initialProjectRef: 'Pessoal/alpha' })
    await ready()
    fireEvent.change(workspaceSelect(), { target: { value: 'Estudos' } })
    fireEvent.change(projectSelect(), { target: { value: 'Estudos/xis' } })
    fireEvent.change(agentSelect(), { target: { value: 'codex' } })
    fireEvent.click(screen.getByRole('button', { name: 'Abrir terminal' }))
    expect(onCreated).toHaveBeenCalledTimes(1)
    expect(onCreated.mock.calls[0][0]).toMatch(/^Estudos\/xis::codex::[a-z0-9]{6}$/)
    expect(chatApi.createSession).not.toHaveBeenCalled()
  })

  it('a workspace without projects says so and blocks the start', async () => {
    const { onCreated } = setup({ workspaces: [{ key: 'Vazio', name: 'Vazio', projects: [] }] })
    await ready()
    expect(screen.getByText('Nenhum projeto neste workspace.')).toBeTruthy()
    expect(screen.queryByLabelText('Projeto')).toBeNull()
    const start = startButton()
    expect(start.getAttribute('aria-disabled')).toBe('true')
    expect(start.getAttribute('aria-describedby')).toBe('new-chat-no-projects')
    fireEvent.click(start)
    expect(onCreated).not.toHaveBeenCalled()
  })

  it('opens on the workspace given without a project ref, on its first project, focusing the workspace field', async () => {
    setup({ initialWorkspaceKey: 'Estudos' })
    await ready()
    expect(workspaceSelect().value).toBe('Estudos')
    expect(projectSelect().value).toBe('Estudos/xis')
    await waitFor(() => expect(document.activeElement).toBe(workspaceSelect()))
  })

  it('blocks the start when the chosen project leaves the list while the dialog is open', async () => {
    const { onCreated, rerender, onClose } = setup({ initialWorkspaceKey: 'Pessoal', initialProjectRef: 'Pessoal/beta' })
    await ready()
    const shrunk = [{ ...WORKSPACES[0], projects: [WORKSPACES[0].projects[0]] }, WORKSPACES[1]]
    rerender(<NewChatDialog workspaces={shrunk} onClose={onClose} onCreated={onCreated} />)
    expect(projectSelect().value).toBe('')
    expect(optionTexts(projectSelect())).toEqual(['Escolha um projeto', 'alpha'])
    fireEvent.click(startButton())
    expect(startButton().getAttribute('aria-disabled')).toBe('true')
    expect(chatApi.createSession).not.toHaveBeenCalled()
    expect(onCreated).not.toHaveBeenCalled()
  })

  it('a terminal agent is not started with a project that left the list', async () => {
    const { onCreated, rerender, onClose } = setup({ initialWorkspaceKey: 'Pessoal', initialProjectRef: 'Pessoal/beta' })
    await ready()
    fireEvent.change(agentSelect(), { target: { value: 'codex' } })
    const shrunk = [{ ...WORKSPACES[0], projects: [WORKSPACES[0].projects[0]] }, WORKSPACES[1]]
    rerender(<NewChatDialog workspaces={shrunk} onClose={onClose} onCreated={onCreated} />)
    fireEvent.click(screen.getByRole('button', { name: 'Abrir terminal' }))
    expect(onCreated).not.toHaveBeenCalled()
  })

  it('falls back to the first workspace with no project chosen when the chosen workspace leaves the list', async () => {
    const { onCreated, rerender, onClose } = setup({ initialWorkspaceKey: 'Estudos', initialProjectRef: 'Estudos/xis' })
    await ready()
    rerender(<NewChatDialog workspaces={[WORKSPACES[0]]} onClose={onClose} onCreated={onCreated} />)
    expect(workspaceSelect().value).toBe('Pessoal')
    expect(projectSelect().value).toBe('')
    expect(startButton().getAttribute('aria-disabled')).toBe('true')
    fireEvent.click(startButton())
    expect(chatApi.createSession).not.toHaveBeenCalled()
    expect(onCreated).not.toHaveBeenCalled()
  })

  it('lets the person pick a project in the fallback workspace after the chosen one left the list', async () => {
    const { onCreated, rerender, onClose } = setup({ initialWorkspaceKey: 'Estudos', initialProjectRef: 'Estudos/xis' })
    await ready()
    rerender(<NewChatDialog workspaces={[WORKSPACES[0]]} onClose={onClose} onCreated={onCreated} />)
    fireEvent.change(projectSelect(), { target: { value: 'Pessoal/beta' } })
    fireEvent.click(startButton())
    await waitFor(() => expect(chatApi.createSession).toHaveBeenCalledWith({ projectRef: 'Pessoal/beta', agentId: 'claude' }))
  })

  it('keeps a still-valid choice when the list is replaced by a fresh one', async () => {
    const { onCreated, rerender, onClose } = setup({ initialWorkspaceKey: 'Pessoal', initialProjectRef: 'Pessoal/beta' })
    await ready()
    rerender(<NewChatDialog workspaces={WORKSPACES.map((workspace) => ({ ...workspace }))} onClose={onClose} onCreated={onCreated} />)
    expect(projectSelect().value).toBe('Pessoal/beta')
    fireEvent.click(startButton())
    await waitFor(() => expect(chatApi.createSession).toHaveBeenCalledWith({ projectRef: 'Pessoal/beta', agentId: 'claude' }))
  })

  it('ignores `projects` and `workspaceName` when `workspaces` is given', async () => {
    setup({ projects: [{ ref: 'Other/p', name: 'other' }], workspaceName: 'Other' })
    await ready()
    expect(optionTexts(projectSelect())).toEqual(['alpha', 'beta'])
    expect(screen.queryByText('Other')).toBeNull()
  })
})
