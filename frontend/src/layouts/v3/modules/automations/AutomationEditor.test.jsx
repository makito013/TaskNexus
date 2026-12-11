import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, fireEvent, cleanup, waitFor, within } from '@testing-library/react'
import { installDialogElementStub } from '../../../../test/dialogElementStub.js'

vi.mock('../../../../services/automationsApi.js', () => ({
  automationsApi: {
    fetchCapabilities: vi.fn(), fetchAutomations: vi.fn(), fetchRuns: vi.fn(), createAutomation: vi.fn(), updateAutomation: vi.fn(),
    previewCommand: vi.fn(), fetchCommands: vi.fn(),
  },
}))
vi.mock('../projects/useWorkspaceRegistry.js', () => ({
  useWorkspaceRegistry: () => ({
    status: 'ready',
    refetch: vi.fn(),
    index: { projects: [{ key: 'tasknexus', name: 'tasknexus', workspaceName: 'Pessoal', archived: false }] },
  }),
}))
vi.mock('../../../../services/api.js', () => ({ api: { fetchBoardColumns: vi.fn().mockResolvedValue([]) } }))
const { automationsApi } = await import('../../../../services/automationsApi.js')
const { default: AutomationsScreen } = await import('./AutomationsScreen.jsx')
const { CAPABILITIES, automation } = await import('./automationsFixtures.js')

installDialogElementStub()

// codex and the terminal are available here, to prove the editor filters by capability (the real answer says they are not yet).
const OPEN_CAPABILITIES = { ...CAPABILITIES, agents: CAPABILITIES.agents.map((agent) => ({ ...agent, available: true })) }

beforeEach(() => {
  window.localStorage.clear()
  for (const fn of Object.values(automationsApi)) fn.mockReset()
  automationsApi.fetchCapabilities.mockResolvedValue(OPEN_CAPABILITIES)
  automationsApi.fetchAutomations.mockResolvedValue([automation()])
  automationsApi.fetchRuns.mockResolvedValue({ runs: [], next_before: null })
  automationsApi.fetchCommands.mockResolvedValue([{ name: 'review', description: 'Reviews' }])
  automationsApi.previewCommand.mockResolvedValue({ mode: 'inline_data', text: 'rendered', env: null, problems: [] })
})
afterEach(() => cleanup())

function renderEditor(automationId = null) {
  const navigate = vi.fn()
  render(<AutomationsScreen route={{ tab: 'editor', automationId }} navigate={navigate} search="" />)
  return { navigate }
}

const gap = (name) => screen.getByRole('button', { name: new RegExp(`^${name}:`) })

describe('AutomationEditor', () => {
  it('opens a new automation with the Claude permissions and the ready commands', async () => {
    renderEditor()
    await screen.findByRole('heading', { level: 1, name: 'Nova automação' })
    expect(screen.getByRole('radio', { name: /Lista de ferramentas/ })).toBeTruthy()
    expect(screen.getByRole('group', { name: 'Permissões do agente' })).toBeTruthy()
  })

  it('opens an existing automation filled in', async () => {
    renderEditor(7)
    await screen.findByRole('heading', { level: 1, name: 'Revisar card' })
    expect(screen.getByLabelText('Nome da automação').value).toBe('Revisar card')
    expect(screen.getByLabelText(/O que o agente executa/).value).toBe('/review {{card.id}}')
  })

  it('says an automation that does not exist any more is gone', async () => {
    renderEditor(99)
    await screen.findByText('Esta automação não existe mais.')
  })

  it('shows the problems and writes nothing when the form is incomplete', async () => {
    renderEditor()
    await screen.findByRole('heading', { level: 1, name: 'Nova automação' })
    fireEvent.click(screen.getByRole('button', { name: 'Salvar' }))
    const list = await screen.findByRole('status', { name: 'Problemas' })
    expect(list.textContent).toMatch(/Dê um nome/)
    expect(list.textContent).toMatch(/Escolha o projeto/)
    expect(automationsApi.createAutomation).not.toHaveBeenCalled()
  })

  it('saves a complete Claude automation with the shape the server expects', async () => {
    automationsApi.createAutomation.mockResolvedValue(automation({ id: 8, name: 'Nova' }))
    const { navigate } = renderEditor()
    await screen.findByRole('heading', { level: 1, name: 'Nova automação' })
    fireEvent.change(screen.getByLabelText('Nome da automação'), { target: { value: 'Nova' } })
    fireEvent.change(screen.getByLabelText(/O que o agente executa/), { target: { value: 'do it' } })
    fireEvent.click(gap('Projeto'))
    fireEvent.change(screen.getByLabelText('Projeto base'), { target: { value: 'tasknexus' } })
    fireEvent.click(gap('Permissões'))
    fireEvent.click(screen.getByRole('checkbox', { name: /Read/ }))
    fireEvent.click(screen.getByRole('button', { name: 'Salvar' }))
    await waitFor(() => expect(automationsApi.createAutomation).toHaveBeenCalledTimes(1))
    expect(automationsApi.createAutomation.mock.calls[0][0]).toMatchObject({
      name: 'Nova', command: 'do it', agent_id: 'claude-main', folder_ref: 'tasknexus', permission_mode: 'tool_list',
      allowed_tools: ['Read'], max_duration_seconds: null, trigger_type: 'manual', product: 'board',
    })
    await waitFor(() => expect(navigate).toHaveBeenCalledWith('/automations/8'))
  })

  it('puts the error of the server on the field it names', async () => {
    const refusal = Object.assign(new Error('bad'), { code: 'validation_error', field: 'name', detail: 'bad' })
    automationsApi.updateAutomation.mockRejectedValue(refusal)
    renderEditor(7)
    await screen.findByRole('heading', { level: 1, name: 'Revisar card' })
    fireEvent.change(screen.getByLabelText('Nome da automação'), { target: { value: 'Other' } })
    fireEvent.click(screen.getByRole('button', { name: 'Salvar' }))
    await waitFor(() => expect(screen.getByLabelText('Nome da automação').getAttribute('aria-invalid')).toBe('true'))
  })

  it('has no tool list and no ready commands for the terminal and codex, and asks to confirm the change', async () => {
    renderEditor(7)
    await screen.findByRole('heading', { level: 1, name: 'Revisar card' })
    fireEvent.click(gap('Agente'))
    fireEvent.click(screen.getByRole('radio', { name: /^Terminal/i }))
    expect(screen.getByRole('alert').textContent).toMatch(/Trocar para .* remove: a lista de 1 ferramenta, o comando pronto \/review/)
    expect(screen.queryByRole('radio', { name: /Lista de ferramentas/ })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Trocar mesmo assim' }))
    expect(screen.queryByRole('radio', { name: /Lista de ferramentas/ })).toBeNull()
    expect(screen.getByText(/Comandos prontos só valem para o Claude/)).toBeTruthy()
    expect(screen.getByLabelText('Tempo máximo (minutos)').value).toBe('120')
  })

  it('flags {{ in a terminal command as a problem', async () => {
    renderEditor(7)
    await screen.findByRole('heading', { level: 1, name: 'Revisar card' })
    fireEvent.click(gap('Agente'))
    fireEvent.click(screen.getByRole('radio', { name: /^Terminal/i }))
    fireEvent.click(screen.getByRole('button', { name: 'Trocar mesmo assim' }))
    fireEvent.change(screen.getByLabelText(/O que o agente executa/), { target: { value: 'echo {{card.id}}' } })
    fireEvent.click(screen.getByRole('button', { name: 'Salvar' }))
    expect((await screen.findByRole('status', { name: 'Problemas' })).textContent).toMatch(/não valem no terminal/)
  })

  it('requires the time for an agent that needs it', async () => {
    renderEditor(7)
    await screen.findByRole('heading', { level: 1, name: 'Revisar card' })
    fireEvent.click(gap('Agente'))
    fireEvent.click(screen.getByRole('radio', { name: /^codex/i }))
    fireEvent.click(screen.getByRole('button', { name: 'Trocar mesmo assim' }))
    fireEvent.change(screen.getByLabelText('Tempo máximo (minutos)'), { target: { value: '' } })
    fireEvent.click(screen.getByRole('button', { name: 'Salvar' }))
    expect((await screen.findByRole('status', { name: 'Problemas' })).textContent).toMatch(/tempo máximo é obrigatório/)
  })

  it('asks for the confirmation of Aprovar tudo and only then sends it confirmed', async () => {
    automationsApi.updateAutomation.mockResolvedValue(automation({ permission_mode: 'approve_all', approve_all_confirmed: true }))
    renderEditor(7)
    await screen.findByRole('heading', { level: 1, name: 'Revisar card' })
    fireEvent.click(screen.getByRole('radio', { name: /Aprovar tudo/ }))
    const dialog = document.querySelector('dialog')
    expect(dialog.getAttribute('role')).toBe('alertdialog')
    fireEvent.click(within(dialog).getByRole('checkbox'))
    fireEvent.click(within(dialog).getByRole('button', { name: 'Ligar Aprovar tudo' }))
    fireEvent.click(screen.getByRole('button', { name: 'Salvar' }))
    await waitFor(() => expect(automationsApi.updateAutomation).toHaveBeenCalled())
    expect(automationsApi.updateAutomation.mock.calls[0][1]).toMatchObject({ permission_mode: 'approve_all', allowed_tools: [], approve_all_confirmed: true })
  })

  it('asks the shell confirmation when a tool list with a shell is saved, and sends nothing on Cancelar', async () => {
    automationsApi.updateAutomation.mockResolvedValue(automation({ allowed_tools: ['Read', 'Bash'] }))
    renderEditor(7)
    await screen.findByRole('heading', { level: 1, name: 'Revisar card' })
    fireEvent.click(screen.getByRole('checkbox', { name: /Bash/ }))
    fireEvent.click(screen.getByRole('button', { name: 'Salvar' }))

    const dialog = document.querySelector('dialog')
    expect(dialog.getAttribute('role')).toBe('alertdialog')
    expect(dialog.textContent).toMatch(/O shell não fica preso à pasta do projeto/)
    expect(document.activeElement).toBe(within(dialog).getByRole('button', { name: 'Cancelar' }))
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancelar' }))
    expect(document.querySelector('dialog')).toBeNull()
    expect(automationsApi.updateAutomation).not.toHaveBeenCalled()

    fireEvent.click(screen.getByRole('button', { name: 'Salvar' }))
    const again = document.querySelector('dialog')
    fireEvent.click(within(again).getByRole('checkbox'))
    fireEvent.click(within(again).getByRole('button', { name: 'Liberar o shell e salvar' }))
    await waitFor(() => expect(automationsApi.updateAutomation).toHaveBeenCalledTimes(1))
    expect(automationsApi.updateAutomation.mock.calls[0][1]).toMatchObject({
      permission_mode: 'tool_list', allowed_tools: ['Read', 'Bash'], shell_confirmed: true, approve_all_confirmed: false,
    })
  })

  it('does not ask again for a saved list that already has the shell, nor for TaskStop alone', async () => {
    automationsApi.fetchAutomations.mockResolvedValue([automation({ allowed_tools: ['Read', 'Bash'] })])
    automationsApi.updateAutomation.mockResolvedValue(automation({ allowed_tools: ['Read', 'Bash'] }))
    renderEditor(7)
    await screen.findByRole('heading', { level: 1, name: 'Revisar card' })
    fireEvent.change(screen.getByLabelText('Nome da automação'), { target: { value: 'Renamed' } })
    fireEvent.click(screen.getByRole('button', { name: 'Salvar' }))
    await waitFor(() => expect(automationsApi.updateAutomation).toHaveBeenCalledTimes(1))
    expect(document.querySelector('dialog')).toBeNull()
    expect(automationsApi.updateAutomation.mock.calls[0][1]).toMatchObject({ allowed_tools: ['Read', 'Bash'], shell_confirmed: true })

    fireEvent.click(screen.getByRole('checkbox', { name: /Bash/ }))
    fireEvent.click(screen.getByRole('checkbox', { name: /TaskStop/ }))
    fireEvent.click(screen.getByRole('button', { name: 'Salvar' }))
    await waitFor(() => expect(automationsApi.updateAutomation).toHaveBeenCalledTimes(2))
    expect(document.querySelector('dialog')).toBeNull()
  })

  it('asks again once the last shell was unticked and a shell is ticked back', async () => {
    automationsApi.fetchAutomations.mockResolvedValue([automation({ allowed_tools: ['Read', 'Bash'] })])
    renderEditor(7)
    await screen.findByRole('heading', { level: 1, name: 'Revisar card' })
    fireEvent.click(screen.getByRole('checkbox', { name: /Bash/ }))
    fireEvent.click(screen.getByRole('checkbox', { name: /Bash/ }))
    fireEvent.click(screen.getByRole('button', { name: 'Salvar' }))
    expect(document.querySelector('dialog')?.getAttribute('role')).toBe('alertdialog')
    expect(automationsApi.updateAutomation).not.toHaveBeenCalled()
  })

  it('asks before leaving with unsaved changes', async () => {
    const { navigate } = renderEditor(7)
    await screen.findByRole('heading', { level: 1, name: 'Revisar card' })
    fireEvent.change(screen.getByLabelText('Nome da automação'), { target: { value: 'Changed' } })
    fireEvent.click(screen.getByRole('button', { name: '← Automações' }))
    expect(navigate).not.toHaveBeenCalled()
    fireEvent.click(within(document.querySelector('dialog')).getByRole('button', { name: 'Descartar' }))
    expect(navigate).toHaveBeenCalledWith('/automations')
  })

  it('keeps "Rodar agora" inert until the automation is saved', async () => {
    renderEditor()
    await screen.findByRole('heading', { level: 1, name: 'Nova automação' })
    expect(screen.getByRole('button', { name: 'Rodar agora' }).getAttribute('aria-disabled')).toBe('true')
    expect(screen.getByText('Salve para rodar')).toBeTruthy()
  })

  it('tells the failure to load the capabilities and retries', async () => {
    automationsApi.fetchCapabilities.mockRejectedValueOnce(new Error('down'))
    renderEditor()
    await screen.findByText('Não consegui carregar o que cada agente pode fazer.')
    fireEvent.click(screen.getByRole('button', { name: 'Tentar de novo' }))
    await screen.findByRole('heading', { level: 1, name: 'Nova automação' })
  })
})
