import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { AutomationsProvider } from './AutomationsContext.jsx'
import RunRow from './RunRow.jsx'
import { automation, scheduleAutomation } from './automationsFixtures.js'
import { dueRun, lateScheduledRun, missedRun, overlapRun, scheduledRun } from './scheduleRunFixtures.js'
import { noteServerZone, resetServerClock } from './serverClock.js'

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date(1797260000 * 1000))
  noteServerZone('America/Sao_Paulo')
})
afterEach(() => {
  cleanup()
  resetServerClock()
  vi.useRealTimers()
})

function setup(item, { automations = [automation({ id: 12, name: 'Relatório diário' })] } = {}) {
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
  it('names the origin by the rule of the snapshot', () => {
    setup(scheduledRun({ automation_snapshot: { trigger_config: { kind: 'daily', at: '09:00' } } }))
    expect(document.querySelector('.v3-auto-run').textContent).toContain('Automático · Todo dia às 09:00')
  })

  it('falls back to a plain origin when the snapshot carries no rule', () => {
    setup(scheduledRun())
    expect(document.querySelector('.v3-auto-run').textContent).toContain('Automático · ')
    expect(document.querySelector('.v3-auto-run').textContent).not.toMatch(/undefined|null/)
  })

  it('shows the due date and the card of a before_due run', () => {
    setup(dueRun({ automation_snapshot: { trigger_config: { kind: 'before_due', days_before: 2 } } }), { automations: [scheduleAutomation('before_due')] })
    const text = document.querySelector('.v3-auto-run').textContent
    expect(text).toContain('2 dias antes do prazo (2026-12-17)')
    expect(text).toContain('card #132')
  })

  it('the "Do horário" facts are inside the detail: the occurrence in the server zone', () => {
    setup(scheduledRun())
    expect(screen.queryByRole('term', { name: 'Ocorrência' })).toBeNull()
    detailsOpen()
    const facts = screen.getByLabelText('Do horário')
    expect(facts.textContent).toContain('Ocorrência')
    expect(facts.textContent).toContain('seg, 14/12 às 09:00')
    expect(facts.textContent).not.toContain('Atraso')
  })

  it('says a run that went late: when it started and how late, and the gathered occurrences', () => {
    setup(lateScheduledRun())
    detailsOpen()
    const facts = screen.getByLabelText('Do horário').textContent
    expect(facts).toMatch(/Rodou às \d{2}:\d{2}, 3 h 3 min depois/)
    expect(facts).toContain('Reuniu 2 ocorrências perdidas numa só execução')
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
    expect(data.go).toHaveBeenCalledWith('/automations/12')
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
