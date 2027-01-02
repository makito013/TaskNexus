import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, fireEvent, cleanup, waitFor } from '@testing-library/react'
import { installDialogElementStub } from '../../../../test/dialogElementStub.js'

vi.mock('../../../../services/automationsApi.js', () => ({
  automationsApi: { fetchCardOptions: vi.fn(), previewCommand: vi.fn(), fetchRun: vi.fn(() => new Promise(() => {})) },
}))
vi.mock('../projects/useWorkspaceRegistry.js', () => ({
  useWorkspaceRegistry: () => ({ status: 'ready', index: { projects: [] } }),
}))
vi.mock('../../../../services/api.js', () => ({ api: { fetchBoardColumns: vi.fn().mockResolvedValue([]) } }))
const { api } = await import('../../../../services/api.js')
const { automationsApi } = await import('../../../../services/automationsApi.js')
const { AutomationsProvider } = await import('./AutomationsContext.jsx')
const { default: RunNowDialog } = await import('./RunNowDialog.jsx')
const { automation, eventAutomation, run } = await import('./automationsFixtures.js')

installDialogElementStub()
beforeEach(() => {
  automationsApi.fetchCardOptions.mockReset().mockResolvedValue([])
  automationsApi.previewCommand.mockReset().mockResolvedValue({ mode: 'inline_data', text: 'rendered', env: null, problems: [] })
})
afterEach(() => cleanup())

function setup(item, { runNow = vi.fn().mockResolvedValue(run()), initialCard = null, runs = [], cancel = vi.fn() } = {}) {
  const props = { onClose: vi.fn(), onCreated: vi.fn(), onViewRun: vi.fn() }
  render(
    <AutomationsProvider value={{ automations: { runNow }, runs: { runs, cancel } }}>
      <RunNowDialog automation={item} initialCard={initialCard} {...props} />
    </AutomationsProvider>,
  )
  return { ...props, runNow }
}

const runButton = () => screen.getByRole('button', { name: /Rodar agora/ })

describe('RunNowDialog', () => {
  it('runs straight away when the command uses nothing the person must give', async () => {
    const { runNow, onCreated } = setup(automation({ command: '/report {{trigger.date}}' }))
    expect(screen.getByText(/Pode rodar direto/)).toBeTruthy()
    fireEvent.click(runButton())
    await waitFor(() => expect(onCreated).toHaveBeenCalled())
    expect(runNow).toHaveBeenCalledWith(7, { params: {} })
  })

  it('does not run a card command without a card', () => {
    const { runNow } = setup(automation())
    expect(runButton().getAttribute('aria-disabled')).toBe('true')
    fireEvent.click(runButton())
    expect(runNow).not.toHaveBeenCalled()
  })

  it('blocks on a parameter with no value and runs once it has one', async () => {
    const item = automation({ command: 'say {{param.note}}', params: [{ name: 'note', type: 'text', label: 'Nota' }] })
    const { runNow } = setup(item)
    expect(runButton().getAttribute('aria-disabled')).toBe('true')
    expect(screen.getByRole('alert').textContent).toMatch(/“Nota” está sem valor/)
    fireEvent.change(screen.getByLabelText('Nota'), { target: { value: 'hi' } })
    fireEvent.click(runButton())
    await waitFor(() => expect(runNow).toHaveBeenCalledWith(7, { params: { note: 'hi' } }))
  })

  it('sends the card and shows the preview of the server', async () => {
    const { runNow } = setup(automation(), { initialCard: { id: 132, title: 'Corrigir login', column: 'Todo' } })
    await waitFor(() => expect(screen.getByText('rendered')).toBeTruthy())
    fireEvent.click(runButton())
    await waitFor(() => expect(runNow).toHaveBeenCalledWith(7, { params: {}, card_id: 132 }))
  })

  it('answers a 409 with a link to see the active run', async () => {
    const conflict = Object.assign(new Error('x'), { code: 'run_already_active', body: { run_id: 'active-1' } })
    const { onViewRun } = setup(automation(), { runNow: vi.fn().mockRejectedValue(conflict), initialCard: { id: 132, title: 'T', column: 'Todo' } })
    fireEvent.click(runButton())
    await waitFor(() => expect(screen.getByText(/Já existe uma execução desta automação para o card #132/)).toBeTruthy())
    fireEvent.click(screen.getByRole('button', { name: 'Ver a execução' }))
    expect(onViewRun).toHaveBeenCalledWith('active-1')
  })

  it('says when the columns did not load and offers a retry', async () => {
    api.fetchBoardColumns.mockReset().mockRejectedValueOnce(new Error('down')).mockResolvedValue([{ slug: 'todo', label: 'Todo' }])
    const item = automation({ command: 'move to {{param.dest}}', params: [{ name: 'dest', type: 'column', label: 'Destino' }] })
    setup(item)
    const alert = await screen.findByText(/Não consegui carregar as colunas do Board/)
    expect(alert).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Tentar de novo' }))
    await waitFor(() => expect(screen.queryByText(/Não consegui carregar as colunas do Board/)).toBeNull())
    expect(screen.getByRole('option', { name: 'Todo' })).toBeTruthy()
  })

  it('stored values prefilled and editable', async () => {
    api.fetchBoardColumns.mockReset().mockResolvedValue([{ slug: 'review', label: 'Review' }, { slug: 'teste', label: 'Teste' }])
    const item = eventAutomation({
      command: 'go {{param.target}} {{param.note}}',
      params: [{ name: 'target', type: 'column', label: 'Destino', value: 'teste' }, { name: 'note', type: 'text', label: 'Nota', value: 'ok' }],
    })
    const { runNow } = setup(item)
    expect(screen.getByLabelText('Nota').value).toBe('ok')
    await screen.findByRole('option', { name: 'Teste' })
    expect(screen.getByLabelText('Destino').value).toBe('teste')
    expect(screen.getByText('Valor guardado na automação. Mudar aqui vale só para esta execução.')).toBeTruthy()
    fireEvent.change(screen.getByLabelText('Nota'), { target: { value: 'outra' } })
    fireEvent.click(runButton())
    await waitFor(() => expect(runNow).toHaveBeenCalledWith(9, { params: { target: 'teste', note: 'outra' } }))
  })

  it('previous column blocks with message', () => {
    const { runNow } = setup(eventAutomation({ command: 'veio de {{card.previous_column}}' }), { initialCard: { id: 132, title: 'T', column: 'Todo' } })
    expect(screen.getByRole('alert').textContent).toMatch(/“Coluna anterior”, que só existe quando um card é movido de verdade/)
    expect(runButton().getAttribute('aria-disabled')).toBe('true')
    fireEvent.click(runButton())
    expect(runNow).not.toHaveBeenCalled()
  })

  it('disabled event automation can run now, and says it does not count in the limit', async () => {
    const { runNow, onCreated } = setup(eventAutomation({ enabled: false, command: 'report {{trigger.date}}' }))
    expect(screen.getByText('“Rodar agora” não conta no limite de 3 por hora.')).toBeTruthy()
    fireEvent.click(runButton())
    await waitFor(() => expect(onCreated).toHaveBeenCalled())
    expect(runNow).toHaveBeenCalledWith(9, { params: {} })
  })

  it('says the pair is taken by a run that waits', async () => {
    const conflict = Object.assign(new Error('x'), { code: 'run_already_active', body: { run_id: 'w1' } })
    setup(automation(), { runNow: vi.fn().mockRejectedValue(conflict), initialCard: { id: 132, title: 'T', column: 'Todo' }, runs: [{ id: 'w1', status: 'waiting_retry' }] })
    fireEvent.click(runButton())
    await waitFor(() => expect(screen.getByText(/Já existe uma execução desta automação para o card #132, em espera\./)).toBeTruthy())
  })
})

describe('RunNowDialog, a card held by a paused run (card 465)', () => {
  it('explains the wait of a run read by its id and cancels it on request', async () => {
    automationsApi.fetchRun.mockResolvedValueOnce({ id: 'p1', status: 'waiting_answers' })
    const conflict = Object.assign(new Error('x'), { code: 'run_already_active', body: { run_id: 'p1' } })
    const cancel = vi.fn().mockResolvedValue({})
    setup(automation(), { runNow: vi.fn().mockRejectedValue(conflict), initialCard: { id: 132, title: 'T', column: 'Todo' }, cancel })
    fireEvent.click(runButton())
    await screen.findByText(/para o card #132, esperando a sua resposta no card\./)
    fireEvent.click(screen.getByRole('button', { name: 'Cancelar a execução' }))
    await waitFor(() => expect(cancel).toHaveBeenCalledWith('p1'))
    await waitFor(() => expect(screen.queryByText(/esperando a sua resposta/)).toBeNull())
  })
})

describe('RunNowDialog, the card folder (lot 3.5)', () => {
  it('asks for a card in the card folder without a saved project, even with no card variable', async () => {
    const item = automation({ command: 'Responda só OK.', folder_ref: null, use_card_folder: true })
    const { runNow } = setup(item, { initialCard: null })
    expect(screen.getByText('Qual card usar? A execução abre na pasta dele.')).toBeTruthy()
    expect(screen.queryByText(/Pode rodar direto/)).toBeNull()
    expect(runButton().getAttribute('aria-disabled')).toBe('true')
    fireEvent.click(runButton())
    expect(runNow).not.toHaveBeenCalled()
  })

  it('sends the card that opens the folder', async () => {
    const item = automation({ command: 'Responda só OK.', folder_ref: null, use_card_folder: true })
    const { runNow } = setup(item, { initialCard: { id: 132, title: 'T', column: 'Todo' } })
    fireEvent.click(runButton())
    await waitFor(() => expect(runNow).toHaveBeenCalledWith(7, { params: {}, card_id: 132 }))
  })

  it('runs straight away in the fallback project, and says so', async () => {
    const { runNow } = setup(automation({ command: 'Responda só OK.' }))
    expect(screen.getByText('Sem card, roda na pasta tasknexus.')).toBeTruthy()
    fireEvent.click(runButton())
    await waitFor(() => expect(runNow).toHaveBeenCalledWith(7, { params: {} }))
  })

  it('names the project of a card without a folder, never a path', async () => {
    const refusal = Object.assign(new Error('x'), { code: 'card_folder_unavailable', field: 'card_id', body: { code: 'card_folder_unavailable', project_ref: 'cliente/site' } })
    setup(automation(), { runNow: vi.fn().mockRejectedValue(refusal), initialCard: { id: 132, title: 'T', column: 'Todo' } })
    fireEvent.click(runButton())
    await waitFor(() => expect(screen.getByRole('alert').textContent).toMatch(/O card não tem pasta\. Confira na tela Projetos se a pasta “cliente\/site” existe/))
  })

  it('says card_required in words', async () => {
    const refusal = Object.assign(new Error('x'), { code: 'card_required', field: 'card_id' })
    setup(automation({ command: 'Responda só OK.' }), { runNow: vi.fn().mockRejectedValue(refusal) })
    fireEvent.click(runButton())
    await waitFor(() => expect(screen.getByRole('alert').textContent).toMatch(/Escolha um card: a automação precisa dele para rodar\./))
  })
})
