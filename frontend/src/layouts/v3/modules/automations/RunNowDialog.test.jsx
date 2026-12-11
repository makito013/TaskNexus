import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, fireEvent, cleanup, waitFor } from '@testing-library/react'
import { installDialogElementStub } from '../../../../test/dialogElementStub.js'

vi.mock('../../../../services/automationsApi.js', () => ({
  automationsApi: { fetchCardOptions: vi.fn(), previewCommand: vi.fn() },
}))
vi.mock('../projects/useWorkspaceRegistry.js', () => ({
  useWorkspaceRegistry: () => ({ status: 'ready', index: { projects: [] } }),
}))
vi.mock('../../../../services/api.js', () => ({ api: { fetchBoardColumns: vi.fn().mockResolvedValue([]) } }))
const { api } = await import('../../../../services/api.js')
const { automationsApi } = await import('../../../../services/automationsApi.js')
const { AutomationsProvider } = await import('./AutomationsContext.jsx')
const { default: RunNowDialog } = await import('./RunNowDialog.jsx')
const { automation, run } = await import('./automationsFixtures.js')

installDialogElementStub()
beforeEach(() => {
  automationsApi.fetchCardOptions.mockReset().mockResolvedValue([])
  automationsApi.previewCommand.mockReset().mockResolvedValue({ mode: 'inline_data', text: 'rendered', env: null, problems: [] })
})
afterEach(() => cleanup())

function setup(item, { runNow = vi.fn().mockResolvedValue(run()), initialCard = null } = {}) {
  const props = { onClose: vi.fn(), onCreated: vi.fn(), onViewRun: vi.fn() }
  render(
    <AutomationsProvider value={{ automations: { runNow } }}>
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
})
