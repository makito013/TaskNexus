import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, fireEvent, cleanup, waitFor } from '@testing-library/react'
import { installDialogElementStub } from '../../../../test/dialogElementStub.js'

vi.mock('../../../../services/automationsApi.js', () => ({
  automationsApi: {
    fetchCapabilities: vi.fn(), fetchAutomations: vi.fn(), fetchRuns: vi.fn(), createAutomation: vi.fn(), updateAutomation: vi.fn(),
    getScheduleInfo: vi.fn(), schedulePreview: vi.fn(), putTimezone: vi.fn(),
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
const { ToastContext } = await import('../../components/Toast/toastContext.js')
const { api } = await import('../../../../services/api.js')
const { BOARD_COLUMNS, CAPABILITIES, SCHEDULE_INFO, SCHEDULE_PREVIEW, automation } = await import('./automationsFixtures.js')

installDialogElementStub()

const toast = { push: vi.fn(), dismiss: vi.fn() }
// codex and the terminal are available here, to prove the editor hides the picker for them.
const OPEN_CAPABILITIES = { ...CAPABILITIES, agents: CAPABILITIES.agents.map((agent) => ({ ...agent, available: true })) }

function givenCapabilities(extra = {}) {
  automationsApi.fetchCapabilities.mockResolvedValue({ ...OPEN_CAPABILITIES, ...extra })
}

beforeEach(() => {
  window.localStorage.clear()
  for (const fn of Object.values(automationsApi)) fn.mockReset()
  toast.push.mockReset()
  api.fetchBoardColumns.mockReset()
  api.fetchBoardColumns.mockResolvedValue(BOARD_COLUMNS)
  givenCapabilities()
  automationsApi.getScheduleInfo.mockResolvedValue(SCHEDULE_INFO)
  automationsApi.schedulePreview.mockResolvedValue(SCHEDULE_PREVIEW)
  automationsApi.fetchAutomations.mockResolvedValue([automation()])
  automationsApi.fetchRuns.mockResolvedValue({ runs: [], next_before: null })
  automationsApi.fetchCommands.mockResolvedValue([{ name: 'review', description: 'Reviews' }])
  automationsApi.previewCommand.mockResolvedValue({ mode: 'inline_data', text: 'rendered', env: null, problems: [] })
})
afterEach(() => cleanup())

function renderEditor(automationId = null) {
  render(
    <ToastContext.Provider value={toast}>
      <AutomationsScreen route={{ tab: 'editor', automationId }} navigate={vi.fn()} search="" />
    </ToastContext.Provider>,
  )
}

const picker = () => screen.getByLabelText('Modelo')
const gap = (name) => screen.getByRole('button', { name: new RegExp(`^${name}:`) })

describe('the model picker of a Claude automation (lot 3.5, F3)', () => {
  it('lists "Padrão do agente" first, then the enabled models in the order the server sent', async () => {
    renderEditor()
    await screen.findByRole('heading', { level: 1, name: 'Nova automação' })

    expect(picker().tagName).toBe('SELECT')
    expect(picker().className).toMatch(/v3-input/)
    expect([...picker().options].map((option) => option.textContent)).toEqual(['Padrão do agente', 'Opus', 'Sonnet', 'Haiku'])
    expect(picker().value).toBe('')
  })

  it('sends model null for "Padrão do agente" and the chosen value otherwise', async () => {
    // The first answer is the renamed automation, still on the default model, so choosing Haiku next is a change.
    automationsApi.updateAutomation.mockResolvedValueOnce(automation({ name: 'Renamed' })).mockResolvedValue(automation({ model: 'haiku' }))
    renderEditor(7)
    await screen.findByRole('heading', { level: 1, name: 'Revisar card' })

    // Saving with no change writes nothing (card 412, CA12): a change makes this save reach the server.
    fireEvent.change(screen.getByLabelText('Nome da automação'), { target: { value: 'Renamed' } })
    fireEvent.click(screen.getByRole('button', { name: 'Salvar' }))
    await waitFor(() => expect(automationsApi.updateAutomation).toHaveBeenCalledTimes(1))
    expect(automationsApi.updateAutomation.mock.calls[0][1].model).toBeNull()

    fireEvent.change(picker(), { target: { value: 'haiku' } })
    fireEvent.click(screen.getByRole('button', { name: 'Salvar' }))
    await waitFor(() => expect(automationsApi.updateAutomation).toHaveBeenCalledTimes(2))
    expect(automationsApi.updateAutomation.mock.calls[1][1].model).toBe('haiku')
  })

  it('reopens a saved automation with its model selected', async () => {
    automationsApi.fetchAutomations.mockResolvedValue([automation({ model: 'sonnet' })])
    renderEditor(7)
    await screen.findByRole('heading', { level: 1, name: 'Revisar card' })

    expect(picker().value).toBe('sonnet')
  })

  it('marks a saved model that left the catalog as unavailable, from the moment the editor opens, and blocks saving', async () => {
    automationsApi.fetchAutomations.mockResolvedValue([automation({ model: 'fable' })])
    renderEditor(7)
    await screen.findByRole('heading', { level: 1, name: 'Revisar card' })

    expect(picker().value).toBe('fable')
    expect([...picker().options].map((option) => option.textContent)).toContain('fable (indisponível)')
    expect(picker().getAttribute('aria-invalid')).toBe('true')
    const help = document.getElementById(picker().getAttribute('aria-describedby'))
    expect(help.textContent).toMatch(/Este modelo não está mais liberado/)

    fireEvent.click(screen.getByRole('button', { name: 'Salvar' }))
    await waitFor(() => expect(document.activeElement).toBe(picker()))
    expect(automationsApi.updateAutomation).not.toHaveBeenCalled()

    fireEvent.change(picker(), { target: { value: '' } })
    expect(picker().getAttribute('aria-invalid')).toBeNull()
    automationsApi.updateAutomation.mockResolvedValue(automation())
    fireEvent.click(screen.getByRole('button', { name: 'Salvar' }))
    await waitFor(() => expect(automationsApi.updateAutomation).toHaveBeenCalledTimes(1))
  })

  it('shows no select and keeps the saved value when the server could not read the catalog', async () => {
    givenCapabilities({ models: null })
    automationsApi.fetchAutomations.mockResolvedValue([automation({ model: 'haiku' })])
    renderEditor(7)
    await screen.findByRole('heading', { level: 1, name: 'Revisar card' })

    expect(screen.queryByLabelText('Modelo')).toBeNull()
    expect(screen.getByText('Modelo: haiku')).toBeTruthy()
    expect(screen.getByText('Não consegui carregar a lista de modelos. O valor salvo foi mantido.')).toBeTruthy()

    automationsApi.updateAutomation.mockResolvedValue(automation({ model: 'haiku' }))
    // Saving with no change writes nothing (card 412, CA12): a change makes this save reach the server.
    fireEvent.change(screen.getByLabelText('Nome da automação'), { target: { value: 'Renamed' } })
    fireEvent.click(screen.getByRole('button', { name: 'Salvar' }))
    await waitFor(() => expect(automationsApi.updateAutomation).toHaveBeenCalledTimes(1))
    expect(automationsApi.updateAutomation.mock.calls[0][1].model).toBe('haiku')
  })

  it('says "Padrão do agente" without a saved model when the list is missing', async () => {
    givenCapabilities({ models: undefined })
    renderEditor(7)
    await screen.findByRole('heading', { level: 1, name: 'Revisar card' })

    expect(screen.getByText('Modelo: Padrão do agente')).toBeTruthy()
  })

  it('puts the refusal of the server on the picker', async () => {
    const refusal = Object.assign(new Error('no'), { code: 'model_not_allowed', field: 'model', detail: 'no' })
    automationsApi.updateAutomation.mockRejectedValue(refusal)
    renderEditor(7)
    await screen.findByRole('heading', { level: 1, name: 'Revisar card' })

    fireEvent.change(picker(), { target: { value: 'haiku' } })
    fireEvent.click(screen.getByRole('button', { name: 'Salvar' }))

    await waitFor(() => expect(document.activeElement).toBe(picker()))
    expect(document.getElementById(picker().getAttribute('aria-describedby')).textContent).toBe('Esse modelo não está liberado.')
  })

  it('does not render the picker for codex or the terminal', async () => {
    for (const agentId of ['codex', 'pwsh']) {
      automationsApi.fetchAutomations.mockResolvedValue([automation({
        agent_id: agentId, agent_kind: agentId === 'codex' ? 'codex' : 'terminal', allowed_tools: [], max_duration_seconds: 1800, command: 'echo ok',
      })])
      renderEditor(7)
      await screen.findByRole('heading', { level: 1, name: 'Revisar card' })
      expect(screen.queryByLabelText('Modelo')).toBeNull()
      expect(screen.queryByText(/Modelo:/)).toBeNull()
      cleanup()
    }
  })

  it('lists the model among the losses of a switch to another agent, and sends null once confirmed', async () => {
    automationsApi.fetchAutomations.mockResolvedValue([automation({ model: 'haiku' })])
    automationsApi.updateAutomation.mockResolvedValue(automation())
    renderEditor(7)
    await screen.findByRole('heading', { level: 1, name: 'Revisar card' })

    fireEvent.click(gap('Agente'))
    fireEvent.click(screen.getByRole('radio', { name: /codex/ }))

    const warning = await screen.findByText(/remove:/)
    expect(warning.textContent).toMatch(/o modelo Haiku/)
    fireEvent.click(screen.getByRole('button', { name: 'Trocar mesmo assim' }))
    await waitFor(() => expect(screen.queryByLabelText('Modelo')).toBeNull())
  })

  it('sends model null in the saved payload after a confirmed switch to another agent kind', async () => {
    automationsApi.fetchAutomations.mockResolvedValue([automation({ model: 'haiku' })])
    automationsApi.updateAutomation.mockResolvedValue(automation())
    renderEditor(7)
    await screen.findByRole('heading', { level: 1, name: 'Revisar card' })

    fireEvent.click(gap('Agente'))
    fireEvent.click(screen.getByRole('radio', { name: /codex/ }))
    fireEvent.click(await screen.findByRole('button', { name: 'Trocar mesmo assim' }))
    await waitFor(() => expect(screen.queryByLabelText('Modelo')).toBeNull())
    fireEvent.click(screen.getByRole('button', { name: 'Salvar' }))

    await waitFor(() => expect(automationsApi.updateAutomation).toHaveBeenCalledTimes(1))
    expect(automationsApi.updateAutomation.mock.calls[0][1].agent_id).toBe('codex')
    expect(automationsApi.updateAutomation.mock.calls[0][1].model).toBeNull()
  })

  it('treats an empty model list as "everything unavailable": only the default is offered and the saved model is flagged', async () => {
    givenCapabilities({ models: [] })
    automationsApi.fetchAutomations.mockResolvedValue([automation({ model: 'haiku' })])
    renderEditor(7)
    await screen.findByRole('heading', { level: 1, name: 'Revisar card' })

    expect([...picker().options].map((option) => option.textContent)).toEqual(['Padrão do agente', 'haiku (indisponível)'])
    expect(picker().getAttribute('aria-invalid')).toBe('true')
    fireEvent.click(screen.getByRole('button', { name: 'Salvar' }))
    await waitFor(() => expect(document.activeElement).toBe(picker()))
    expect(automationsApi.updateAutomation).not.toHaveBeenCalled()
  })
})
