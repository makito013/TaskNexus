import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, fireEvent, cleanup, waitFor, within } from '@testing-library/react'
import { installDialogElementStub } from '../../../../test/dialogElementStub.js'

// Lot 3.5 F5 (CA5.1, CA5.3, CA5.6; Designer F5 with the Architect's C23.3): the Antigravity (`agy`, kind `gemini`) in the
// editor, and the cursor-agent kept out with the reason measured in the spike.
vi.mock('../../../../services/automationsApi.js', () => ({
  automationsApi: {
    fetchCapabilities: vi.fn(), fetchAutomations: vi.fn(), fetchRuns: vi.fn(), createAutomation: vi.fn(), updateAutomation: vi.fn(),
    getScheduleInfo: vi.fn(), schedulePreview: vi.fn(), putTimezone: vi.fn(),
    previewCommand: vi.fn(), fetchCommands: vi.fn(), fetchAgentOptions: vi.fn(),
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
const { default: SwitchAgentPanel } = await import('./SwitchAgentPanel.jsx')
const { ToastContext } = await import('../../components/Toast/toastContext.js')
const { api } = await import('../../../../services/api.js')
const { BOARD_COLUMNS, CAPABILITIES, SCHEDULE_INFO, SCHEDULE_PREVIEW, automation, waitingRun } = await import('./automationsFixtures.js')
const { agentChoiceLabel, permissionChip, summarySentence } = await import('./automationModel.js')
const { agentChoiceReason } = await import('./editorModel.js')
const { describeSaveRefusal } = await import('./runErrors.js')
const { reasonFor } = await import('./runReasons.js')

installDialogElementStub()

const AGY_CAPABILITIES = {
  ...CAPABILITIES,
  agents: [
    ...CAPABILITIES.agents.map((agent) => ({ ...agent, available: true })),
    { id: 'agy', name: 'Antigravity', kind: 'gemini', ia: 'antigravity', available: true },
    { id: 'agy-shim', name: 'agy-shim', kind: 'gemini', ia: 'agy', available: false, reason: 'agy_cmd_unsupported' },
    { id: 'cursor', name: 'cursor-agent', kind: 'cursor', ia: 'cursor', available: false, reason: 'cursor_not_verified' },
  ],
}
const AGY_AUTOMATION = {
  agent_id: 'agy', agent_kind: 'gemini', permission_mode: 'approve_all', approve_all_confirmed: true, allowed_tools: [],
  model: null, max_duration_seconds: 1800, command: 'Responda só OK.', on_finish: { notify: true },
}

const toast = { push: vi.fn(), dismiss: vi.fn() }

beforeEach(() => {
  window.localStorage.clear()
  for (const fn of Object.values(automationsApi)) fn.mockReset()
  toast.push.mockReset()
  api.fetchBoardColumns.mockReset()
  api.fetchBoardColumns.mockResolvedValue(BOARD_COLUMNS)
  automationsApi.fetchCapabilities.mockResolvedValue(AGY_CAPABILITIES)
  automationsApi.getScheduleInfo.mockResolvedValue(SCHEDULE_INFO)
  automationsApi.schedulePreview.mockResolvedValue(SCHEDULE_PREVIEW)
  automationsApi.fetchAutomations.mockResolvedValue([automation()])
  automationsApi.fetchRuns.mockResolvedValue({ runs: [], next_before: null })
  automationsApi.fetchCommands.mockResolvedValue([{ name: 'review', description: 'Reviews' }])
  automationsApi.previewCommand.mockResolvedValue({ mode: 'inline_data', text: 'rendered', env: null, problems: [] })
})
afterEach(() => cleanup())

function renderEditor(automationId = 7) {
  render(
    <ToastContext.Provider value={toast}>
      <AutomationsScreen route={{ tab: 'editor', automationId }} navigate={vi.fn()} search="" />
    </ToastContext.Provider>,
  )
}

const gap = (name) => screen.getByRole('button', { name: new RegExp(`^${name}:`) })
const choiceNote = (radio) => radio.closest('label').querySelector('.v3-auto-block')?.textContent

async function switchToAgy() {
  renderEditor(7)
  await screen.findByRole('heading', { level: 1, name: 'Revisar card' })
  fireEvent.click(gap('Agente'))
  fireEvent.click(screen.getByRole('radio', { name: /^Antigravity\s*Via terminal/ }))
  fireEvent.click(await screen.findByRole('button', { name: 'Trocar mesmo assim' }))
}

describe('the agent gap with the Antigravity and the cursor-agent', () => {
  it('offers the Antigravity "Via terminal", and keeps a shim and the cursor-agent disabled with their reasons', async () => {
    renderEditor(7)
    await screen.findByRole('heading', { level: 1, name: 'Revisar card' })
    fireEvent.click(gap('Agente'))

    const agy = screen.getByRole('radio', { name: /^Antigravity\s*Via terminal/ })
    expect(agy.disabled).toBe(false)
    expect(choiceNote(agy)).toBe('Via terminal')

    const shim = screen.getByRole('radio', { name: /^Antigravity \(agy-shim\)/ })
    expect(shim.disabled).toBe(true)
    expect(choiceNote(shim)).toBe('Indisponível: o Antigravity precisa apontar para o agy.exe na tela de Agentes (não um .cmd, .bat ou .ps1).')

    expect(screen.queryByText('cursor-agent (cursor-agent)')).toBeNull()
    const cursor = screen.getByRole('radio', { name: /^cursor-agent/ })
    expect(cursor.disabled).toBe(true)
    expect(choiceNote(cursor)).toBe('Indisponível: não deu para testar o cursor-agent nesta máquina (CLI sem login).')
    expect(screen.queryByText(/chega na próxima etapa/)).toBeNull()
  })

  it('adds the registered name only when it is another name (found in the live proof: "Antigravity (antigravity)")', () => {
    expect(agentChoiceLabel('gemini', 'antigravity')).toBe('Antigravity')
    expect(agentChoiceLabel('gemini', 'agy-shim')).toBe('Antigravity (agy-shim)')
    expect(agentChoiceLabel('cursor', 'cursor-agent')).toBe('cursor-agent')
    expect(agentChoiceLabel('claude', 'Claude Podesubir')).toBe('Claude (Claude Podesubir)')
  })

  it('never says "chega na próxima etapa" for a known kind without an executor', () => {
    expect(agentChoiceReason({ kind: 'codex', available: false, reason: 'agent_kind_unsupported' })).not.toMatch(/próxima etapa/)
  })
})

describe('an automation of the Antigravity in the editor', () => {
  it('lists the losses of the switch from Claude: the tool list and the ready-made command', async () => {
    renderEditor(7)
    await screen.findByRole('heading', { level: 1, name: 'Revisar card' })
    fireEvent.click(gap('Agente'))
    fireEvent.click(screen.getByRole('radio', { name: /^Antigravity\s*Via terminal/ }))
    expect((await screen.findByRole('alert')).textContent).toMatch(/Trocar para Antigravity remove: a lista de 1 ferramenta, o comando pronto \/review/)
  })

  it('shows "com permissão total", the warning text and no tool list, model, idle time or custom step', async () => {
    await switchToAgy()

    expect(gap('Permissões').textContent).toMatch(/com permissão total/)
    const card = screen.getByRole('region', { name: 'Permissões do agente' })
    expect(card.querySelector('.v3-callout--warn').textContent).toBe(
      'Permissão total. O Antigravity roda sem pedir confirmação e pode agir fora da pasta da execução. Você não escolhe ferramentas.',
    )
    expect(screen.queryByRole('radio', { name: /Lista de ferramentas/ })).toBeNull()
    expect(screen.queryByText(/Área restrita fixa/)).toBeNull()
    expect(screen.queryByLabelText('Modelo')).toBeNull()
    expect(screen.queryByLabelText(/Fica parado sem avisar/)).toBeNull()
    expect(screen.queryByLabelText(/Rodar um comando personalizado/)).toBeNull()
    expect(screen.getByText('O Antigravity roda uma tarefa só e não tem segundo passo.')).toBeTruthy()
    expect(screen.getByText('Antigravity · via terminal')).toBeTruthy()
    expect(screen.getByText(/Roda uma tarefa só e termina quando o processo sai\. Sem comandos prontos, sem escolha de modelo e sem segundo passo\./)).toBeTruthy()

    fireEvent.click(gap('Permissões'))
    expect(screen.getAllByText(/Permissão total\. O Antigravity roda sem pedir confirmação/).length).toBe(2)
  })

  it('requires the maximum time and fills its default', async () => {
    await switchToAgy()
    expect(screen.getByLabelText('Tempo máximo (minutos)').value).toBe('120')
    fireEvent.change(screen.getByLabelText('Tempo máximo (minutos)'), { target: { value: '' } })
    fireEvent.click(screen.getByRole('button', { name: 'Confirmar permissão total' }))
    const dialog = document.querySelector('dialog')
    fireEvent.click(within(dialog).getByRole('checkbox'))
    fireEvent.click(within(dialog).getByRole('button', { name: 'Confirmar permissão total' }))
    fireEvent.click(screen.getByRole('button', { name: 'Salvar' }))
    expect((await screen.findByRole('status', { name: 'Problemas' })).textContent).toMatch(/tempo máximo é obrigatório/)
    expect(automationsApi.updateAutomation).not.toHaveBeenCalled()
  })

  it('does not save before the full permission is confirmed, then sends it confirmed with no list, model or custom step', async () => {
    automationsApi.updateAutomation.mockResolvedValue(automation(AGY_AUTOMATION))
    await switchToAgy()

    fireEvent.click(screen.getByRole('button', { name: 'Salvar' }))
    expect((await screen.findByRole('status', { name: 'Problemas' })).textContent).toMatch(/Confirme a permissão total deste agente\./)
    expect(automationsApi.updateAutomation).not.toHaveBeenCalled()

    fireEvent.click(screen.getByRole('button', { name: 'Confirmar permissão total' }))
    const dialog = document.querySelector('dialog')
    expect(dialog.getAttribute('role')).toBe('alertdialog')
    expect(dialog.textContent).toMatch(/O Antigravity roda sem pedir confirmação e pode agir fora da pasta da execução\./)
    expect(dialog.textContent).not.toMatch(/Continua negado/)
    const confirm = within(dialog).getByRole('button', { name: 'Confirmar permissão total' })
    fireEvent.click(confirm)
    expect(document.querySelector('dialog')).toBeTruthy() // the box is not ticked yet
    fireEvent.click(within(dialog).getByRole('checkbox'))
    fireEvent.click(confirm)
    expect(screen.getByText('Permissão total confirmada.')).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: 'Salvar' }))
    await waitFor(() => expect(automationsApi.updateAutomation).toHaveBeenCalledTimes(1))
    const body = automationsApi.updateAutomation.mock.calls[0][1]
    expect(body).toMatchObject({
      agent_id: 'agy', permission_mode: 'approve_all', approve_all_confirmed: true, allowed_tools: [], model: null, idle_end_seconds: null,
      max_duration_seconds: 7200,
    })
    expect(body.on_finish.custom).toBeUndefined()
  })

  it('reopens a saved Antigravity automation already confirmed', async () => {
    automationsApi.fetchAutomations.mockResolvedValue([automation(AGY_AUTOMATION)])
    automationsApi.updateAutomation.mockResolvedValue(automation(AGY_AUTOMATION))
    renderEditor(7)
    await screen.findByRole('heading', { level: 1, name: 'Revisar card' })
    expect(screen.getByText('Permissão total confirmada.')).toBeTruthy()
    // Saving with no change writes nothing (card 412, CA12): a change makes this save reach the server.
    fireEvent.change(screen.getByLabelText('Nome da automação'), { target: { value: 'Renamed' } })
    fireEvent.click(screen.getByRole('button', { name: 'Salvar' }))
    await waitFor(() => expect(automationsApi.updateAutomation).toHaveBeenCalledTimes(1))
    expect(automationsApi.updateAutomation.mock.calls[0][1]).toMatchObject({ permission_mode: 'approve_all', approve_all_confirmed: true })
  })

  it('shows the refusals of the server for the custom step and the permission mode', () => {
    expect(describeSaveRefusal({ code: 'capability_unsupported', field: 'on_finish.custom' }).message).toBe('Este agente não tem segundo passo.')
    expect(describeSaveRefusal({ code: 'capability_unsupported', field: 'permission_mode' }).message).toBe('Este agente só roda com permissão total confirmada.')
  })
})

describe('the Antigravity in the list, the runs and the switch', () => {
  it('has a neutral "Permissão total" chip and names the Antigravity in the sentence', () => {
    expect(permissionChip({ agent_kind: 'gemini', permission_mode: 'approve_all' })).toEqual({ text: 'Permissão total', tone: 'neutral' })
    expect(summarySentence({ ...AGY_AUTOMATION, trigger_type: 'manual', trigger_config: null })).toMatch(/o Antigravity executa Responda só OK\./)
  })

  it('explains agent_error as a retried failure of the Antigravity', () => {
    const reason = reasonFor({ failure_kind: 'agent_error' })
    expect(reason.text).toBe('O Antigravity terminou com erro do serviço ou do agente.')
    expect(reason.hint).toBe('A automação tenta de novo sozinha, se houver tentativas sobrando.')
  })

  it('warns that the run gains full permission when switched to the Antigravity, and says why it is refused otherwise', async () => {
    automationsApi.fetchAgentOptions.mockResolvedValue({
      agents: [
        { id: 'claude-main', name: 'Claude', kind: 'claude', current: true, compatible: true },
        { id: 'agy', name: 'Antigravity', kind: 'gemini', current: false, compatible: true },
        { id: 'agy-2', name: 'agy 2', kind: 'gemini', current: false, compatible: false, reason: 'capability_unsupported', field: 'permission_mode' },
        { id: 'cursor', name: 'cursor-agent', kind: 'cursor', current: false, compatible: false, reason: 'cursor_not_verified' },
      ],
    })
    render(<SwitchAgentPanel run={waitingRun()} switchAgent={vi.fn()} onClose={vi.fn()} onSwitched={vi.fn()} onGone={vi.fn()} />)

    fireEvent.click(await screen.findByRole('radio', { name: /^Antigravity$/ }))
    expect(screen.getByRole('note').textContent).toBe('Esta execução passa a rodar com permissão total, sem limites de pasta nem de ferramenta.')
    expect(screen.getByText('só roda com permissão total, e esta execução não tem o Aprovar tudo')).toBeTruthy()
    expect(screen.getByText('não deu para testar o cursor-agent nesta máquina (CLI sem login)')).toBeTruthy()
  })
})

describe('the copy of an Antigravity automation (card 410)', () => {
  it('asks for the full permission again and focuses the permissions card once confirmed', async () => {
    automationsApi.fetchAutomations.mockResolvedValue([automation(AGY_AUTOMATION)])
    automationsApi.createAutomation.mockResolvedValue(automation({ ...AGY_AUTOMATION, id: 8 }))
    render(
      <ToastContext.Provider value={toast}>
        <AutomationsScreen route={{ tab: 'editor', automationId: null, cloneFromId: 7 }} navigate={vi.fn()} search="" />
      </ToastContext.Provider>,
    )
    // The loading skeleton of a copy has the same title: wait for the form itself.
    await screen.findByLabelText('Nome da automação')
    fireEvent.click(screen.getByRole('button', { name: 'Salvar' }))
    expect((await screen.findByRole('status', { name: 'Problemas' })).textContent).toMatch(/Confirme a permissão total deste agente/)
    expect(automationsApi.createAutomation).not.toHaveBeenCalled()

    fireEvent.click(screen.getByRole('button', { name: 'Confirmar permissão total' }))
    const dialog = document.querySelector('dialog')
    fireEvent.click(within(dialog).getByRole('checkbox'))
    fireEvent.click(within(dialog).getByRole('button', { name: 'Confirmar permissão total' }))
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('region', { name: 'Permissões do agente' })))
    fireEvent.click(screen.getByRole('button', { name: 'Salvar' }))
    await waitFor(() => expect(automationsApi.createAutomation).toHaveBeenCalledTimes(1))
    expect(automationsApi.createAutomation.mock.calls[0][0]).toMatchObject({ agent_id: 'agy', approve_all_confirmed: true })
    expect(automationsApi.updateAutomation).not.toHaveBeenCalled()
  })
})
