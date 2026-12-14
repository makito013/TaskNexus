import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { AutomationsProvider } from './AutomationsContext.jsx'
import RunRow from './RunRow.jsx'
import { automation, scheduleAutomation } from './automationsFixtures.js'
import { dueRun, gatheredRun, lateScheduledRun, missedRun, overlapRun, scheduledRun } from './scheduleRunFixtures.js'
import { noteServerZone, resetServerClock } from './serverClock.js'

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date(1800020000 * 1000))
  noteServerZone('America/Sao_Paulo')
})
afterEach(() => {
  cleanup()
  resetServerClock()
  vi.useRealTimers()
})

function setup(item, { automations = [automation({ id: 1, name: 'Relatório diário' })] } = {}) {
  const data = {
    automations: { automations },
    runs: { cancel: vi.fn(), refetch: vi.fn(), retryNow: vi.fn(), switchAgent: vi.fn(), ack: vi.fn().mockResolvedValue(null), runs: [] },
    go: vi.fn(),
    openRunNow: vi.fn(),
    toast: { push: vi.fn() },
  }
  render(<AutomationsProvider value={data}><ul><RunRow run={item} /></ul></AutomationsProvider>)
  return data
}

const detailsOpen = () => fireEvent.click(screen.getByRole('button', { name: 'Detalhes' }))

describe('RunRow of a time trigger', () => {
  it('names the origin by the rule the run fired under (trigger_config of the run)', () => {
    setup(scheduledRun())
    expect(document.querySelector('.v3-auto-run').textContent).toContain('Automático · Todo dia às 09:00')
  })

  it('names an interval and a once by their rule', () => {
    setup(gatheredRun())
    expect(document.querySelector('.v3-auto-run').textContent).toContain('Automático · A cada 10 min')
    cleanup()
    setup(missedRun())
    expect(document.querySelector('.v3-auto-run').textContent).toContain('Automático · Horário marcado (13/12 às 22:27)')
  })

  it('falls back to a plain origin when the run carries no rule (an older server)', () => {
    setup(scheduledRun({ trigger_config: null }))
    expect(document.querySelector('.v3-auto-run').textContent).toContain('Automático · Todo dia')
    expect(document.querySelector('.v3-auto-run').textContent).not.toMatch(/undefined|null|09:00 ·/)
  })

  it('shows the due date and the card of a before_due run', () => {
    setup(dueRun(), { automations: [scheduleAutomation('before_due')] })
    const text = document.querySelector('.v3-auto-run').textContent
    expect(text).toContain('2 dias antes do prazo (2027-01-17)')
    expect(text).toContain('card #132')
  })

  it('the "Do horário" facts are inside the detail: the occurrence in the server zone', () => {
    setup(scheduledRun())
    expect(screen.queryByRole('term', { name: 'Ocorrência' })).toBeNull()
    detailsOpen()
    const facts = screen.getByLabelText('Do horário')
    expect(facts.textContent).toContain('Ocorrência')
    expect(facts.textContent).toContain('sex, 15/01 às 09:00')
    expect(facts.textContent).not.toContain('Atraso')
  })

  it('says a run that went late: when it started and how late', () => {
    setup(lateScheduledRun(), { automations: [automation({ id: 2, name: 'Relatório diário' })] })
    detailsOpen()
    expect(screen.getByLabelText('Do horário').textContent).toMatch(/Rodou às \d{2}:\d{2}, 2 h 5\d min depois/)
  })

  it('says the occurrences one run gathered', () => {
    setup(gatheredRun())
    detailsOpen()
    expect(screen.getByLabelText('Do horário').textContent).toContain('Reuniu 2 ocorrências perdidas numa só execução')
  })

  it('uses the singular for one gathered occurrence', () => {
    setup(scheduledRun({ trigger_detail: { ...scheduledRun().trigger_detail, missed_count: 1 } }))
    detailsOpen()
    expect(screen.getByLabelText('Do horário').textContent).toContain('Reuniu 1 ocorrência perdida numa só execução')
  })

  it('does not show a lateness of under a minute', () => {
    setup(scheduledRun({ trigger_detail: { ...scheduledRun().trigger_detail, late_seconds: 59 } }))
    detailsOpen()
    expect(screen.getByLabelText('Do horário').textContent).not.toContain('Atraso')
  })

  it('says a run waited for a place in the queue', () => {
    setup(scheduledRun({ trigger_detail: { ...scheduledRun().trigger_detail, pending: true } }))
    detailsOpen()
    expect(screen.getByLabelText('Do horário').textContent).toContain('Esperou vaga na fila')
  })

  it('a missed occurrence says in words that nothing ran and has no "Abrir no monitor"', () => {
    setup(missedRun())
    expect(document.querySelector('.v3-auto-run__reason').textContent).toMatch(/Disparo perdido: o servidor estava desligado e passou de 24 h do horário\./)
    expect(screen.queryByRole('button', { name: 'Abrir no monitor' })).toBeNull()
  })

  it('a missed before_due occurrence that waited for the queue does not blame a switched-off server', () => {
    setup(missedRun({ trigger_detail: { ...missedRun().trigger_detail, kind: 'before_due', pending: true } }))
    const reason = document.querySelector('.v3-auto-run__reason').textContent
    expect(reason).toContain('Esperou vaga na fila por mais de 24 h e foi descartada.')
    expect(reason).not.toContain('desligado')
  })

  it('previous_run_active explains the skip, counts the repeats and links to the running one', () => {
    const data = setup(overlapRun())
    expect(document.querySelector('.v3-auto-run__reason').textContent).toContain('A execução anterior ainda não terminou.')
    expect(document.querySelector('.v3-auto-run').textContent).toContain('4 vezes na última hora')
    fireEvent.click(screen.getByRole('button', { name: 'Ver a execução' }))
    expect(data.go).toHaveBeenCalledWith('/automations/runs?run=run-overlap')
  })

  it('schedule_skipped_missed offers to edit the automation and goes to it', () => {
    const data = setup(overlapRun({ id: 'run-skip', failure_kind: 'schedule_skipped_missed' }))
    fireEvent.click(screen.getByRole('button', { name: 'Editar a automação' }))
    expect(data.go).toHaveBeenCalledWith('/automations/1')
  })

  it('timezone_unavailable points at the automation, never a chat', () => {
    setup(missedRun({ failure_kind: 'timezone_unavailable' }))
    expect(document.querySelector('.v3-auto-run__reason').textContent).toContain('O servidor está sem fuso horário. A automação não dispara.')
    expect(screen.queryByRole('button', { name: 'Abrir chat' })).toBeNull()
  })

  it('a time run without trigger_detail still renders (an older server)', () => {
    expect(() => setup(scheduledRun({ trigger_detail: undefined }))).not.toThrow()
  })

  it('does not throw for a skipped run whose zone the browser cannot read (C78)', () => {
    noteServerZone('Nowhere/Nothing')
    expect(() => setup(lateScheduledRun())).not.toThrow()
    detailsOpen()
    expect(screen.getByLabelText('Do horário').textContent).toMatch(/Ocorrência/)
  })
})
