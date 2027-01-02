import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { AutomationsProvider } from './AutomationsContext.jsx'
import AutomationRow from './AutomationRow.jsx'
import { scheduleAutomation } from './automationsFixtures.js'
import { noteServerNow, noteServerZone, resetServerClock } from './serverClock.js'

// 2026-12-13 13:06:58 in Sao Paulo (16:06:58 UTC).
const SERVER_NOW = 1797178018
// Known: these texts are the ones of a device in the zone of the server; elsewhere "(hora do servidor)" comes along.
const inAnotherZone = new Date(SERVER_NOW * 1000).getTimezoneOffset() !== 180

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date(SERVER_NOW * 1000))
  noteServerZone('America/Sao_Paulo')
})
afterEach(() => {
  cleanup()
  resetServerClock()
  vi.useRealTimers()
})

function setup(item, { setEnabled = vi.fn().mockResolvedValue({}) } = {}) {
  const data = { automations: { automations: [item], setEnabled }, go: vi.fn(), openRunNow: vi.fn(), toast: { push: vi.fn() } }
  const view = render(
    <AutomationsProvider value={data}>
      <ul><AutomationRow automation={item} onDelete={vi.fn()} /></ul>
    </AutomationsProvider>,
  )
  return { data, view, row: () => document.querySelector('.v3-auto-row') }
}

describe('AutomationRow of a time trigger', () => {
  it('says the whole trigger in the sentence for each of the five kinds', () => {
    const expected = {
      once: /Em 25\/12\/2026 às 09:00, no Board/,
      interval: /A cada 30 min, no Board/,
      daily: /Todo dia às 09:00, no Board/,
      weekly: /Toda seg, qua e sex às 09:00, no Board/,
      before_due: /2 dias antes do prazo de um card, às 09:00, no Board/,
    }
    for (const [kind, pattern] of Object.entries(expected)) {
      setup(scheduleAutomation(kind, { enabled: true }))
      expect(screen.getByRole('button', { name: /^Editar / }).textContent).toMatch(pattern)
      cleanup()
    }
  })

  it.skipIf(inAnotherZone)('shows the next fire in the zone of the server with how long until it, and the "Agendada" chip', () => {
    setup(scheduleAutomation('daily', { enabled: true }))
    expect(screen.getByText(/Próximo disparo:/).textContent).toBe('Próximo disparo: seg, 14/12 às 09:00 · em 19 h 54 min')
    expect(screen.getByText('Agendada')).toBeTruthy()
  })

  it('says "hoje" for the last fire when it was today in the server zone', () => {
    setup(scheduleAutomation('daily', { enabled: true, fire_count: 1, last_fired_at: SERVER_NOW - 600 }))
    expect(screen.getByText(/Último disparo:/).textContent).toBe('Último disparo: hoje às 12:56 · há 10 min')
  })

  it('shows "disparando…" instead of a negative time when the fire is already due', () => {
    setup(scheduleAutomation('daily', { enabled: true, schedule: { next_fire_at: SERVER_NOW - 5, next_fire_local: '2026-12-13T12:06:53-03:00' } }))
    expect(screen.getByText(/Próximo disparo:/).textContent).toMatch(/disparando…$/)
  })

  it('follows the server clock when the device is two hours off (CA44)', () => {
    vi.setSystemTime(new Date((SERVER_NOW + 7200) * 1000))
    noteServerNow(SERVER_NOW)
    setup(scheduleAutomation('daily', { enabled: true, schedule: { next_fire_at: SERVER_NOW + 600, next_fire_local: '2026-12-13T12:16:58-03:00' } }))
    expect(screen.getByText(/Próximo disparo:/).textContent).toMatch(/em 10 min$/)
  })

  it('never reads the device zone for the hour: a device zone different from the server one does not move the text', () => {
    setup(scheduleAutomation('daily', { enabled: true, schedule: { next_fire_at: 1797249600, next_fire_local: '2026-12-14T09:00:00-03:00' } }))
    expect(screen.getByText(/Próximo disparo:/).textContent).toContain('09:00')
  })

  it('shows the pending count with the explanation in the title', () => {
    setup(scheduleAutomation('before_due', { enabled: true, schedule: { pending_count: 3 } }))
    const note = screen.getByText('3 aguardando vaga na fila').closest('p')
    expect(note.getAttribute('title')).toMatch(/20 execuções esperando/)
  })

  it('shows no pending line for zero pending', () => {
    setup(scheduleAutomation('daily', { enabled: true }))
    expect(screen.queryByText(/aguardando vaga/)).toBeNull()
  })

  it('shows the done state with the explanation and no next fire', () => {
    setup(scheduleAutomation('once', { enabled: true, schedule: { state: 'done', next_fire_at: null }, last_run: { id: 'r', status: 'succeeded', ended_at: SERVER_NOW - 100 } }))
    expect(screen.getByText('Disparo único tratado')).toBeTruthy()
    expect(screen.getByText(/O disparo único já aconteceu/)).toBeTruthy()
    expect(screen.queryByText(/Próximo disparo/)).toBeNull()
  })

  it('shows the zone problem as a note and hides "Agendada" and the next fire', () => {
    setup(scheduleAutomation('daily', { enabled: true, problems: [{ code: 'timezone_unavailable', field: null }], schedule: { state: 'problem' } }))
    expect(screen.getByText('Precisa de ajuste')).toBeTruthy()
    expect(screen.getByRole('status').textContent).toMatch(/Sem fuso do servidor: não dispara/)
    expect(screen.queryByText('Agendada')).toBeNull()
    expect(screen.queryByText(/Próximo disparo/)).toBeNull()
  })

  it('says an overdue fire is a problem to look at', () => {
    setup(scheduleAutomation('daily', { enabled: true, problems: [{ code: 'schedule_overdue', field: null }], schedule: { state: 'problem' } }))
    expect(screen.getByRole('status').textContent).toMatch(/O horário passou e o disparo ainda não aconteceu/)
  })

  it.each([
    ['automation_unreadable', 'params'],
    ['trigger_config_invalid', 'trigger_config'],
  ])('says a stored value that cannot be read (%s) needs a new save, not a deleted column', (code, field) => {
    setup(scheduleAutomation('daily', { enabled: true, problems: [{ code, field }], schedule: { state: 'problem' } }))
    const note = screen.getByRole('status').textContent
    expect(note).toMatch(/A configuração salva não pôde ser lida/)
    expect(note).not.toMatch(/Mover o card para/)
  })

  it('says the last fire, how long ago, and why it was skipped', () => {
    setup(scheduleAutomation('daily', {
      enabled: true, fire_count: 4, last_fired_at: SERVER_NOW - 7200,
      last_run: { id: 'r', status: 'skipped', failure_kind: 'schedule_skipped_missed', ended_at: SERVER_NOW - 7200, trigger_detail: { missed_count: 2 } },
    }))
    const line = screen.getByText(/Último disparo:/).textContent
    expect(line).toContain('há 2 h')
    expect(line).toContain('Pular perdidos')
    expect(line).toContain('Mais 2 ocorrências perdidas foram reunidas nesta execução.')
  })

  it('does not say a run that already tried never opened', () => {
    setup(scheduleAutomation('before_due', {
      enabled: true, fire_count: 1, last_fired_at: SERVER_NOW - 7200,
      last_run: { id: 'r', status: 'skipped', failure_kind: 'card_gone', attempt_count: 1, ended_at: SERVER_NOW - 7200, trigger_detail: {} },
    }))
    const line = screen.getByText(/Último disparo:/).textContent
    expect(line).toContain('antes da nova tentativa')
    expect(line).not.toContain('antes de a execução abrir')
  })

  it('counts the cards a schedule discarded with the wording of a card, not of an event', () => {
    setup(scheduleAutomation('before_due', { enabled: true, fire_count: 1, dedup_discarded_count: 2 }))
    expect(screen.getByText(/2 cards descartados porque já havia execução ativa para o mesmo card/)).toBeTruthy()
  })

  it('a switched-off time automation says it does not fire at the hours but "Rodar agora" works', () => {
    const { data } = setup(scheduleAutomation('daily', { enabled: false }))
    expect(screen.getByText(/Desligada\. Não dispara nos horários; “Rodar agora” roda uma vez\./)).toBeTruthy()
    const button = screen.getByRole('button', { name: 'Rodar agora' })
    expect(button.getAttribute('aria-disabled')).toBeNull()
    fireEvent.click(button)
    expect(data.openRunNow).toHaveBeenCalled()
  })

  it('turning on one whose instant is past says so in words (schedule_in_past)', async () => {
    const setEnabled = vi.fn().mockRejectedValue({ code: 'schedule_in_past' })
    const { data } = setup(scheduleAutomation('once', { enabled: false, schedule: { state: 'paused' } }), { setEnabled })
    fireEvent.click(screen.getByRole('switch'))
    await waitFor(() => expect(data.toast.push).toHaveBeenCalledWith({ text: 'Esse instante já passou. Abra a automação e escolha uma data nova para ligar.', kind: 'error' }))
  })

  it('a manual automation shows none of the schedule lines', () => {
    setup({ ...scheduleAutomation('daily'), trigger_type: 'manual', trigger_config: {}, schedule: null })
    expect(screen.queryByText(/Próximo disparo|Agendada|aguardando vaga/)).toBeNull()
  })
})
