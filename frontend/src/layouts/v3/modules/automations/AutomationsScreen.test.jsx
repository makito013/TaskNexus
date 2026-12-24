import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, fireEvent, cleanup, waitFor, within, act } from '@testing-library/react'
import { installDialogElementStub } from '../../../../test/dialogElementStub.js'

vi.mock('../../../../services/automationsApi.js', () => ({
  automationsApi: {
    getScheduleInfo: vi.fn(), schedulePreview: vi.fn(), putTimezone: vi.fn(),
    fetchCapabilities: vi.fn(), fetchAutomations: vi.fn(), fetchRuns: vi.fn(), fetchRun: vi.fn(), triageRun: vi.fn(), untriageRun: vi.fn(), createAutomation: vi.fn(), updateAutomation: vi.fn(),
    setEnabled: vi.fn(), deleteAutomation: vi.fn(), runNow: vi.fn(), cancelRun: vi.fn(), previewCommand: vi.fn(),
    fetchCardOptions: vi.fn(), fetchCommands: vi.fn(),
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
vi.mock('../../../../services/monitorApi.js', () => ({
  monitorApi: { fetchActivity: vi.fn(), fetchGrids: vi.fn(), pinGrid: vi.fn(), unpinGrid: vi.fn() },
}))
const { monitorApi } = await import('../../../../services/monitorApi.js')
const { gridListOf, gridOf } = await import('../../../../test/monitorGridFixtures.js')
const { automationsApi } = await import('../../../../services/automationsApi.js')
const { default: AutomationsScreen } = await import('./AutomationsScreen.jsx')
const { viewOf } = await import('./runStates.js')
const { markRunSeen } = await import('./runsSeen.js')
const { IslandProvider } = await import('../../IslandContext.jsx')
const { CAPABILITIES, automation, run , SCHEDULE_INFO, SCHEDULE_PREVIEW } = await import('./automationsFixtures.js')

installDialogElementStub()

beforeEach(() => {
  window.localStorage.clear()
  for (const fn of Object.values(automationsApi)) fn.mockReset()
  automationsApi.fetchCapabilities.mockResolvedValue(CAPABILITIES)
  automationsApi.getScheduleInfo.mockResolvedValue(SCHEDULE_INFO)
  automationsApi.schedulePreview.mockResolvedValue(SCHEDULE_PREVIEW)
  automationsApi.fetchAutomations.mockResolvedValue([automation()])
  automationsApi.fetchRuns.mockResolvedValue({ runs: [], next_before: null })
  automationsApi.fetchCardOptions.mockResolvedValue([])
  automationsApi.fetchCommands.mockResolvedValue([])
  automationsApi.previewCommand.mockResolvedValue({ mode: 'inline_data', text: 'rendered', env: null, problems: [] })
})
afterEach(() => cleanup())

function renderScreen(route = { tab: 'list', automationId: null }, search = '') {
  const navigate = vi.fn()
  const view = render(<AutomationsScreen route={route} navigate={navigate} search={search} />)
  return { navigate, ...view }
}

describe('AutomationsScreen', () => {
  it('renders the h1 at once, before the list arrives', () => {
    automationsApi.fetchAutomations.mockReturnValue(new Promise(() => {}))
    renderScreen()
    expect(screen.getByRole('heading', { level: 1, name: 'Automações' })).toBeTruthy()
    expect(screen.getByText('Carregando as automações…')).toBeTruthy()
  })

  it('lists the automations and the tabs as routes', async () => {
    const { navigate } = renderScreen()
    await screen.findByText('Revisar card')
    const tabs = screen.getAllByRole('tab')
    expect(tabs.map((tab) => tab.textContent)).toEqual(['Automações', 'Execuções', 'Fila de atividade'])
    expect(tabs[0].getAttribute('aria-selected')).toBe('true')
    fireEvent.click(tabs[1])
    expect(navigate).toHaveBeenCalledWith('/automations/runs')
  })

  it('moves between tabs with the arrows, Home and End', async () => {
    const { navigate } = renderScreen()
    await screen.findByText('Revisar card')
    const [first] = screen.getAllByRole('tab')
    fireEvent.keyDown(first, { key: 'ArrowRight' })
    expect(navigate).toHaveBeenLastCalledWith('/automations/runs')
    fireEvent.keyDown(first, { key: 'End' })
    expect(navigate).toHaveBeenLastCalledWith('/automations/activity')
    fireEvent.keyDown(first, { key: 'ArrowLeft' })
    expect(navigate).toHaveBeenLastCalledWith('/automations/activity')
    fireEvent.keyDown(first, { key: 'Home' })
    expect(navigate).toHaveBeenLastCalledWith('/automations')
  })

  it('shows the empty state with a way to create one', async () => {
    automationsApi.fetchAutomations.mockResolvedValue([])
    const { navigate } = renderScreen()
    await screen.findByText('Você ainda não criou nenhuma automação.')
    fireEvent.click(within(document.querySelector('.v3-auto-empty')).getByRole('button', { name: 'Nova automação' }))
    expect(navigate).toHaveBeenCalledWith('/automations/new')
  })

  it('tells the load failure and retries', async () => {
    automationsApi.fetchAutomations.mockRejectedValueOnce(new Error('down'))
    renderScreen()
    await screen.findByText('Não consegui carregar as automações.', { selector: 'b' })
    fireEvent.click(screen.getAllByRole('button', { name: 'Tentar de novo' })[0])
    await screen.findByText('Revisar card')
  })

  it('reports the failure of the list: silent beside its panel, announced on the other tabs, loading while it is read again', async () => {
    automationsApi.fetchAutomations.mockRejectedValue(new Error('down'))
    const reports = []
    const report = (content) => reports.push(content)
    const at = (tab) => (
      <IslandProvider value={report}><AutomationsScreen route={{ tab, automationId: null }} navigate={vi.fn()} /></IslandProvider>
    )
    const { rerender } = render(at('list'))
    expect(reports.at(-1)).toMatchObject({ state: 'idle', loading: true })
    await waitFor(() => expect(reports.at(-1)).toMatchObject({ message: 'Não consegui carregar as automações.', bubble: 'sticky' }))
    expect(reports.at(-1)).not.toHaveProperty('announce')
    rerender(at('runs'))
    expect(reports.at(-1)).toMatchObject({ bubble: 'sticky', announce: true })

    let answer
    automationsApi.fetchAutomations.mockReturnValue(new Promise((resolve) => { answer = resolve }))
    act(() => { reports.at(-1).actions[0].onClick() })
    expect(reports.at(-1)).toMatchObject({ state: 'idle', loading: true })
    await act(async () => answer([automation()]))
    expect(reports.at(-1)).not.toHaveProperty('loading')
    expect(reports.at(-1)).not.toHaveProperty('bubble')
  })

  it('turns an automation off through the switch', async () => {
    automationsApi.setEnabled.mockResolvedValue(automation({ enabled: false }))
    renderScreen()
    const toggle = await screen.findByRole('switch', { name: 'Automação Revisar card' })
    // The server's list follows the write (the screen reads it again after it).
    automationsApi.fetchAutomations.mockResolvedValue([automation({ enabled: false })])
    fireEvent.click(toggle)
    await waitFor(() => expect(automationsApi.setEnabled).toHaveBeenCalledWith(7, false))
    await waitFor(() => expect(screen.getByRole('switch', { name: 'Automação Revisar card' }).getAttribute('aria-checked')).toBe('false'))
    expect(screen.getByText('Desligada. Ligue para rodar.')).toBeTruthy()
  })

  it('refuses to delete an automation with an active run', async () => {
    automationsApi.fetchAutomations.mockResolvedValue([automation({ active_runs: 1 })])
    renderScreen()
    await screen.findByText('Revisar card')
    fireEvent.click(screen.getByRole('button', { name: 'Mais ações' }))
    fireEvent.click(screen.getByRole('button', { name: 'Excluir' }))
    expect(screen.getByRole('alert').textContent).toMatch(/execução em andamento/)
    expect(document.querySelector('dialog')).toBeNull()
  })

  it('deletes after the confirmation', async () => {
    automationsApi.deleteAutomation.mockResolvedValue(null)
    renderScreen()
    await screen.findByText('Revisar card')
    fireEvent.click(screen.getByRole('button', { name: 'Mais ações' }))
    fireEvent.click(screen.getByRole('button', { name: 'Excluir' }))
    automationsApi.fetchAutomations.mockResolvedValue([])
    fireEvent.click(within(document.querySelector('dialog')).getByRole('button', { name: 'Excluir' }))
    await waitFor(() => expect(automationsApi.deleteAutomation).toHaveBeenCalledWith(7))
    await screen.findByText('Você ainda não criou nenhuma automação.')
  })

  describe('the counters of the runs', () => {
    const warned = (id) => run({ id, status: 'succeeded_with_warnings', ended_at: 1765300500 })
    const failed = (id, endedAt = 1765300500) => run({ id, status: 'failed', failure_kind: 'timeout', ended_at: endedAt })
    // The server: every read answers the same runs, cut by the tab it asks for.
    const serve = (runs, summary = {}) => automationsApi.fetchRuns.mockImplementation(async ({ view }) => ({
      runs: view ? runs.filter((item) => viewOf(item) === view) : runs,
      next_before: null,
      next_before_id: null,
      summary: { attention: runs.filter((item) => viewOf(item) === 'attention').length, attention_capped: false, active: 0, ...summary },
    }))
    const RUNS = { tab: 'runs', automationId: null }

    it('opening the tab does not lower what waits for a decision; deciding does', async () => {
      serve([warned('r1')])
      renderScreen(RUNS, '?view=attention')
      const choice = await screen.findByRole('button', { name: /^Marcar como concluída/ })
      expect(screen.getByRole('tab', { name: 'Execuções, 1 pede atenção' })).toBeTruthy()
      automationsApi.triageRun.mockImplementation(async (id, outcome) => {
        const triaged = { ...warned(id), triage: outcome, triaged_at: 1765300900 }
        serve([triaged])
        return triaged
      })
      fireEvent.click(choice)
      await waitFor(() => expect(screen.getByRole('tab', { name: 'Execuções' })).toBeTruthy())
      expect(automationsApi.triageRun).toHaveBeenCalledTimes(1)
      expect(automationsApi.triageRun).toHaveBeenCalledWith('r1', 'done')
      fireEvent.click(screen.getByRole('radio', { name: 'Concluídas' }))
      expect(await screen.findByText('Marcada por você como concluída')).toBeTruthy()
    })

    it('the failures not seen on this device count apart, and showing "Erros" clears them', async () => {
      serve([warned('w'), failed('f1'), failed('f2')])
      const first = renderScreen()
      await screen.findByRole('tab', { name: 'Execuções, 1 pede atenção, 2 erros não vistos' })
      first.unmount()
      const second = renderScreen(RUNS)
      await screen.findByRole('radio', { name: 'Erros, 2 não vistas' })
      expect(window.localStorage.getItem('tasknexus.v3.automations.runsSeenAt')).toBeNull()
      fireEvent.click(screen.getByRole('radio', { name: 'Erros, 2 não vistas' }))
      await screen.findByRole('radio', { name: 'Erros' })
      expect(screen.getByRole('tab', { name: 'Execuções, 1 pede atenção' })).toBeTruthy()
      expect(window.localStorage.getItem('tasknexus.v3.automations.runsSeenAt')).toBe('1765300500')
      second.unmount()
      serve([failed('f1'), failed('f3', 1765300999)])
      renderScreen()
      await screen.findByRole('tab', { name: 'Execuções, 1 erro não visto' })
    })

    it('a failure marked as seen leaves the count, the others stay, also after a new mount', async () => {
      serve([failed('f1'), failed('f2', 1765300999)])
      const first = renderScreen()
      await screen.findByRole('tab', { name: 'Execuções, 2 erros não vistos' })
      act(() => markRunSeen('f1', 1765300500))
      expect(screen.getByRole('tab', { name: 'Execuções, 1 erro não visto' })).toBeTruthy()
      first.unmount()
      renderScreen()
      await screen.findByRole('tab', { name: 'Execuções, 1 erro não visto' })
    })

    it('the island stops reporting a failure once it is marked as seen', async () => {
      serve([failed('f1')])
      const reports = []
      render(<IslandProvider value={(report) => reports.push(report)}><AutomationsScreen route={{ tab: 'list', automationId: null }} navigate={vi.fn()} /></IslandProvider>)
      await waitFor(() => expect(reports.at(-1)?.message).toBe('1 execução com erro ainda não vista.'))
      act(() => markRunSeen('f1', 1765300500))
      expect(reports.at(-1)).toMatchObject({ state: 'idle', actions: [] })
    })

    it('says "200+" when the server stopped counting', async () => {
      serve([warned('w')], { attention: 200, attention_capped: true })
      renderScreen()
      expect((await screen.findByRole('tab', { name: 'Execuções, 200+ pedem atenção' })).textContent).toBe('Execuções200+')
    })

    it.each([
      ['what waits for a decision', [warned('w'), failed('f')], '1 execução pede sua atenção.', '/automations/runs?view=attention'],
      ['the errors not seen', [failed('f'), run({ id: 'q', status: 'waiting_retry' })], '1 execução com erro ainda não vista.', '/automations/runs?view=errors'],
      ['the ones that wait', [run({ id: 'q', status: 'waiting_retry' })], '1 execução esperando para tentar de novo.', '/automations/runs?view=active&status=waiting_retry'],
    ])('the island leads to %s first', async (_label, runs, message, path) => {
      serve(runs)
      const reports = []
      const navigate = vi.fn()
      render(<IslandProvider value={(report) => reports.push(report)}><AutomationsScreen route={{ tab: 'list', automationId: null }} navigate={navigate} /></IslandProvider>)
      await waitFor(() => expect(reports.at(-1)?.message).toBe(message))
      // failures and requests of the runs already warn through the AttentionProvider
      expect(reports.at(-1)).not.toHaveProperty('bubble')
      expect(reports.at(-1)).not.toHaveProperty('announce')
      reports.at(-1).actions[0].onClick()
      expect(navigate).toHaveBeenCalledWith(path)
    })
  })

  it('marks the run of the address in the list of runs', async () => {
    const runs = [run({ id: 'r9' }), run({ id: 'r8' })]
    automationsApi.fetchRuns.mockResolvedValue({ runs, next_before: null })
    automationsApi.fetchRun.mockResolvedValue(runs[0])
    renderScreen({ tab: 'runs', automationId: null }, '?run=r9')
    await waitFor(() => expect(document.querySelector('[data-run-id="r9"]')?.getAttribute('aria-current')).toBe('true'))
    expect(document.querySelector('[data-run-id="r8"]').getAttribute('aria-current')).toBeNull()
  })

  it('the tab "Fila de atividade" is the monitor of the runs, with the run of the address marked (phase F)', async () => {
    monitorApi.fetchGrids.mockResolvedValue(gridListOf(gridOf([])))
    monitorApi.fetchActivity.mockResolvedValue({ rows: [
      { kind: 'run', id: 'r9', title: 'Revisar · #132', status: 'running', origin: 'automation', agent_kind: 'claude', panel: 'chat', refs: { run_id: 'r9' }, started_at: 1 },
    ] })
    renderScreen({ tab: 'activity', automationId: null }, '?run=r9')
    expect(await screen.findByRole('checkbox', { name: 'Selecionar Revisar · #132' })).toHaveProperty('checked', true)
    expect(monitorApi.fetchActivity).toHaveBeenCalledWith({ source: 'automations', workspaceKey: null })
    expect(monitorApi.fetchGrids).toHaveBeenCalledWith({ source: 'automations', workspaceKey: null })
    expect(screen.getByRole('button', { name: 'Fixar (1)' })).toBeTruthy()
  })

  it('opens "Rodar agora" for a command that needs no card and creates the run', async () => {
    automationsApi.fetchAutomations.mockResolvedValue([automation({ command: '/report {{trigger.date}}' })])
    automationsApi.runNow.mockResolvedValue(run({ card_id: null, card: null }))
    renderScreen()
    await screen.findByText('Revisar card')
    fireEvent.click(screen.getByRole('button', { name: 'Rodar agora' }))
    const dialog = document.querySelector('dialog')
    fireEvent.click(within(dialog).getByRole('button', { name: /Rodar agora/ }))
    await waitFor(() => expect(automationsApi.runNow).toHaveBeenCalledWith(7, { params: {} }))
    await waitFor(() => expect(document.querySelector('dialog')).toBeNull())
  })
})

describe('AutomationsScreen: drafts and the saved row (card 412)', () => {
  const draftKey = (id) => `tasknexus.v3.automations.draft.${id}`

  it('deleting an automation drops its draft', async () => {
    window.localStorage.setItem(draftKey(7), JSON.stringify({ baseline: '{}', form: { name: 'x' } }))
    automationsApi.deleteAutomation.mockResolvedValue(null)
    renderScreen()
    await screen.findByText('Revisar card')
    fireEvent.click(screen.getByRole('button', { name: 'Mais ações' }))
    fireEvent.click(screen.getByRole('button', { name: 'Excluir' }))
    fireEvent.click(within(document.querySelector('dialog')).getByRole('button', { name: 'Excluir' }))
    await waitFor(() => expect(automationsApi.deleteAutomation).toHaveBeenCalledWith(7))
    await waitFor(() => expect(window.localStorage.getItem(draftKey(7))).toBeNull())
  })

  it('drops the drafts of automations that no longer exist once the list is known, and keeps the others', async () => {
    for (const id of [7, 99, 'new']) window.localStorage.setItem(draftKey(id), JSON.stringify({ baseline: '{}', form: {} }))
    window.localStorage.setItem('tasknexus.other', '1')
    renderScreen()
    await screen.findByText('Revisar card')
    await waitFor(() => expect(window.localStorage.getItem(draftKey(99))).toBeNull())
    expect(window.localStorage.getItem(draftKey(7))).not.toBeNull()
    expect(window.localStorage.getItem(draftKey('new'))).not.toBeNull()
    expect(window.localStorage.getItem('tasknexus.other')).toBe('1')
  })

  it('back on the list after a save, the saved row is marked and focused', async () => {
    automationsApi.updateAutomation.mockResolvedValue(automation({ name: 'Renamed' }))
    const { navigate, rerender } = renderScreen({ tab: 'editor', automationId: 7 })
    await screen.findByRole('heading', { level: 1, name: 'Revisar card' })
    fireEvent.change(screen.getByLabelText('Nome da automação'), { target: { value: 'Renamed' } })
    automationsApi.fetchAutomations.mockResolvedValue([automation({ name: 'Renamed' })])
    fireEvent.click(screen.getByRole('button', { name: 'Salvar' }))
    await waitFor(() => expect(navigate).toHaveBeenCalledWith('/automations'))
    rerender(<AutomationsScreen route={{ tab: 'list', automationId: null }} navigate={navigate} search="" />)
    const open = await screen.findByRole('button', { name: 'Editar Renamed' })
    expect(open.closest('li').className).toMatch(/v3-auto-row--saved/)
    await waitFor(() => expect(document.activeElement).toBe(open))
    rerender(<AutomationsScreen route={{ tab: 'runs', automationId: null }} navigate={navigate} search="" />)
    rerender(<AutomationsScreen route={{ tab: 'list', automationId: null }} navigate={navigate} search="" />)
    expect((await screen.findByRole('button', { name: 'Editar Renamed' })).closest('li').className).not.toMatch(/v3-auto-row--saved/)
  })
})
