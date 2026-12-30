// "Novo chat" in its third mode: the person picks the Projeto (a combobox) and then the Pasta (Projetos, where more
// than one project may start a chat). Changing the project reloads the folders and clears the folder choice.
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

// The registry index the host holds: every project the combobox may offer (Vazio has no usable folder).
const entry = (key, name, archived = false) => ({ key, name, archived })
const indexOf = (workspaces) => ({ workspaces, workspaceByKey: new Map(workspaces.map((workspace) => [workspace.key, workspace])) })
const INDEX_WORKSPACES = [entry('Pessoal', 'Pessoal'), entry('Estudos', 'Estudos'), entry('Vazio', 'Vazio'), entry('Velho', 'Velho', true)]
const INDEX = indexOf(INDEX_WORKSPACES)
// The registry after "Estudos" was archived while the dialog was open.
const INDEX_WITHOUT_ESTUDOS = indexOf(INDEX_WORKSPACES.map((workspace) => (workspace.key === 'Estudos' ? { ...workspace, archived: true } : workspace)))

beforeEach(() => {
  vi.spyOn(api, 'fetchAgents').mockResolvedValue(AGENTS)
  vi.spyOn(chatApi, 'fetchModels').mockResolvedValue([])
  vi.spyOn(chatApi, 'createSession').mockResolvedValue({ session_key: 'Estudos/xis::claude::new001', status: 'new' })
  vi.spyOn(chatApi, 'renameSession').mockResolvedValue({})
})

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

function setup(props = {}) {
  const handlers = { onClose: vi.fn(), onCreated: vi.fn() }
  const view = render(<NewChatDialog workspaces={WORKSPACES} registryIndex={INDEX} refetchRegistry={vi.fn().mockResolvedValue(undefined)} {...handlers} {...props} />)
  return { ...handlers, ...view }
}

const workspaceSelect = () => screen.getByRole('combobox', { name: /^Projeto/ })
const workspaceValue = () => workspaceSelect().querySelector('.v3-scope-combobox__value').textContent
const pickWorkspace = (name) => {
  fireEvent.click(workspaceSelect())
  fireEvent.click(screen.getByRole('option', { name }))
}
const choiceNames = () => screen.getAllByRole('option').filter((option) => option.hasAttribute('aria-selected'))
  .map((option) => option.querySelector('.v3-scope-combobox__text').textContent)
const projectSelect = () => screen.getByLabelText('Pasta')
const agentSelect = () => screen.getByLabelText('Agente')
const startButton = () => screen.getByRole('button', { name: /Iniciar chat|Iniciando|Abrir terminal/ })
const ready = () => waitFor(() => expect(agentSelect().getAttribute('aria-busy')).toBeNull())
const optionTexts = (select) => within(select).getAllByRole('option').map((option) => option.textContent)

describe('NewChatDialog with a workspace to pick', () => {
  it('shows a select of workspaces and a select of the projects of the chosen one', async () => {
    setup()
    await ready()
    expect(workspaceSelect().getAttribute('role')).toBe('combobox')
    fireEvent.click(workspaceSelect())
    // No "Todos" (a chat is born in ONE project), the active projects, "Sem projeto" always; the archived one is out.
    expect(choiceNames()).toEqual(['Pessoal', 'Estudos', 'Vazio', 'Sem projeto'])
    expect(screen.getByRole('option', { name: 'Novo projeto, abre uma janela' })).toBeTruthy()
    fireEvent.keyDown(workspaceSelect(), { key: 'Escape' })
    expect(workspaceValue()).toBe('Pessoal')
    expect(optionTexts(projectSelect())).toEqual(['alpha', 'beta'])
    expect(projectSelect().value).toBe('Pessoal/alpha')
  })

  it('opens pre-selected on the workspace and the project given, and focuses the agent field', async () => {
    setup({ initialWorkspaceKey: 'Estudos', initialProjectRef: 'Estudos/xis' })
    await ready()
    expect(workspaceValue()).toBe('Estudos')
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
    expect(workspaceValue()).toBe('Pessoal')
    expect(projectSelect().value).toBe('Pessoal/alpha')
  })

  it('changing the workspace swaps the projects and clears the choice, blocking the start (CA09)', async () => {
    const { onCreated } = setup({ initialWorkspaceKey: 'Pessoal', initialProjectRef: 'Pessoal/beta' })
    await ready()
    pickWorkspace('Estudos')
    expect(optionTexts(projectSelect())).toEqual(['Escolha uma pasta', 'xis'])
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
    pickWorkspace('Estudos')
    fireEvent.change(projectSelect(), { target: { value: 'Estudos/xis' } })
    expect(startButton().getAttribute('aria-disabled')).toBeNull()
    fireEvent.click(startButton())
    await waitFor(() => expect(onCreated).toHaveBeenCalledWith('Estudos/xis::claude::new001'))
    expect(chatApi.createSession).toHaveBeenCalledWith({ projectRef: 'Estudos/xis', agentId: 'claude' })
  })

  it('a terminal agent gets the PTY key of the project that was chosen (CA10)', async () => {
    const { onCreated } = setup({ initialWorkspaceKey: 'Pessoal', initialProjectRef: 'Pessoal/alpha' })
    await ready()
    pickWorkspace('Estudos')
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
    expect(screen.getByText('Nenhuma pasta neste projeto.')).toBeTruthy()
    expect(screen.queryByLabelText('Pasta')).toBeNull()
    const start = startButton()
    expect(start.getAttribute('aria-disabled')).toBe('true')
    expect(start.getAttribute('aria-describedby')).toBe('new-chat-no-projects')
    fireEvent.click(start)
    expect(onCreated).not.toHaveBeenCalled()
  })

  it('opens on the workspace given without a project ref, on its first project, focusing the workspace field', async () => {
    setup({ initialWorkspaceKey: 'Estudos' })
    await ready()
    expect(workspaceValue()).toBe('Estudos')
    expect(projectSelect().value).toBe('Estudos/xis')
    await waitFor(() => expect(document.activeElement).toBe(workspaceSelect()))
  })

  it('blocks the start when the chosen project leaves the list while the dialog is open', async () => {
    const { onCreated, rerender, onClose } = setup({ initialWorkspaceKey: 'Pessoal', initialProjectRef: 'Pessoal/beta' })
    await ready()
    const shrunk = [{ ...WORKSPACES[0], projects: [WORKSPACES[0].projects[0]] }, WORKSPACES[1]]
    rerender(<NewChatDialog workspaces={shrunk} registryIndex={INDEX} onClose={onClose} onCreated={onCreated} />)
    expect(projectSelect().value).toBe('')
    expect(optionTexts(projectSelect())).toEqual(['Escolha uma pasta', 'alpha'])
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
    rerender(<NewChatDialog workspaces={shrunk} registryIndex={INDEX} onClose={onClose} onCreated={onCreated} />)
    fireEvent.click(screen.getByRole('button', { name: 'Abrir terminal' }))
    expect(onCreated).not.toHaveBeenCalled()
  })

  it('falls back to the first workspace with no project chosen when the chosen workspace leaves the list', async () => {
    const { onCreated, rerender, onClose } = setup({ initialWorkspaceKey: 'Estudos', initialProjectRef: 'Estudos/xis' })
    await ready()
    rerender(<NewChatDialog workspaces={[WORKSPACES[0]]} registryIndex={INDEX_WITHOUT_ESTUDOS} onClose={onClose} onCreated={onCreated} />)
    expect(workspaceValue()).toBe('Pessoal')
    expect(projectSelect().value).toBe('')
    expect(startButton().getAttribute('aria-disabled')).toBe('true')
    fireEvent.click(startButton())
    expect(chatApi.createSession).not.toHaveBeenCalled()
    expect(onCreated).not.toHaveBeenCalled()
  })

  it('lets the person pick a project in the fallback workspace after the chosen one left the list', async () => {
    const { onCreated, rerender, onClose } = setup({ initialWorkspaceKey: 'Estudos', initialProjectRef: 'Estudos/xis' })
    await ready()
    rerender(<NewChatDialog workspaces={[WORKSPACES[0]]} registryIndex={INDEX_WITHOUT_ESTUDOS} onClose={onClose} onCreated={onCreated} />)
    fireEvent.change(projectSelect(), { target: { value: 'Pessoal/beta' } })
    fireEvent.click(startButton())
    await waitFor(() => expect(chatApi.createSession).toHaveBeenCalledWith({ projectRef: 'Pessoal/beta', agentId: 'claude' }))
  })

  it('keeps a still-valid choice when the list is replaced by a fresh one', async () => {
    const { onCreated, rerender, onClose } = setup({ initialWorkspaceKey: 'Pessoal', initialProjectRef: 'Pessoal/beta' })
    await ready()
    rerender(<NewChatDialog workspaces={WORKSPACES.map((workspace) => ({ ...workspace }))} registryIndex={INDEX} onClose={onClose} onCreated={onCreated} />)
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
