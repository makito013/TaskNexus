import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, fireEvent, cleanup, waitFor, act, within } from '@testing-library/react'
import { installDialogElementStub } from '../../../../test/dialogElementStub.js'

vi.mock('../../../../services/automationsApi.js', () => ({
  automationsApi: {
    getScheduleInfo: vi.fn(), schedulePreview: vi.fn(), putTimezone: vi.fn(),
    fetchCapabilities: vi.fn(), fetchAutomations: vi.fn(), fetchRuns: vi.fn(), createAutomation: vi.fn(), updateAutomation: vi.fn(),
    previewCommand: vi.fn(), fetchCommands: vi.fn(), setEnabled: vi.fn(), fetchAgentOptions: vi.fn(),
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
const { default: RunRow } = await import('./RunRow.jsx')
const { default: RunNowDialog } = await import('./RunNowDialog.jsx')
const { default: WaitingActions } = await import('./WaitingActions.jsx')
const { AutomationsProvider } = await import('./AutomationsContext.jsx')
const { ToastContext } = await import('../../components/Toast/toastContext.js')
const { api } = await import('../../../../services/api.js')
const { BOARD_COLUMNS, CAPABILITIES, automation, eventAutomation, run, waitingRun , SCHEDULE_INFO, SCHEDULE_PREVIEW } = await import('./automationsFixtures.js')

installDialogElementStub()
const toast = { push: vi.fn(), dismiss: vi.fn() }

beforeEach(() => {
  window.localStorage.clear()
  for (const fn of Object.values(automationsApi)) fn.mockReset()
  toast.push.mockReset()
  api.fetchBoardColumns.mockReset()
  api.fetchBoardColumns.mockResolvedValue(BOARD_COLUMNS)
  automationsApi.fetchCapabilities.mockResolvedValue(CAPABILITIES)
  automationsApi.getScheduleInfo.mockResolvedValue(SCHEDULE_INFO)
  automationsApi.schedulePreview.mockResolvedValue(SCHEDULE_PREVIEW)
  automationsApi.fetchAutomations.mockResolvedValue([automation()])
  automationsApi.fetchRuns.mockResolvedValue({ runs: [], next_before: null })
  automationsApi.fetchCommands.mockResolvedValue([])
  automationsApi.previewCommand.mockResolvedValue({ mode: 'inline_data', text: 'x', env: null, problems: [] })
})
afterEach(() => cleanup())

describe('QA phase 2: the "Ligar" action of the save toast', () => {
  // Saving closes the editor (card 412), so "Ligar" is always pressed from the list (contingency C17).
  function renderAt(route) {
    return (
      <ToastContext.Provider value={toast}>
        <AutomationsScreen route={route} navigate={vi.fn()} search="" />
      </ToastContext.Provider>
    )
  }
  const LIST = { tab: 'list', automationId: null }
  const EDITOR = { tab: 'editor', automationId: 11 }

  async function saveAndGetLigar(view) {
    await screen.findByRole('heading', { level: 1, name: 'Revisar ao entrar em Review' })
    fireEvent.change(screen.getByLabelText('Nome da automação'), { target: { value: 'Revisar 2' } })
    fireEvent.click(screen.getByRole('button', { name: 'Salvar' }))
    await waitFor(() => expect(toast.push).toHaveBeenCalled())
    const action = toast.push.mock.calls.at(-1)[0].action
    expect(action.label).toBe('Ligar')
    view.rerender(renderAt(LIST))
    await screen.findByRole('switch', { name: 'Automação Revisar 2' })
    return action
  }

  it('turns the automation on from the list, and the next save does not switch it off again', async () => {
    automationsApi.updateAutomation.mockImplementation(async (id, body) => eventAutomation({ id, ...body }))
    automationsApi.setEnabled.mockResolvedValue(eventAutomation({ id: 11, name: 'Revisar 2', enabled: true }))
    automationsApi.fetchAutomations.mockResolvedValue([eventAutomation({ id: 11, enabled: false })])
    const view = render(renderAt(EDITOR))
    automationsApi.fetchAutomations.mockResolvedValue([eventAutomation({ id: 11, name: 'Revisar 2', enabled: false })])
    const action = await saveAndGetLigar(view)
    automationsApi.fetchAutomations.mockResolvedValue([eventAutomation({ id: 11, name: 'Revisar 2', enabled: true })])
    await act(async () => { action.onSelect() })
    await waitFor(() => expect(automationsApi.setEnabled).toHaveBeenCalledWith(11, true))
    await waitFor(() => expect(screen.getByRole('switch', { name: 'Automação Revisar 2' }).getAttribute('aria-checked')).toBe('true'))
    // The person reopens it, edits something else and saves: the automation must stay on.
    view.rerender(renderAt(EDITOR))
    await screen.findByRole('heading', { level: 1, name: 'Revisar 2' })
    fireEvent.change(screen.getByLabelText('Nome da automação'), { target: { value: 'Revisar 3' } })
    fireEvent.click(screen.getByRole('button', { name: 'Salvar' }))
    await waitFor(() => expect(automationsApi.updateAutomation).toHaveBeenCalledTimes(2))
    expect(automationsApi.updateAutomation.mock.calls[1][1].enabled).toBe(true)
  })

  it('tells the failure of "Ligar" pressed from the list, and the row stays off', async () => {
    automationsApi.updateAutomation.mockImplementation(async (id, body) => eventAutomation({ id, ...body }))
    automationsApi.setEnabled.mockRejectedValue(new Error('down'))
    automationsApi.fetchAutomations.mockResolvedValue([eventAutomation({ id: 11, enabled: false })])
    const view = render(renderAt(EDITOR))
    automationsApi.fetchAutomations.mockResolvedValue([eventAutomation({ id: 11, name: 'Revisar 2', enabled: false })])
    const action = await saveAndGetLigar(view)
    await act(async () => { action.onSelect() })
    await waitFor(() => expect(toast.push).toHaveBeenCalledWith(expect.objectContaining({ text: 'Não consegui ligar a automação.', kind: 'error' })))
    expect(screen.getByRole('switch', { name: 'Automação Revisar 2' }).getAttribute('aria-checked')).toBe('false')
  })
})

function withData(children, { runsApi = {}, items = [automation()] } = {}) {
  const data = {
    automations: { automations: items, runNow: vi.fn() },
    runs: { cancel: vi.fn().mockResolvedValue({}), refetch: vi.fn(), retryNow: vi.fn().mockResolvedValue({}), switchAgent: vi.fn().mockResolvedValue({}), ack: vi.fn().mockResolvedValue(null), runs: [], ...runsApi },
    go: vi.fn(),
    openRunNow: vi.fn(),
    toast: { push: vi.fn() },
    capabilities: { data: CAPABILITIES },
  }
  render(<AutomationsProvider value={data}><ul>{children}</ul></AutomationsProvider>)
  return data
}

describe('QA phase 2: attention is only cleared by the person', () => {
  it('a run that ended with warnings and an unseen notice keeps "Pede sua atenção" until it is acknowledged', async () => {
    const data = withData(<RunRow run={run({ status: 'succeeded_with_warnings', attention_at: 1765300300, ended_at: 1765300300, warnings: [{ code: 'tools_denied', tools: ['Bash'] }] })} />)
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(data.runs.ack).not.toHaveBeenCalled()
  })
})

describe('QA phase 2: the actions of a waiting run', () => {
  const waiting = waitingRun()
  const actions = () => ({ retryNow: vi.fn().mockResolvedValue({}), switchAgent: vi.fn(), cancel: vi.fn().mockResolvedValue({}) })

  it('sends one request when the retry button is clicked twice in a row', async () => {
    const calls = actions()
    render(<WaitingActions run={waiting} actions={calls} notify={vi.fn()} />)
    const button = screen.getByRole('button', { name: /Retentar agora/ })
    fireEvent.click(button)
    fireEvent.click(button)
    await waitFor(() => expect(calls.retryNow).toHaveBeenCalled())
    expect(calls.retryNow).toHaveBeenCalledTimes(1)
  })

  it('cannot cancel while a retry is in flight (a click race between two buttons)', async () => {
    const calls = actions()
    calls.retryNow = vi.fn(() => new Promise(() => {}))
    render(<WaitingActions run={waiting} actions={calls} notify={vi.fn()} />)
    fireEvent.click(screen.getByRole('button', { name: /Retentar agora/ }))
    fireEvent.click(screen.getByRole('button', { name: /Cancelar a espera/ }))
    expect(calls.cancel).not.toHaveBeenCalled()
  })

  it('shows the server error text when the retry is refused and says the run is no longer waiting on 409', async () => {
    const calls = actions()
    calls.retryNow = vi.fn().mockRejectedValue(Object.assign(new Error('x'), { status: 409, code: 'run_not_waiting' }))
    const notify = vi.fn()
    render(<WaitingActions run={waiting} actions={calls} notify={notify} />)
    fireEvent.click(screen.getByRole('button', { name: /Retentar agora/ }))
    await waitFor(() => expect(notify).toHaveBeenCalledWith('Esta execução já não está em espera.', 'info'))
  })

  it('renders nothing for a run that is not waiting', () => {
    const { container } = render(<WaitingActions run={run({ status: 'running' })} actions={actions()} notify={vi.fn()} />)
    expect(container.textContent).toBe('')
  })

  it('opens the switch panel by keyboard, lists server reasons and closes with Escape back on the toggle', async () => {
    const calls = actions()
    automationsApi.fetchAgentOptions.mockResolvedValue({
      agents: [
        { id: 'claude-main', name: 'Claude', kind: 'claude', current: true, compatible: true },
        { id: 'codex', name: 'codex', kind: 'codex', current: false, compatible: false, reason: 'capability_unsupported', field: 'allowed_tools' },
        { id: 'claude-b', name: 'claude-b', kind: 'claude', current: false, compatible: false, reason: 'agent_unavailable' },
      ],
    })
    render(<WaitingActions run={waiting} actions={calls} notify={vi.fn()} />)
    const toggle = screen.getByRole('button', { name: /Trocar o agente/ })
    toggle.focus()
    fireEvent.click(toggle)
    expect(toggle.getAttribute('aria-expanded')).toBe('true')
    const panel = await screen.findByRole('group', { name: 'Trocar o agente desta execução' })
    await waitFor(() => expect(within(panel).getByText(/não aceita a lista de ferramentas/)).toBeTruthy())
    expect(within(panel).getByText(/indisponível agora/)).toBeTruthy()
    const codex = within(panel).getByRole('radio', { name: /codex/ })
    expect(codex.disabled).toBe(true)
    fireEvent.keyDown(panel, { key: 'Escape' })
    await waitFor(() => expect(document.activeElement).toBe(toggle))
    expect(screen.queryByRole('group', { name: 'Trocar o agente desta execução' })).toBeNull()
  })

  it('keeps a 422 inside the panel, open, with the server text', async () => {
    const calls = actions()
    calls.switchAgent = vi.fn().mockRejectedValue(Object.assign(new Error('x'), { status: 422, code: 'capability_unsupported', field: 'allowed_tools', detail: 'nope' }))
    automationsApi.fetchAgentOptions.mockResolvedValue({ agents: [{ id: 'claude-b', name: 'claude-b', kind: 'claude', current: false, compatible: true }, { id: 'claude-main', name: 'Claude', kind: 'claude', current: true, compatible: true }] })
    render(<WaitingActions run={waiting} actions={calls} notify={vi.fn()} />)
    fireEvent.click(screen.getByRole('button', { name: /Trocar o agente/ }))
    const panel = await screen.findByRole('group', { name: 'Trocar o agente desta execução' })
    fireEvent.click(await within(panel).findByRole('radio', { name: /claude-b/ }))
    fireEvent.click(within(panel).getByRole('button', { name: 'Trocar agente' }))
    await waitFor(() => expect(within(panel).getByRole('alert')).toBeTruthy())
    expect(screen.getByRole('group', { name: 'Trocar o agente desta execução' })).toBeTruthy()
  })
})

describe('QA phase 2: "Rodar agora" and the previous column', () => {
  it('stays released for a disabled event automation and blocked when the command uses the previous column', () => {
    const released = eventAutomation({ enabled: false, command: 'Revise {{card.title}}' })
    const data = {
      automations: { automations: [released], runNow: vi.fn().mockResolvedValue(run()) }, runs: { runs: [] }, go: vi.fn(), openRunNow: vi.fn(), toast, capabilities: { data: CAPABILITIES },
    }
    render(<AutomationsProvider value={data}><RunNowDialog automation={{ ...released, command: 'Revise a coisa' }} onClose={vi.fn()} onCreated={vi.fn()} onViewRun={vi.fn()} /></AutomationsProvider>)
    expect(screen.getByRole('button', { name: /Rodar agora/ }).getAttribute('aria-disabled')).toBeNull()
    cleanup()
    render(<AutomationsProvider value={data}><RunNowDialog automation={eventAutomation({ enabled: false })} onClose={vi.fn()} onCreated={vi.fn()} onViewRun={vi.fn()} /></AutomationsProvider>)
    const button = screen.getAllByRole('button', { name: /Rodar agora/ }).at(-1)
    expect(button.getAttribute('aria-disabled')).toBe('true')
    fireEvent.click(button)
    expect(data.automations.runNow).not.toHaveBeenCalled()
  })
})
