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
const PROJECTS = [
  { ref: 'Pessoal/alpha', name: 'alpha' },
  { ref: 'Pessoal/beta', name: 'beta' },
  { ref: 'Pessoal/gamma', name: 'gamma' },
]

beforeEach(() => {
  vi.spyOn(api, 'fetchAgents').mockResolvedValue(AGENTS)
  vi.spyOn(chatApi, 'fetchModels').mockResolvedValue([])
  vi.spyOn(chatApi, 'createSession').mockResolvedValue({ session_key: 'Pessoal/beta::claude::new001', status: 'new' })
  vi.spyOn(chatApi, 'renameSession').mockResolvedValue({})
})

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

function setup(props = {}) {
  const handlers = { onClose: vi.fn(), onCreated: vi.fn() }
  const view = render(<NewChatDialog workspaceName="Pessoal" projects={PROJECTS} {...handlers} {...props} />)
  return { ...handlers, ...view }
}

const projectSelect = () => screen.getByLabelText('Pasta')
const agentSelect = () => screen.getByLabelText('Agente')
const startButton = () => screen.getByRole('button', { name: /Iniciar chat|Iniciando|Abrir terminal/ })
const ready = () => waitFor(() => expect(agentSelect().getAttribute('aria-busy')).toBeNull())

describe('NewChatDialog with a project to pick', () => {
  it('shows the workspace as a fixed field and a select of the projects, in the order given', async () => {
    setup()
    await ready()
    expect(screen.getByText('Projeto')).toBeTruthy()
    expect(screen.getByText('Pessoal')).toBeTruthy()
    expect(projectSelect().tagName).toBe('SELECT')
    expect(within(projectSelect()).getAllByRole('option').map((option) => option.textContent)).toEqual(['alpha', 'beta', 'gamma'])
  })

  it('starts on the first project and focuses the project field when nothing is pre-selected', async () => {
    setup()
    await ready()
    expect(projectSelect().value).toBe('Pessoal/alpha')
    await waitFor(() => expect(document.activeElement).toBe(projectSelect()))
  })

  it('starts on the pre-selected project and focuses the agent field', async () => {
    setup({ initialProjectRef: 'Pessoal/gamma' })
    await ready()
    expect(projectSelect().value).toBe('Pessoal/gamma')
    await waitFor(() => expect(document.activeElement).toBe(agentSelect()))
  })

  it('blocks the start when the chosen project leaves the list while the dialog is open', async () => {
    const { onCreated, onClose, rerender } = setup({ initialProjectRef: 'Pessoal/beta' })
    await ready()
    rerender(<NewChatDialog workspaceName="Pessoal" projects={[PROJECTS[0], PROJECTS[2]]} onClose={onClose} onCreated={onCreated} />)
    expect(projectSelect().value).toBe('')
    expect(startButton().getAttribute('aria-disabled')).toBe('true')
    fireEvent.click(startButton())
    fireEvent.change(agentSelect(), { target: { value: 'codex' } })
    fireEvent.click(screen.getByRole('button', { name: 'Abrir terminal' }))
    expect(chatApi.createSession).not.toHaveBeenCalled()
    expect(onCreated).not.toHaveBeenCalled()
  })

  it('keeps the chosen project when the list is replaced and it is still there', async () => {
    const { onCreated, onClose, rerender } = setup({ initialProjectRef: 'Pessoal/beta' })
    await ready()
    rerender(<NewChatDialog workspaceName="Pessoal" projects={PROJECTS.map((project) => ({ ...project }))} onClose={onClose} onCreated={onCreated} />)
    expect(projectSelect().value).toBe('Pessoal/beta')
    fireEvent.click(startButton())
    await waitFor(() => expect(chatApi.createSession).toHaveBeenCalledWith({ projectRef: 'Pessoal/beta', agentId: 'claude' }))
  })

  it('falls back to the first project when the pre-selected one is not in the list (archived meanwhile)', async () => {
    setup({ initialProjectRef: 'Pessoal/gone' })
    await ready()
    expect(projectSelect().value).toBe('Pessoal/alpha')
    await waitFor(() => expect(document.activeElement).toBe(projectSelect()))
  })

  it('creates the chat in the project that is chosen at the end, not the one it opened on', async () => {
    const { onCreated } = setup({ initialProjectRef: 'Pessoal/alpha' })
    await ready()
    fireEvent.change(projectSelect(), { target: { value: 'Pessoal/beta' } })
    fireEvent.click(startButton())
    await waitFor(() => expect(onCreated).toHaveBeenCalledWith('Pessoal/beta::claude::new001'))
    expect(chatApi.createSession).toHaveBeenCalledWith({ projectRef: 'Pessoal/beta', agentId: 'claude' })
  })

  it('opens a terminal session in the chosen project for an agent that is not Claude', async () => {
    const { onCreated } = setup({ initialProjectRef: 'Pessoal/alpha' })
    await ready()
    fireEvent.change(projectSelect(), { target: { value: 'Pessoal/gamma' } })
    fireEvent.change(agentSelect(), { target: { value: 'codex' } })
    fireEvent.click(screen.getByRole('button', { name: 'Abrir terminal' }))
    expect(onCreated).toHaveBeenCalledTimes(1)
    expect(onCreated.mock.calls[0][0]).toMatch(/^Pessoal\/gamma::codex::[a-z0-9]{6}$/)
    expect(chatApi.createSession).not.toHaveBeenCalled()
  })

  it('sends the optional title to renameSession as the fixed-project dialog does', async () => {
    setup()
    await ready()
    fireEvent.change(screen.getByLabelText('Título (opcional)'), { target: { value: '  Revisar o deploy  ' } })
    fireEvent.click(startButton())
    await waitFor(() => expect(chatApi.renameSession).toHaveBeenCalledWith('Pessoal/beta::claude::new001', 'Revisar o deploy'))
  })

  it('with no project says so, offers no select and does not create anything', async () => {
    const { onCreated } = setup({ projects: [] })
    await ready()
    expect(screen.getByText('Nenhuma pasta neste projeto.')).toBeTruthy()
    expect(screen.queryByLabelText('Pasta')).toBeNull()
    const start = startButton()
    expect(start.getAttribute('aria-disabled')).toBe('true')
    expect(start.getAttribute('aria-describedby')).toBe('new-chat-no-projects')
    fireEvent.click(start)
    expect(chatApi.createSession).not.toHaveBeenCalled()
    expect(onCreated).not.toHaveBeenCalled()
  })
})

describe('NewChatDialog with a fixed project (unchanged)', () => {
  it('keeps the plain project field: no select, no workspace field, the project given by the caller', async () => {
    setup({ projects: undefined, projectRef: 'Pessoal/tn', projectName: 'tn' })
    await ready()
    expect(screen.queryByLabelText('Pasta')).toBeNull()
    expect(screen.queryByText('Projeto')).toBeNull()
    expect(screen.getByText('Pasta').tagName).toBe('SPAN')
    expect(screen.getByText('tn').tagName).toBe('P')
    await waitFor(() => expect(document.activeElement).toBe(agentSelect()))
    fireEvent.click(startButton())
    await waitFor(() => expect(chatApi.createSession).toHaveBeenCalledWith({ projectRef: 'Pessoal/tn', agentId: 'claude' }))
  })
})
