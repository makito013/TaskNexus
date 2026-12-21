import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { installDialogElementStub } from '../../../../test/dialogElementStub.js'

vi.mock('../../../../services/automationsApi.js', () => ({
  automationsApi: {
    fetchCapabilities: vi.fn(), fetchAutomations: vi.fn(), fetchRuns: vi.fn(), createAutomation: vi.fn(), updateAutomation: vi.fn(),
    getScheduleInfo: vi.fn(), schedulePreview: vi.fn(), putTimezone: vi.fn(), previewCommand: vi.fn(), fetchCommands: vi.fn(),
  },
}))
vi.mock('../projects/useWorkspaceRegistry.js', () => ({
  useWorkspaceRegistry: () => ({ status: 'ready', refetch: vi.fn(), index: { projects: [{ key: 'tasknexus', name: 'tasknexus', workspaceName: 'Pessoal', archived: false }] } }),
}))
vi.mock('../../../../services/api.js', () => ({ api: { fetchBoardColumns: vi.fn().mockResolvedValue([]) } }))
const { automationsApi } = await import('../../../../services/automationsApi.js')
const { default: AutomationsScreen } = await import('./AutomationsScreen.jsx')
const { ToastContext } = await import('../../components/Toast/toastContext.js')
const { api } = await import('../../../../services/api.js')
const { BOARD_COLUMNS, CAPABILITIES, SCHEDULE_INFO, SCHEDULE_PREVIEW, automation, scheduleAutomation } = await import('./automationsFixtures.js')
const { SCHEDULE_KINDS } = await import('./scheduleModel.js')
const { resetServerClock } = await import('./serverClock.js')

installDialogElementStub()
const toast = { push: vi.fn(), dismiss: vi.fn() }
const OPEN_CAPABILITIES = { ...CAPABILITIES, agents: CAPABILITIES.agents.map((agent) => ({ ...agent, available: true })) }

beforeEach(() => {
  window.localStorage.clear()
  for (const fn of Object.values(automationsApi)) fn.mockReset()
  toast.push.mockReset()
  api.fetchBoardColumns.mockResolvedValue(BOARD_COLUMNS)
  automationsApi.fetchCapabilities.mockResolvedValue(OPEN_CAPABILITIES)
  automationsApi.getScheduleInfo.mockResolvedValue(SCHEDULE_INFO)
  automationsApi.schedulePreview.mockResolvedValue(SCHEDULE_PREVIEW)
  automationsApi.fetchRuns.mockResolvedValue({ runs: [], next_before: null })
  automationsApi.fetchCommands.mockResolvedValue([])
  automationsApi.previewCommand.mockResolvedValue({ mode: 'inline_data', text: 'x', env: null, problems: [] })
})
afterEach(() => {
  cleanup()
  resetServerClock()
})

function renderEditor(automationId) {
  const navigate = vi.fn()
  render(
    <ToastContext.Provider value={toast}>
      <AutomationsScreen route={{ tab: 'editor', automationId }} navigate={navigate} search="" />
    </ToastContext.Provider>,
  )
  return { navigate }
}
const gap = (name) => screen.getByRole('button', { name: new RegExp(`^${name}:`) })

describe('the editor with a saved time automation', () => {
  it.each(SCHEDULE_KINDS)('opens a saved %s rule, saves a rename and keeps it a schedule of the same rule', async (kind) => {
    const stored = scheduleAutomation(kind, { enabled: true })
    automationsApi.fetchAutomations.mockResolvedValue([stored])
    automationsApi.updateAutomation.mockResolvedValue(stored)
    renderEditor(stored.id)
    await screen.findByRole('heading', { level: 1, name: stored.name })
    fireEvent.change(screen.getByLabelText('Nome da automação'), { target: { value: 'Renomeada' } })
    fireEvent.click(screen.getByRole('button', { name: 'Salvar' }))
    await waitFor(() => expect(automationsApi.updateAutomation).toHaveBeenCalledTimes(1))
    const [id, input] = automationsApi.updateAutomation.mock.calls[0]
    expect(id).toBe(stored.id)
    expect(input.trigger_type).toBe('schedule')
    expect(input.trigger_config).toEqual(stored.trigger_config)
    expect(input.name).toBe('Renomeada')
    expect(input.enabled).toBe(true)
  })

  it('shows the whole rule in the gap "Quando" and the preview with the next fires', async () => {
    const stored = scheduleAutomation('daily', { enabled: true })
    automationsApi.fetchAutomations.mockResolvedValue([stored])
    renderEditor(stored.id)
    await screen.findByRole('heading', { level: 1, name: stored.name })
    expect(gap('Quando').textContent).toMatch(/Todo dia às 09:00/)
    await waitFor(() => expect(automationsApi.schedulePreview).toHaveBeenCalled(), { timeout: 3000 })
    expect(automationsApi.schedulePreview.mock.calls[0][0].triggerConfig).toEqual(stored.trigger_config)
    expect(automationsApi.schedulePreview.mock.calls[0][0].automationId).toBe(stored.id)
    fireEvent.click(gap('Quando'))
    expect(await screen.findByRole('list', { name: 'Próximos disparos' }, { timeout: 3000 })).toBeTruthy()
  })

  it('a time automation that is not complete is refused on the screen, not sent', async () => {
    const stored = scheduleAutomation('weekly', { enabled: true, trigger_config: { kind: 'weekly', weekdays: [], at: '09:00', skip_missed: false } })
    automationsApi.fetchAutomations.mockResolvedValue([stored])
    renderEditor(stored.id)
    await screen.findByRole('heading', { level: 1, name: stored.name })
    fireEvent.click(screen.getByRole('button', { name: 'Salvar' }))
    expect((await screen.findByRole('status', { name: 'Problemas' })).textContent).toMatch(/Marque pelo menos um dia/)
    expect(automationsApi.updateAutomation).not.toHaveBeenCalled()
  })

  it('a rule the server refuses (schedule_in_past) keeps the person on the editor with the words, nothing navigates', async () => {
    const stored = scheduleAutomation('once', { enabled: true })
    automationsApi.fetchAutomations.mockResolvedValue([stored])
    automationsApi.updateAutomation.mockRejectedValue(Object.assign(new Error('past'), { status: 422, code: 'schedule_in_past', field: 'trigger_config.date', detail: 'past' }))
    const { navigate } = renderEditor(stored.id)
    await screen.findByRole('heading', { level: 1, name: stored.name })
    // Saving with no change writes nothing (card 412, CA12): a change makes this save reach the server.
    fireEvent.change(screen.getByLabelText('Nome da automação'), { target: { value: 'Renamed' } })
    fireEvent.click(screen.getByRole('button', { name: 'Salvar' }))
    expect((await screen.findAllByText(/Esse instante já passou/)).length).toBeGreaterThan(0)
    expect(navigate).not.toHaveBeenCalled()
  })

  it('tzdata_missing shows the banner in the editor of a wall-clock rule and not for an interval', async () => {
    automationsApi.getScheduleInfo.mockResolvedValue({ ...SCHEDULE_INFO, timezone: { name: null, source: 'detected', status: 'tzdata_missing', offset_mismatch: false } })
    const daily = scheduleAutomation('daily', { enabled: true })
    automationsApi.fetchAutomations.mockResolvedValue([daily])
    renderEditor(daily.id)
    await screen.findByRole('heading', { level: 1, name: daily.name })
    expect((await screen.findAllByText(/sem o pacote de fusos horários \(tzdata\)/, {}, { timeout: 3000 })).length).toBeGreaterThan(0)
    cleanup()
    const interval = scheduleAutomation('interval', { enabled: true })
    automationsApi.fetchAutomations.mockResolvedValue([interval])
    renderEditor(interval.id)
    await screen.findByRole('heading', { level: 1, name: interval.name })
    await waitFor(() => expect(automationsApi.getScheduleInfo).toHaveBeenCalledTimes(2))
    expect(screen.queryByText(/sem o pacote de fusos horários \(tzdata\)/)).toBeNull()
  })

  it('a manual automation opened in the editor still saves as manual', async () => {
    const stored = automation()
    automationsApi.fetchAutomations.mockResolvedValue([stored])
    automationsApi.updateAutomation.mockResolvedValue(stored)
    renderEditor(stored.id)
    await screen.findByRole('heading', { level: 1, name: stored.name })
    fireEvent.change(screen.getByLabelText('Nome da automação'), { target: { value: 'Outra' } })
    fireEvent.click(screen.getByRole('button', { name: 'Salvar' }))
    await waitFor(() => expect(automationsApi.updateAutomation).toHaveBeenCalled())
    expect(automationsApi.updateAutomation.mock.calls[0][1]).toMatchObject({ trigger_type: 'manual', trigger_config: null })
  })
})
