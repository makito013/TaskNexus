import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { act, render, screen, fireEvent, cleanup, waitFor, within } from '@testing-library/react'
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
const toast = { push: vi.fn(), dismiss: vi.fn() }
const { api } = await import('../../../../services/api.js')
const { BOARD_COLUMNS, CAPABILITIES, automation, eventAutomation, scheduleAutomation, SCHEDULE_INFO, SCHEDULE_PREVIEW } = await import('./automationsFixtures.js')

installDialogElementStub()

// codex and the terminal are available here, to prove the editor filters by capability (the real answer says they are not yet).
const OPEN_CAPABILITIES = { ...CAPABILITIES, agents: CAPABILITIES.agents.map((agent) => ({ ...agent, available: true })) }

beforeEach(() => {
  window.localStorage.clear()
  for (const fn of Object.values(automationsApi)) fn.mockReset()
  toast.push.mockReset()
  api.fetchBoardColumns.mockReset()
  api.fetchBoardColumns.mockResolvedValue(BOARD_COLUMNS)
  automationsApi.fetchCapabilities.mockResolvedValue(OPEN_CAPABILITIES)
  automationsApi.getScheduleInfo.mockResolvedValue(SCHEDULE_INFO)
  automationsApi.schedulePreview.mockResolvedValue(SCHEDULE_PREVIEW)
  automationsApi.fetchAutomations.mockResolvedValue([automation()])
  automationsApi.fetchRuns.mockResolvedValue({ runs: [], next_before: null })
  automationsApi.fetchCommands.mockResolvedValue([{ name: 'review', description: 'Reviews' }])
  automationsApi.previewCommand.mockResolvedValue({ mode: 'inline_data', text: 'rendered', env: null, problems: [] })
})
afterEach(() => cleanup())

function renderEditor(automationId = null) {
  const navigate = vi.fn()
  render(
    <ToastContext.Provider value={toast}>
      <AutomationsScreen route={{ tab: 'editor', automationId }} navigate={navigate} search="" />
    </ToastContext.Provider>,
  )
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

  it('shows the problems and writes nothing when the form is incomplete (the project only with a fixed project)', async () => {
    renderEditor()
    await screen.findByRole('heading', { level: 1, name: 'Nova automação' })
    fireEvent.click(screen.getByRole('button', { name: 'Salvar' }))
    const list = await screen.findByRole('status', { name: 'Problemas' })
    expect(list.textContent).toMatch(/Dê um nome/)
    // Lot 3.5 (C19.2): a new automation opens in the card's folder, so it needs no project.
    expect(list.textContent).not.toMatch(/Escolha a pasta/)
    fireEvent.click(gap('Pasta'))
    fireEvent.click(screen.getByRole('radio', { name: /Sempre a pasta escolhida/ }))
    await waitFor(() => expect(screen.getByRole('status', { name: 'Problemas' }).textContent).toMatch(/Escolha a pasta/))
    expect(automationsApi.createAutomation).not.toHaveBeenCalled()
  })

  it('saves a complete Claude automation with the shape the server expects', async () => {
    automationsApi.createAutomation.mockResolvedValue(automation({ id: 8, name: 'Nova' }))
    const { navigate } = renderEditor()
    await screen.findByRole('heading', { level: 1, name: 'Nova automação' })
    fireEvent.change(screen.getByLabelText('Nome da automação'), { target: { value: 'Nova' } })
    fireEvent.change(screen.getByLabelText(/O que o agente executa/), { target: { value: 'do it' } })
    fireEvent.click(gap('Pasta'))
    fireEvent.click(screen.getByRole('radio', { name: /Sempre a pasta escolhida/ }))
    fireEvent.change(screen.getByRole('combobox', { name: 'Pasta' }), { target: { value: 'tasknexus' } })
    fireEvent.click(gap('Permissões'))
    fireEvent.click(screen.getByRole('checkbox', { name: /Read/ }))
    fireEvent.click(screen.getByRole('button', { name: 'Salvar' }))
    await waitFor(() => expect(automationsApi.createAutomation).toHaveBeenCalledTimes(1))
    expect(automationsApi.createAutomation.mock.calls[0][0]).toMatchObject({
      name: 'Nova', command: 'do it', agent_id: 'claude-main', folder_ref: 'tasknexus', use_card_folder: false, permission_mode: 'tool_list',
      allowed_tools: ['Read'], max_duration_seconds: null, trigger_type: 'manual', product: 'board',
    })
    await waitFor(() => expect(navigate).toHaveBeenCalledWith('/automations'))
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

  it('asks before leaving with unsaved changes', async () => {
    const { navigate } = renderEditor(7)
    await screen.findByRole('heading', { level: 1, name: 'Revisar card' })
    fireEvent.change(screen.getByLabelText('Nome da automação'), { target: { value: 'Changed' } })
    fireEvent.click(screen.getByRole('button', { name: '← Automações' }))
    expect(navigate).not.toHaveBeenCalled()
    fireEvent.click(within(document.querySelector('dialog')).getByRole('button', { name: 'Descartar' }))
    expect(navigate).toHaveBeenCalledWith('/automations')
  })

  it('keeps a draft when leaving and restores it on reopen without touching the saved automation', async () => {
    const first = renderEditor(7)
    await screen.findByRole('heading', { level: 1, name: 'Revisar card' })
    fireEvent.change(screen.getByLabelText('Nome da automação'), { target: { value: 'Draft name' } })
    fireEvent.click(screen.getByRole('button', { name: '← Automações' }))
    fireEvent.click(within(document.querySelector('dialog')).getByRole('button', { name: 'Sair e guardar rascunho' }))
    expect(first.navigate).toHaveBeenCalledWith('/automations')
    expect(automationsApi.updateAutomation).not.toHaveBeenCalled()
    cleanup()
    renderEditor(7)
    await screen.findByRole('heading', { level: 1, name: 'Revisar card' })
    expect(screen.getByLabelText('Nome da automação').value).toBe('Draft name')
    expect(screen.getByText(/Rascunho recuperado/)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Descartar rascunho' }))
    expect(screen.getByLabelText('Nome da automação').value).toBe('Revisar card')
  })

  it('drops a stale draft whose base is not the saved automation anymore', async () => {
    window.localStorage.setItem('tasknexus.v3.automations.draft.7', JSON.stringify({ baseline: '{}', form: { name: 'Old draft' } }))
    renderEditor(7)
    await screen.findByRole('heading', { level: 1, name: 'Revisar card' })
    expect(screen.getByLabelText('Nome da automação').value).toBe('Revisar card')
  })

  it('discarding on leave drops the draft', async () => {
    renderEditor(7)
    await screen.findByRole('heading', { level: 1, name: 'Revisar card' })
    fireEvent.change(screen.getByLabelText('Nome da automação'), { target: { value: 'Gone' } })
    fireEvent.click(screen.getByRole('button', { name: '← Automações' }))
    fireEvent.click(within(document.querySelector('dialog')).getByRole('button', { name: 'Descartar' }))
    cleanup()
    renderEditor(7)
    await screen.findByRole('heading', { level: 1, name: 'Revisar card' })
    expect(screen.getByLabelText('Nome da automação').value).toBe('Revisar card')
  })

  it('saving an existing automation clears the draft and returns to the list', async () => {
    automationsApi.updateAutomation.mockResolvedValue(automation({ name: 'Saved name' }))
    const { navigate } = renderEditor(7)
    await screen.findByRole('heading', { level: 1, name: 'Revisar card' })
    fireEvent.change(screen.getByLabelText('Nome da automação'), { target: { value: 'Saved name' } })
    fireEvent.click(screen.getByRole('button', { name: 'Salvar' }))
    await waitFor(() => expect(navigate).toHaveBeenCalledWith('/automations'))
    expect(Object.keys(window.localStorage).filter((key) => key.includes('draft'))).toEqual([])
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

  describe('phase 2: fires by itself', () => {
    const pickTrigger = (label) => {
      fireEvent.click(gap('Quando'))
      fireEvent.click(screen.getByRole('radio', { name: label }))
    }

    it('offers the triggers the server listed, the events and the five of time', async () => {
      renderEditor()
      await screen.findByRole('heading', { level: 1, name: 'Nova automação' })
      fireEvent.click(gap('Quando'))
      const group = screen.getByRole('radiogroup', { name: 'Quando' })
      expect(within(group).getAllByRole('radio').filter((radio) => !radio.disabled).map((radio) => radio.closest('label').textContent)).toEqual([
        'Eu clicar em “Rodar agora”', 'Um card for criado', 'Um card for movido', 'Um card entrar numa coluna', 'Um card sair de uma coluna',
        'Um campo de um card mudar', 'Uma vez, numa data e hora', 'A cada N minutos, horas ou dias', 'Todo dia, num horário',
        'Toda semana, em dias escolhidos', 'N dias antes do prazo do card',
      ])
      expect(within(group).getByRole('radio', { name: /Todo dia/ }).disabled).toBe(false)
    })

    it('entered column requires a column gap, and starts the automation switched off', async () => {
      renderEditor()
      await screen.findByRole('heading', { level: 1, name: 'Nova automação' })
      pickTrigger('Um card entrar numa coluna')
      expect(gap('Coluna').textContent).toMatch(/escolher/)
      await waitFor(() => expect(document.activeElement).toBe(gap('Coluna')))
      expect(screen.getByRole('switch').getAttribute('aria-checked')).toBe('false')
      expect(screen.getByText(/Desligada\. Ligue para começar a disparar sozinha/)).toBeTruthy()
      fireEvent.change(screen.getByLabelText('Nome da automação'), { target: { value: 'Evento' } })
      fireEvent.change(screen.getByLabelText(/O que o agente executa/), { target: { value: 'do it' } })
      // Lot 3.5: in the card's folder a new event automation has no project (it fires for every project).
      expect(gap('Pasta').textContent).toMatch(/na pasta do card/)
      fireEvent.click(gap('Permissões'))
      fireEvent.click(screen.getByRole('checkbox', { name: /Read/ }))
      fireEvent.click(screen.getByRole('button', { name: 'Salvar' }))
      expect((await screen.findByRole('status', { name: 'Problemas' })).textContent).toMatch(/Escolha a coluna do gatilho/)
      expect(automationsApi.createAutomation).not.toHaveBeenCalled()
      fireEvent.click(gap('Coluna'))
      fireEvent.click(await screen.findByRole('radio', { name: /Review/ }))
      automationsApi.createAutomation.mockResolvedValue(eventAutomation({ id: 12 }))
      fireEvent.click(screen.getByRole('button', { name: 'Salvar' }))
      await waitFor(() => expect(automationsApi.createAutomation).toHaveBeenCalledTimes(1))
      expect(automationsApi.createAutomation.mock.calls[0][0]).toMatchObject({
        trigger_type: 'card_event', trigger_config: { event: 'entered_column', column: 'review' }, enabled: false, retry_max: 6,
        folder_ref: null, use_card_folder: true,
      })
      await waitFor(() => expect(toast.push).toHaveBeenCalled())
      const pushed = toast.push.mock.calls[0][0]
      expect(pushed.text).toBe('Automação salva. Ela está desligada: ligue para começar a disparar.')
      expect(pushed.action.label).toBe('Ligar')
    })

    it('field changed requires a field', async () => {
      renderEditor()
      await screen.findByRole('heading', { level: 1, name: 'Nova automação' })
      pickTrigger('Um campo de um card mudar')
      await waitFor(() => expect(document.activeElement).toBe(gap('Campo')))
      fireEvent.click(gap('Campo'))
      const fields = within(screen.getByRole('radiogroup', { name: 'Campo' })).getAllByRole('radio').map((radio) => radio.closest('label').textContent)
      expect(fields).toEqual(['Título', 'Descrição', 'Tipo', 'Prioridade', 'Prazo', 'Pasta'])
      fireEvent.click(screen.getByRole('radio', { name: 'Prioridade' }))
      expect(gap('Campo').textContent).toMatch(/Prioridade/)
    })

    it('drops the old column without asking when the trigger changes', async () => {
      renderEditor(9)
      automationsApi.fetchAutomations.mockResolvedValue([eventAutomation()])
      cleanup()
      renderEditor(9)
      await screen.findByRole('heading', { level: 1, name: 'Revisar ao entrar em Review' })
      expect(gap('Coluna').textContent).toMatch(/Review/)
      pickTrigger('Um card sair de uma coluna')
      expect(gap('Coluna').textContent).toMatch(/escolher/)
    })

    it('keeps the order of the keyboard along the sentence', async () => {
      renderEditor()
      await screen.findByRole('heading', { level: 1, name: 'Nova automação' })
      pickTrigger('Um card entrar numa coluna')
      const sentence = screen.getByRole('group', { name: 'A regra, em uma frase' })
      const order = [...sentence.querySelectorAll('button')].map((button) => button.getAttribute('aria-label').split(':')[0])
      expect(order).toEqual(['Quando', 'Coluna', 'Produto', 'Agente', 'Pasta', 'Comando', 'Permissões', 'Tempo máximo', 'Ao terminar'])
    })

    it('shows the problem of a deleted trigger column as soon as the editor opens', async () => {
      automationsApi.fetchAutomations.mockResolvedValue([eventAutomation({ trigger_config: { event: 'entered_column', column: 'apagada' }, problems: [{ code: 'column_not_found', field: 'trigger_config.column' }] })])
      renderEditor(9)
      await screen.findByRole('heading', { level: 1, name: 'Revisar ao entrar em Review' })
      expect(screen.getByRole('status', { name: 'Precisa de ajuste' }).textContent).toMatch(/A coluna do gatilho foi apagada/)
      expect(gap('Coluna').textContent).toMatch(/não existe mais/)
    })

    it('blocks a command that uses the previous column on a trigger that does not move a card', async () => {
      automationsApi.fetchAutomations.mockResolvedValue([eventAutomation({ trigger_config: { event: 'created' }, command: 'veio de {{card.previous_column}}' })])
      renderEditor(9)
      await screen.findByRole('heading', { level: 1, name: 'Revisar ao entrar em Review' })
      fireEvent.click(screen.getByRole('button', { name: 'Salvar' }))
      expect((await screen.findByRole('status', { name: 'Problemas' })).textContent).toMatch(/“Coluna anterior” não existe neste gatilho/)
      expect(automationsApi.updateAutomation).not.toHaveBeenCalled()
      expect(screen.queryByRole('button', { name: /Coluna anterior do card/ })).toBeNull()
      expect(screen.getByText(/só existe quando o gatilho é um movimento/)).toBeTruthy()
    })

    it('puts the refusal of a stored value on the parameter and moves the focus there', async () => {
      const refusal = Object.assign(new Error('x'), { code: 'param_value_required', field: 'params.target', detail: 'x' })
      automationsApi.updateAutomation.mockRejectedValue(refusal)
      automationsApi.fetchAutomations.mockResolvedValue([eventAutomation({ command: 'go {{param.target}}', params: [{ name: 'target', type: 'text', label: 'Destino', value: 'ok' }] })])
      renderEditor(9)
      await screen.findByRole('heading', { level: 1, name: 'Revisar ao entrar em Review' })
      fireEvent.change(screen.getByLabelText('Nome da automação'), { target: { value: 'Outro' } })
      fireEvent.click(screen.getByRole('button', { name: 'Salvar' }))
      await waitFor(() => expect(document.activeElement).toBe(document.getElementById('v3-auto-param-value-target')))
      expect((await screen.findByRole('status', { name: 'Problemas' })).textContent).toMatch(/precisa de um valor guardado/)
    })

    it('keeps "Rodar agora" open for a disabled automation that fires by itself', async () => {
      automationsApi.fetchAutomations.mockResolvedValue([eventAutomation()])
      renderEditor(9)
      await screen.findByRole('heading', { level: 1, name: 'Revisar ao entrar em Review' })
      expect(screen.getByRole('button', { name: 'Rodar agora' }).getAttribute('aria-disabled')).toBeNull()
      expect(screen.getByText('Roda uma vez, mesmo desligada.')).toBeTruthy()
    })

    it('shows the notice about the card tools for the codex', async () => {
      renderEditor(7)
      await screen.findByRole('heading', { level: 1, name: 'Revisar card' })
      expect(screen.queryByText(/ferramentas de card do Escritório não funcionam/)).toBeNull()
      fireEvent.click(gap('Agente'))
      fireEvent.click(screen.getByRole('radio', { name: /^codex/i }))
      fireEvent.click(screen.getByRole('button', { name: 'Trocar mesmo assim' }))
      expect(screen.getAllByText(/ferramentas de card do Escritório não funcionam/).length).toBeGreaterThan(0)
    })

    it('opens an automation of the phase 1 with zero extra attempts and explains the terminal', async () => {
      renderEditor(7)
      await screen.findByRole('heading', { level: 1, name: 'Revisar card' })
      expect(screen.getByLabelText('Tentativas extras').value).toBe('0')
      expect(screen.getByText(/Não tenta de novo/)).toBeTruthy()
    })

    it('shows the range of the server when the extra attempts are out of it', async () => {
      renderEditor(7)
      await screen.findByRole('heading', { level: 1, name: 'Revisar card' })
      fireEvent.change(screen.getByLabelText('Tentativas extras'), { target: { value: '30' } })
      fireEvent.click(screen.getByRole('button', { name: 'Salvar' }))
      await waitFor(() => expect(screen.getByLabelText('Tentativas extras').getAttribute('aria-invalid')).toBe('true'))
      expect(screen.getAllByText('De 0 a 20.').length).toBeGreaterThan(0)
    })
  })
})

describe('AutomationEditor: card moves (card 465)', () => {
  it.each([
    ['on_start.move_to_column', 'v3-auto-f-onstart-move', { on_start: { move_to_column: 'gone' } }],
    ['on_finish.move_by_questions.open', 'v3-auto-f-onfinish-open', { on_finish: { move_by_questions: { open: 'gone' } } }],
    ['on_finish.move_by_questions.none', 'v3-auto-f-onfinish-none', { on_finish: { move_by_questions: { none: 'gone' } } }],
    ['on_finish.move_on_failure', 'v3-auto-f-onfinish-failure', { on_finish: { move_on_failure: 'gone' } }],
  ])('opens the deleted column of %s on its own control', async (field, id, config) => {
    automationsApi.fetchAutomations.mockResolvedValue([eventAutomation({ ...config, problems: [{ code: 'column_not_found', field }] })])
    renderEditor(9)
    const list = await screen.findByRole('status', { name: 'Precisa de ajuste' })
    expect(list.textContent).toMatch(/foi apagada\. Escolha outra\./)
    fireEvent.click(within(list).getByRole('button'))
    expect(document.activeElement.id).toBe(id)
  })

  it('summarises the moves at the top and keeps the sentence in step with them', async () => {
    automationsApi.fetchAutomations.mockResolvedValue([eventAutomation({ on_start: { move_to_column: 'teste' }, on_finish: { move_to_column: 'review' } })])
    renderEditor(9)
    const summary = await screen.findByRole('region', { name: 'Resumo do card' })
    await waitFor(() => expect(summary.textContent).toMatch(/Ao começar, a automação move o card para Teste\./))
    expect(summary.textContent).toMatch(/haja pergunta ou não, o card vai para Review\./)
    expect(gap('Ao iniciar').textContent).toBe('para Teste')
    expect(gap('Ao terminar').textContent).toBe('mover o card para Review')
  })
})

describe('AutomationEditor: limit of simultaneous runs (card 441)', () => {
  const field = () => screen.getByLabelText('Máximo ao mesmo tempo')
  const save = () => fireEvent.click(screen.getByRole('button', { name: 'Salvar' }))

  async function openWith(max_concurrent_runs) {
    automationsApi.fetchAutomations.mockResolvedValue([automation({ max_concurrent_runs })])
    automationsApi.updateAutomation.mockResolvedValue(automation())
    renderEditor(7)
    await screen.findByRole('heading', { level: 1, name: 'Revisar card' })
  }

  it('loads the stored limit and saves the new one', async () => {
    await openWith(2)
    expect(field().value).toBe('2')
    fireEvent.change(field(), { target: { value: '1' } })
    save()
    await waitFor(() => expect(automationsApi.updateAutomation).toHaveBeenCalled())
    expect(automationsApi.updateAutomation.mock.calls[0][1].max_concurrent_runs).toBe(1)
  })

  it('sends null when the field is cleared', async () => {
    await openWith(2)
    fireEvent.change(field(), { target: { value: '' } })
    save()
    await waitFor(() => expect(automationsApi.updateAutomation).toHaveBeenCalled())
    expect(automationsApi.updateAutomation.mock.calls[0][1].max_concurrent_runs).toBeNull()
  })

  it('explains a stored limit above the ceiling and does not save it', async () => {
    await openWith(5)
    expect(screen.getByText(/O teto do servidor hoje é 3/)).toBeTruthy()
    fireEvent.change(screen.getByLabelText('Nome da automação'), { target: { value: 'Other name' } })
    save()
    expect(await screen.findAllByText('Use de 1 a 3, o teto do servidor, ou deixe vazio.')).not.toHaveLength(0)
    expect(automationsApi.updateAutomation).not.toHaveBeenCalled()
  })
})

describe('AutomationEditor: save and leave (card 412)', () => {
  const nameField = () => screen.getByLabelText('Nome da automação')
  const rename = (value) => fireEvent.change(nameField(), { target: { value } })
  const draftOf = (id) => JSON.parse(window.localStorage.getItem(`tasknexus.v3.automations.draft.${id}`) ?? 'null')
  const deferred = () => {
    let resolve
    const promise = new Promise((done) => { resolve = done })
    return { promise, resolve }
  }

  function renderGuarded(automationId) {
    const navigate = vi.fn()
    let guard = null
    const unregister = vi.fn()
    const registerLeaveGuard = vi.fn((next) => {
      guard = next
      return unregister
    })
    const view = render(
      <ToastContext.Provider value={toast}>
        <AutomationsScreen route={{ tab: 'editor', automationId }} navigate={navigate} search="" registerLeaveGuard={registerLeaveGuard} />
      </ToastContext.Provider>,
    )
    return { navigate, unregister, guard: () => guard, ...view }
  }

  it('saving with no change writes nothing and goes back with "Nada a salvar."', async () => {
    const { navigate } = renderEditor(7)
    await screen.findByRole('heading', { level: 1, name: 'Revisar card' })
    fireEvent.click(screen.getByRole('button', { name: 'Salvar' }))
    await waitFor(() => expect(navigate).toHaveBeenCalledWith('/automations'))
    expect(automationsApi.updateAutomation).not.toHaveBeenCalled()
    expect(toast.push).toHaveBeenCalledWith(expect.objectContaining({ text: 'Nada a salvar.' }))
  })

  it('saving with no change still writes when the saved automation has an open problem', async () => {
    const stored = eventAutomation({ problems: [{ code: 'schedule_overdue', field: 'trigger_config' }] })
    automationsApi.fetchAutomations.mockResolvedValue([stored])
    automationsApi.updateAutomation.mockResolvedValue(eventAutomation())
    renderEditor(9)
    await screen.findByRole('heading', { level: 1, name: 'Revisar ao entrar em Review' })
    fireEvent.click(screen.getByRole('button', { name: 'Salvar' }))
    await waitFor(() => expect(automationsApi.updateAutomation).toHaveBeenCalledTimes(1))
  })

  it('offers "Rodar agora" in the saved toast when there is no "Ligar" and the automation can run', async () => {
    automationsApi.updateAutomation.mockResolvedValue(automation({ name: 'Renamed' }))
    renderEditor(7)
    await screen.findByRole('heading', { level: 1, name: 'Revisar card' })
    rename('Renamed')
    fireEvent.click(screen.getByRole('button', { name: 'Salvar' }))
    await waitFor(() => expect(toast.push).toHaveBeenCalled())
    expect(toast.push.mock.calls.at(-1)[0]).toMatchObject({ text: 'Automação salva.', action: { label: 'Rodar agora' } })
  })

  it('offers no action for a saved manual automation that is switched off', async () => {
    automationsApi.updateAutomation.mockResolvedValue(automation({ name: 'Renamed', enabled: false }))
    renderEditor(7)
    await screen.findByRole('heading', { level: 1, name: 'Revisar card' })
    rename('Renamed')
    fireEvent.click(screen.getByRole('button', { name: 'Salvar' }))
    await waitFor(() => expect(toast.push).toHaveBeenCalled())
    expect(toast.push.mock.calls.at(-1)[0].action).toBeNull()
  })

  it('writes the pending draft at once when the editor unmounts, before the autosave delay', async () => {
    renderEditor(7)
    await screen.findByRole('heading', { level: 1, name: 'Revisar card' })
    rename('Unmounted')
    expect(draftOf(7)).toBeNull()
    cleanup()
    expect(draftOf(7).form.name).toBe('Unmounted')
  })

  it('writes the pending draft at once when the tab is hidden or the page goes away', async () => {
    renderEditor(7)
    await screen.findByRole('heading', { level: 1, name: 'Revisar card' })
    rename('Hidden')
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' })
    try {
      document.dispatchEvent(new Event('visibilitychange'))
    } finally {
      delete document.visibilityState
    }
    expect(draftOf(7).form.name).toBe('Hidden')
    rename('Page hidden')
    window.dispatchEvent(new Event('pagehide'))
    expect(draftOf(7).form.name).toBe('Page hidden')
  })

  it('continues a new automation from its draft, and "Começar do zero" drops it', async () => {
    renderEditor()
    await screen.findByRole('heading', { level: 1, name: 'Nova automação' })
    rename('Started')
    cleanup()
    renderEditor()
    await screen.findByRole('heading', { level: 1, name: 'Nova automação' })
    expect(nameField().value).toBe('Started')
    expect(screen.getByText(/Continuando a automação que você começou\./)).toBeTruthy()
    expect(screen.queryByText(/Rascunho recuperado/)).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Começar do zero' }))
    expect(nameField().value).toBe('')
    expect(draftOf('new')).toBeNull()
  })

  it('tells that a new automation was not created yet when leaving it', async () => {
    renderEditor()
    await screen.findByRole('heading', { level: 1, name: 'Nova automação' })
    rename('Started')
    fireEvent.click(screen.getByRole('button', { name: '← Automações' }))
    expect(within(document.querySelector('dialog')).getByText(/Esta automação ainda não foi criada\./)).toBeTruthy()
  })

  it('a save that ends after the person left does not navigate, and the saved draft does not come back', async () => {
    const answer = deferred()
    automationsApi.updateAutomation.mockReturnValue(answer.promise)
    const { navigate } = renderEditor(7)
    await screen.findByRole('heading', { level: 1, name: 'Revisar card' })
    rename('Saving')
    fireEvent.click(screen.getByRole('button', { name: 'Salvar' }))
    fireEvent.click(screen.getByRole('button', { name: '← Automações' }))
    fireEvent.click(within(document.querySelector('dialog')).getByRole('button', { name: 'Sair e guardar o que digitei depois' }))
    expect(navigate).toHaveBeenCalledTimes(1)
    expect(draftOf(7).form.name).toBe('Saving')
    answer.resolve(automation({ name: 'Saving' }))
    await waitFor(() => expect(toast.push).toHaveBeenCalledWith(expect.objectContaining({ text: 'Automação salva.' })))
    expect(navigate).toHaveBeenCalledTimes(1)
    expect(draftOf(7)).toBeNull()
  })

  it('leaving while a save is in flight says the sent data will be saved, and leaving out what was typed after does not abort it', async () => {
    const answer = deferred()
    automationsApi.updateAutomation.mockReturnValue(answer.promise)
    const { navigate } = renderEditor(7)
    await screen.findByRole('heading', { level: 1, name: 'Revisar card' })
    rename('Sent')
    fireEvent.click(screen.getByRole('button', { name: 'Salvar' }))
    rename('Sent and typed after')
    fireEvent.click(screen.getByRole('button', { name: '← Automações' }))
    const dialog = within(document.querySelector('dialog'))
    expect(dialog.getByText('Sair enquanto salva?')).toBeTruthy()
    expect(dialog.getByText(/O que você já enviou está sendo salvo e vai ficar salvo\./)).toBeTruthy()
    expect(dialog.getByText(/só para o que você digitou depois de clicar em Salvar/)).toBeTruthy()
    expect(dialog.queryByText(/A automação salva continua como está/)).toBeNull()
    expect(dialog.queryByRole('button', { name: 'Descartar' })).toBeNull()
    expect(dialog.getByRole('button', { name: 'Sair e guardar o que digitei depois' })).toBeTruthy()
    fireEvent.click(dialog.getByRole('button', { name: 'Sair sem o que digitei depois' }))
    expect(navigate).toHaveBeenCalledTimes(1)
    answer.resolve(automation({ name: 'Sent' }))
    await waitFor(() => expect(toast.push).toHaveBeenCalledWith(expect.objectContaining({ text: 'Automação salva.' })))
    expect(automationsApi.updateAutomation).toHaveBeenCalledTimes(1)
    expect(automationsApi.updateAutomation.mock.calls[0][1]).toMatchObject({ name: 'Sent' })
    expect(navigate).toHaveBeenCalledTimes(1)
    expect(draftOf(7)).toBeNull()
  })

  it('a restored draft never confirms "Aprovar tudo": the confirmation comes from the saved form and is never sent from a draft', async () => {
    renderEditor(7)
    await screen.findByRole('heading', { level: 1, name: 'Revisar card' })
    rename('From a draft')
    cleanup()
    // A draft that claims the full access was confirmed (an old build, another tab or a hand edit of the storage).
    const stored = draftOf(7)
    window.localStorage.setItem('tasknexus.v3.automations.draft.7', JSON.stringify({
      ...stored, form: { ...stored.form, permissionMode: 'approve_all', allowedTools: [], approveAllConfirmed: true },
    }))
    automationsApi.updateAutomation.mockResolvedValue(automation({ name: 'From a draft' }))
    renderEditor(7)
    await screen.findByRole('heading', { level: 1, name: 'Revisar card' })
    expect(nameField().value).toBe('From a draft')
    expect(screen.getByRole('radio', { name: /Aprovar tudo/ }).checked).toBe(true)
    fireEvent.click(screen.getByRole('button', { name: 'Salvar' }))
    expect((await screen.findByRole('status', { name: 'Problemas' })).textContent).toMatch(/Confirme o Aprovar tudo/)
    expect(automationsApi.updateAutomation).not.toHaveBeenCalled()
  })

  it('text typed while saving is kept as a draft over the new saved version, and the editor stays', async () => {
    const answer = deferred()
    automationsApi.updateAutomation.mockReturnValue(answer.promise)
    const { navigate } = renderEditor(7)
    await screen.findByRole('heading', { level: 1, name: 'Revisar card' })
    rename('Sent')
    fireEvent.click(screen.getByRole('button', { name: 'Salvar' }))
    rename('Sent and more')
    answer.resolve(automation({ name: 'Sent' }))
    await waitFor(() => expect(toast.push).toHaveBeenCalled())
    expect(navigate).not.toHaveBeenCalled()
    expect(nameField().value).toBe('Sent and more')
    expect(draftOf(7).form.name).toBe('Sent and more')
    expect(JSON.parse(draftOf(7).baseline).name).toBe('Sent')
  })

  it('registers a leave guard with the shell that asks only with changes and goes where the person asked', async () => {
    const { navigate, unregister, guard } = renderGuarded(7)
    await screen.findByRole('heading', { level: 1, name: 'Revisar card' })
    expect(guard().shouldAsk()).toBe(false)
    rename('Changed')
    expect(guard().shouldAsk()).toBe(true)
    const proceed = vi.fn()
    act(() => guard().ask(proceed))
    act(() => guard().ask(proceed))
    expect(document.querySelectorAll('dialog')).toHaveLength(1)
    fireEvent.click(within(document.querySelector('dialog')).getByRole('button', { name: 'Continuar editando' }))
    expect(proceed).not.toHaveBeenCalled()
    act(() => guard().ask(proceed))
    fireEvent.click(within(document.querySelector('dialog')).getByRole('button', { name: 'Sair e guardar rascunho' }))
    expect(proceed).toHaveBeenCalledTimes(1)
    expect(navigate).not.toHaveBeenCalled()
    expect(guard().shouldAsk()).toBe(false)
    expect(draftOf(7).form.name).toBe('Changed')
    cleanup()
    expect(unregister).toHaveBeenCalled()
  })

  it('discarding on leave never writes the draft back, not even on unmount', async () => {
    const { guard } = renderGuarded(7)
    await screen.findByRole('heading', { level: 1, name: 'Revisar card' })
    rename('Thrown away')
    act(() => guard().ask(vi.fn()))
    fireEvent.click(within(document.querySelector('dialog')).getByRole('button', { name: 'Descartar' }))
    cleanup()
    expect(draftOf(7)).toBeNull()
  })
})

describe('AutomationEditor: the copy of an automation (card 410)', () => {
  const source = (extra = {}) => automation({ model: 'haiku', ...extra })
  const nameField = () => screen.getByLabelText('Nome da automação')
  const rename = (value) => fireEvent.change(nameField(), { target: { value } })
  const draftOf = (id) => JSON.parse(window.localStorage.getItem(`tasknexus.v3.automations.draft.${id}`) ?? 'null')
  const draftKeys = () => Object.keys(window.localStorage).filter((key) => key.includes('draft'))
  const dialog = () => document.querySelector('dialog')
  const back = () => fireEvent.click(screen.getByRole('button', { name: '← Automações' }))
  const save = () => fireEvent.click(screen.getByRole('button', { name: 'Salvar' }))
  const notice = () => screen.getByRole('note', { name: 'Cópia de automação' })
  const tree = (cloneFromId, navigate) => (
    <ToastContext.Provider value={toast}>
      <AutomationsScreen route={{ tab: 'editor', automationId: null, cloneFromId }} navigate={navigate} search="" />
    </ToastContext.Provider>
  )
  function renderClone(cloneFromId = 7) {
    const navigate = vi.fn()
    const view = render(tree(cloneFromId, navigate))
    return { navigate, open: (id) => view.rerender(tree(id, navigate)) }
  }
  const opened = async (name = 'Cópia de Revisar card') => {
    await screen.findByRole('heading', { level: 1, name: 'Nova automação' })
    await waitFor(() => expect(nameField().value).toBe(name))
  }
  const rereadList = async (list) => {
    automationsApi.fetchAutomations.mockResolvedValue(list)
    const reads = automationsApi.fetchAutomations.mock.calls.length
    await act(async () => { document.dispatchEvent(new Event('visibilitychange')) })
    expect(automationsApi.fetchAutomations.mock.calls.length).toBeGreaterThan(reads)
  }

  beforeEach(() => {
    automationsApi.fetchAutomations.mockResolvedValue([source()])
    automationsApi.createAutomation.mockResolvedValue(automation({ id: 8, name: 'Cópia de Revisar card' }))
  })

  it('opens "Nova automação" filled with the source, focused on the title, with nothing written', async () => {
    renderClone()
    await opened()
    expect(screen.getByLabelText(/O que o agente executa/).value).toBe('/review {{card.id}}')
    expect(screen.getByLabelText('Modelo').value).toBe('haiku')
    expect(screen.getByLabelText('Tempo máximo (minutos)').value).toBe('120')
    expect(document.activeElement).toBe(screen.getByRole('heading', { level: 1 }))
    expect(notice().textContent).toBe('Cópia de “Revisar card”. Nada é criado até você clicar em Salvar, e a original não muda.')
    expect(screen.getByRole('button', { name: 'Rodar agora' }).getAttribute('aria-disabled')).toBe('true')
    expect(screen.getByText('Salve para rodar')).toBeTruthy()
    expect(automationsApi.createAutomation).not.toHaveBeenCalled()
  })

  it('saves as a new automation and never updates the source', async () => {
    const { navigate } = renderClone()
    await opened()
    save()
    await waitFor(() => expect(navigate).toHaveBeenCalledWith('/automations'))
    expect(automationsApi.createAutomation).toHaveBeenCalledTimes(1)
    expect(automationsApi.createAutomation.mock.calls[0][0]).toMatchObject({
      name: 'Cópia de Revisar card', command: '/review {{card.id}}', model: 'haiku', allowed_tools: ['Read'], enabled: true,
    })
    expect(automationsApi.updateAutomation).not.toHaveBeenCalled()
    expect(draftKeys()).toEqual([])
    expect(screen.queryByRole('note', { name: 'Cópia de automação' })).toBeNull()
  })

  it('leaves without asking when nothing was changed, keeping the draft of "Nova automação"', async () => {
    const kept = JSON.stringify({ baseline: 'x', form: { name: 'Half written' } })
    window.localStorage.setItem('tasknexus.v3.automations.draft.new', kept)
    const { navigate } = renderClone()
    await opened()
    back()
    expect(dialog()).toBeNull()
    expect(navigate).toHaveBeenCalledWith('/automations')
    cleanup()
    expect(window.localStorage.getItem('tasknexus.v3.automations.draft.new')).toBe(kept)
    expect(draftKeys()).toEqual(['tasknexus.v3.automations.draft.new'])
  })

  it('keeps its own draft, survives a list reread and can go back to the untouched copy', async () => {
    renderClone()
    await opened()
    rename('My copy')
    back()
    expect(dialog().textContent).toContain('Esta cópia ainda não foi criada. Se guardar o rascunho, ele volta quando você clonar a mesma automação de novo.')
    fireEvent.click(within(dialog()).getByRole('button', { name: 'Sair e guardar rascunho' }))
    expect(draftOf('clone:7').form.name).toBe('My copy')
    expect(draftOf('new')).toBeNull()
    expect(draftOf(7)).toBeNull()
    cleanup()
    renderClone()
    await opened('My copy')
    await rereadList([source()])
    expect(draftOf('clone:7').form.name).toBe('My copy')
    expect(screen.getByText(/Continuando a cópia que você começou\./)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Voltar à cópia sem mudanças' }))
    expect(nameField().value).toBe('Cópia de Revisar card')
    expect(draftOf('clone:7')).toBeNull()
  })

  it('keeps the form when the source disappears, and still creates a new automation', async () => {
    renderClone()
    await opened()
    rename('My copy')
    await rereadList([])
    expect(nameField().value).toBe('My copy')
    expect(screen.queryByText('A automação que você quis clonar não existe mais.')).toBeNull()
    save()
    await waitFor(() => expect(automationsApi.createAutomation).toHaveBeenCalledTimes(1))
    expect(automationsApi.updateAutomation).not.toHaveBeenCalled()
  })

  it('drops the draft of a copy once its source no longer exists', async () => {
    window.localStorage.setItem('tasknexus.v3.automations.draft.clone:99', '{}')
    window.localStorage.setItem('tasknexus.v3.automations.draft.clone:7', '{"baseline":"x","form":{}}')
    renderClone(99)
    await screen.findByText('A automação que você quis clonar não existe mais.')
    await waitFor(() => expect(draftKeys()).toEqual(['tasknexus.v3.automations.draft.clone:7']))
  })

  it('starts over when the route goes to another copy or to a new automation, with no residue', async () => {
    automationsApi.fetchAutomations.mockResolvedValue([source(), automation({ id: 11, name: 'Outra', command: 'other' })])
    const { open } = renderClone()
    await opened()
    rename('My copy')
    open(11)
    await opened('Cópia de Outra')
    expect(screen.getByLabelText(/O que o agente executa/).value).toBe('other')
    open(null)
    await opened('')
    expect(screen.getByLabelText(/O que o agente executa/).value).toBe('')
    expect(screen.queryByRole('note', { name: 'Cópia de automação' })).toBeNull()
    open(7)
    await opened('My copy')
  })

  it('says the source is gone, with the way back, instead of a blank form', async () => {
    const { navigate } = renderClone(99)
    await screen.findByText('A automação que você quis clonar não existe mais.')
    expect(screen.queryByLabelText('Nome da automação')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Voltar para as automações' }))
    expect(navigate).toHaveBeenCalledWith('/automations')
  })

  it('tells the failure to read the source and retries', async () => {
    automationsApi.fetchAutomations.mockRejectedValueOnce(new Error('down'))
    renderClone()
    await screen.findByText('Não consegui carregar a automação que você quer clonar.')
    fireEvent.click(screen.getByRole('button', { name: 'Tentar de novo' }))
    await opened()
  })

  it.each([
    ['an event', eventAutomation({ enabled: true }), 'A cópia abre desligada para não disparar junto com a original.'],
    ['a schedule', scheduleAutomation('daily', { enabled: true }), 'A cópia abre desligada para não disparar junto com a original.'],
    ['an unknown schedule', scheduleAutomation('daily', { enabled: true, trigger_config: { kind: 'lunar' } }), 'A cópia vai ser criada desligada. Ligue pela lista quando quiser.'],
  ])('creates the copy of %s switched off and says so', async (_, original, sentence) => {
    automationsApi.fetchAutomations.mockResolvedValue([original])
    renderClone(original.id)
    await opened(`Cópia de ${original.name}`)
    expect(notice().textContent).toContain(sentence)
    save()
    await waitFor(() => expect(automationsApi.createAutomation).toHaveBeenCalledTimes(1))
    expect(automationsApi.createAutomation.mock.calls[0][0]).toMatchObject({ enabled: false, trigger_type: original.trigger_type })
  })

  it('asks to confirm "Aprovar tudo" again, and only then saves', async () => {
    automationsApi.fetchAutomations.mockResolvedValue([source({ permission_mode: 'approve_all', approve_all_confirmed: true, allowed_tools: [] })])
    renderClone()
    await opened()
    expect(notice().textContent).toContain('A confirmação de permissão total não é copiada. Confirme de novo antes de salvar.')
    fireEvent.click(screen.getByRole('button', { name: 'Ir para as permissões' }))
    const card = screen.getByRole('group', { name: 'Permissões do agente' })
    expect(document.activeElement).toBe(card)
    save()
    expect((await screen.findByRole('status', { name: 'Problemas' })).textContent).toMatch(/Confirme o Aprovar tudo/)
    expect(automationsApi.createAutomation).not.toHaveBeenCalled()

    fireEvent.click(screen.getByRole('button', { name: 'Confirmar Aprovar tudo' }))
    fireEvent.click(within(dialog()).getByRole('button', { name: 'Cancelar' }))
    fireEvent.click(screen.getByRole('button', { name: 'Confirmar Aprovar tudo' }))
    fireEvent.click(within(dialog()).getByRole('checkbox'))
    fireEvent.click(within(dialog()).getByRole('button', { name: 'Ligar Aprovar tudo' }))
    expect(screen.queryByRole('button', { name: 'Confirmar Aprovar tudo' })).toBeNull()
    expect(notice().textContent).not.toContain('permissão total')
    await waitFor(() => expect(document.activeElement).toBe(card))
    save()
    await waitFor(() => expect(automationsApi.createAutomation).toHaveBeenCalledTimes(1))
    expect(automationsApi.createAutomation.mock.calls[0][0]).toMatchObject({ permission_mode: 'approve_all', approve_all_confirmed: true })
  })

  it('never brings the confirmation back through a draft', async () => {
    automationsApi.fetchAutomations.mockResolvedValue([source({ permission_mode: 'approve_all', approve_all_confirmed: true, allowed_tools: [] })])
    renderClone()
    await opened()
    fireEvent.click(screen.getByRole('button', { name: 'Confirmar Aprovar tudo' }))
    fireEvent.click(within(dialog()).getByRole('checkbox'))
    fireEvent.click(within(dialog()).getByRole('button', { name: 'Ligar Aprovar tudo' }))
    rename('Confirmed before')
    back()
    fireEvent.click(within(dialog()).getByRole('button', { name: 'Sair e guardar rascunho' }))
    cleanup()
    renderClone()
    await opened('Confirmed before')
    expect(screen.getByRole('button', { name: 'Confirmar Aprovar tudo' })).toBeTruthy()
    save()
    expect((await screen.findByRole('status', { name: 'Problemas' })).textContent).toMatch(/Confirme o Aprovar tudo/)
    expect(automationsApi.createAutomation).not.toHaveBeenCalled()
  })

  it('shows what the copy inherits broken as soon as it opens, and saves nothing while it is there', async () => {
    automationsApi.fetchAutomations.mockResolvedValue([eventAutomation({ trigger_config: { event: 'entered_column', column: 'apagada' } })])
    renderClone(9)
    await opened('Cópia de Revisar ao entrar em Review')
    const list = await screen.findByRole('status', { name: 'Precisa de ajuste' })
    expect(list.textContent).toMatch(/A coluna do gatilho foi apagada/)
    save()
    expect((await screen.findByRole('status', { name: 'Problemas' })).textContent).toMatch(/A coluna do gatilho foi apagada/)
    expect(screen.queryByRole('status', { name: 'Precisa de ajuste' })).toBeNull()
    expect(automationsApi.createAutomation).not.toHaveBeenCalled()
  })

  it.each([
    ['a model that is no longer allowed', { model: 'retired-model' }, /não está mais liberado/],
    ['an unavailable agent', { agent_id: 'codex', model: null }, /O agente codex não está disponível/],
  ])('warns about %s as soon as the copy opens, and saves nothing', async (_label, extra, message) => {
    automationsApi.fetchCapabilities.mockResolvedValue(CAPABILITIES)
    automationsApi.fetchAutomations.mockResolvedValue([source(extra)])
    renderClone()
    await opened()
    await waitFor(() => expect(document.body.textContent).toMatch(message))
    save()
    expect((await screen.findByRole('status', { name: 'Problemas' })).textContent).toMatch(message)
    expect(automationsApi.createAutomation).not.toHaveBeenCalled()
  })
})
