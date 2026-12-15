import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, screen, fireEvent, cleanup } from '@testing-library/react'
import { AutomationsProvider } from './AutomationsContext.jsx'
import AutomationRow from './AutomationRow.jsx'
import { automation, eventAutomation } from './automationsFixtures.js'

afterEach(() => cleanup())

function setup(item, { onDelete = vi.fn() } = {}) {
  const data = {
    automations: { automations: [item], setEnabled: vi.fn() },
    go: vi.fn(),
    openRunNow: vi.fn(),
    toast: { push: vi.fn() },
  }
  render(
    <AutomationsProvider value={data}>
      <ul><AutomationRow automation={item} onDelete={onDelete} columnLabel={(slug) => ({ review: 'Review', teste: 'Teste' })[slug] ?? slug} /></ul>
    </AutomationsProvider>,
  )
  return { data, onDelete }
}

describe('AutomationRow (phase 2)', () => {
  it('says the trigger and the final steps in the sentence', () => {
    setup(eventAutomation({ on_finish: { notify: true, move_to_column: 'teste' } }))
    expect(screen.getByRole('button', { name: /Editar Revisar ao entrar em Review/ }).textContent)
      .toMatch(/Quando um card entrar na coluna Review, no Board, o Claude executa .* e, ao terminar, avisar e mover o card para Teste/)
  })

  it('shows how often it fired and how many events were discarded, in full words', () => {
    setup(eventAutomation({ fire_count: 12, last_fired_at: Date.now() / 1000 - 7200, dedup_discarded_count: 7 }))
    expect(screen.getByText(/Disparou 12 vezes · último há 2 h · 7 eventos descartados porque já havia execução ativa/)).toBeTruthy()
  })

  it('says it never fired, and shows no activity line for a manual automation', () => {
    setup(eventAutomation())
    expect(screen.getByText('Nunca disparou.')).toBeTruthy()
    cleanup()
    setup(automation())
    expect(screen.queryByText(/Nunca disparou|Disparou/)).toBeNull()
  })

  it('says "em espera" once when the last run is the one waiting', () => {
    setup(eventAutomation({ waiting_runs: 1, last_run: { id: 'r', status: 'waiting_retry', started_at: Date.now() / 1000 - 240 } }))
    const row = document.querySelector('.v3-auto-row')
    expect(row.textContent.match(/em espera/gi)).toHaveLength(1)
    expect(screen.getByRole('button', { name: /1 em espera de/ }).textContent).toBe('1 em espera')
  })

  it('keeps the last state chip when the last run is not the waiting one', () => {
    setup(eventAutomation({ waiting_runs: 1, last_run: { id: 'r', status: 'succeeded', ended_at: Date.now() / 1000 - 60 } }))
    expect(screen.getByText('Concluída')).toBeTruthy()
    expect(screen.getByText('1 em espera')).toBeTruthy()
  })

  it('shows the chip of what is waiting and opens the runs filtered', () => {
    const { data } = setup(eventAutomation({ waiting_runs: 2 }))
    fireEvent.click(screen.getByRole('button', { name: /2 em espera de Revisar ao entrar em Review/ }))
    expect(data.go).toHaveBeenCalledWith('/automations/runs?automation=9&status=waiting_retry')
  })

  it('says it needs an adjustment when the column of the trigger is gone', () => {
    setup(eventAutomation({ problems: [{ code: 'column_not_found', field: 'trigger_config.column' }] }))
    expect(screen.getByText('Precisa de ajuste')).toBeTruthy()
    expect(screen.getByRole('status').textContent).toMatch(/A coluna do gatilho foi apagada\. Ela não dispara\./)
  })

  it('says the saved model is no longer allowed, and keeps the switch free', () => {
    const { data } = setup(automation({ model: 'haiku', problems: [{ code: 'model_not_allowed', field: 'model' }] }))
    expect(screen.getByRole('status').textContent).toMatch(/O modelo salvo não está mais liberado\. A execução falha até você escolher outro\./)
    const toggle = screen.getByRole('switch', { name: /Automação/ })
    expect(toggle.disabled).toBe(false)
    fireEvent.click(toggle)
    expect(data.automations.setEnabled).toHaveBeenCalledTimes(1)
  })

  it('keeps "Rodar agora" open for a disabled automation that fires by itself, and closed for a manual one', () => {
    const { data } = setup(eventAutomation({ enabled: false }))
    fireEvent.click(screen.getByRole('button', { name: 'Rodar agora' }))
    expect(data.openRunNow).toHaveBeenCalled()
    cleanup()
    const manual = setup(automation({ enabled: false }))
    expect(screen.getByRole('button', { name: 'Rodar agora' }).getAttribute('aria-disabled')).toBe('true')
    fireEvent.click(screen.getByRole('button', { name: 'Rodar agora' }))
    expect(manual.data.openRunNow).not.toHaveBeenCalled()
  })

  it('refuses to delete an automation with runs waiting, and says how many', () => {
    const { onDelete, data } = setup(eventAutomation({ waiting_runs: 3 }))
    fireEvent.click(screen.getByRole('button', { name: 'Mais ações' }))
    fireEvent.click(screen.getByRole('button', { name: 'Excluir' }))
    expect(onDelete).not.toHaveBeenCalled()
    expect(screen.getByRole('alert').textContent).toMatch(/Há 3 em espera: cancele a espera para excluir\./)
    fireEvent.click(screen.getByRole('button', { name: 'Ver execuções' }))
    expect(data.go).toHaveBeenCalledWith('/automations/runs?automation=9')
  })
})
