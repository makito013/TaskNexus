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

// Lot 3.5, F2 review: the whole editor refuses to save a command the app does not run, or a variable as its name, while an
// unknown name only warns. The rule is tested as a pure function elsewhere; here it is the Salvar button that is checked.

const toast = { push: vi.fn(), dismiss: vi.fn() }
const COMMANDS = [
  { name: 'review', description: 'Reviews', handling: 'dispatch' },
  { name: 'model', description: 'Picks the model', handling: 'ui' },
  { name: 'login', description: '', handling: 'terminal_only' },
]

beforeEach(() => {
  window.localStorage.clear()
  for (const fn of Object.values(automationsApi)) fn.mockReset()
  toast.push.mockReset()
  api.fetchBoardColumns.mockReset()
  api.fetchBoardColumns.mockResolvedValue(BOARD_COLUMNS)
  automationsApi.fetchCapabilities.mockResolvedValue(CAPABILITIES)
  automationsApi.getScheduleInfo.mockResolvedValue(SCHEDULE_INFO)
  automationsApi.schedulePreview.mockResolvedValue(SCHEDULE_PREVIEW)
  automationsApi.fetchAutomations.mockResolvedValue([automation({ command: '/review 12' })])
  automationsApi.fetchRuns.mockResolvedValue({ runs: [], next_before: null })
  automationsApi.fetchCommands.mockResolvedValue(COMMANDS)
  automationsApi.previewCommand.mockResolvedValue({ mode: 'inline_data', text: 'rendered', env: null, problems: [] })
  automationsApi.updateAutomation.mockResolvedValue(automation())
})
afterEach(() => cleanup())

async function openEditor() {
  render(
    <ToastContext.Provider value={toast}>
      <AutomationsScreen route={{ tab: 'editor', automationId: 7 }} navigate={vi.fn()} search="" />
    </ToastContext.Provider>,
  )
  await screen.findByRole('heading', { level: 1, name: 'Revisar card' })
  // The list of commands is what tells "/model" from an unknown name: wait for it.
  await waitFor(() => expect(automationsApi.fetchCommands).toHaveBeenCalled())
  await screen.findByLabelText(/O que o agente executa/)
}

const setCommand = (text) => fireEvent.change(screen.getByLabelText(/O que o agente executa/), { target: { value: text } })
const save = () => fireEvent.click(screen.getByRole('button', { name: 'Salvar' }))

describe('Salvar of the whole editor with a slash command', () => {
  it('is barred by "/model", a command that exists but the app does not run, and points at the command field', async () => {
    await openEditor()
    setCommand('/model opus')
    await waitFor(() => expect(screen.getByLabelText(/O que o agente executa/).value).toBe('/model opus'))
    save()

    const list = await screen.findByRole('status', { name: 'Problemas' })
    expect(list.textContent).toMatch(/Esse comando não é um que o TaskNexus executa/)
    expect(automationsApi.updateAutomation).not.toHaveBeenCalled()
    await waitFor(() => expect(document.activeElement).toBe(screen.getByLabelText(/O que o agente executa/)))
  })

  it('is barred by "/login" (terminal only) as well', async () => {
    await openEditor()
    setCommand('/login')
    save()

    expect((await screen.findByRole('status', { name: 'Problemas' })).textContent).toMatch(/não é um que o TaskNexus executa/)
    expect(automationsApi.updateAutomation).not.toHaveBeenCalled()
  })

  it('is barred by a variable as the name of the command', async () => {
    await openEditor()
    setCommand('/{{card.title}} agora')
    save()

    expect((await screen.findByRole('status', { name: 'Problemas' })).textContent).toMatch(/O nome do comando não pode ser uma variável/)
    expect(automationsApi.updateAutomation).not.toHaveBeenCalled()
  })

  it('saves an unknown name, which only warns', async () => {
    await openEditor()
    setCommand('/nao-existe agora')
    save()

    await waitFor(() => expect(automationsApi.updateAutomation).toHaveBeenCalledTimes(1))
    expect(automationsApi.updateAutomation.mock.calls[0][1].command).toBe('/nao-existe agora')
  })
})
