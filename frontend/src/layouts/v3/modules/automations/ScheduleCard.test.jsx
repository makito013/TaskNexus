import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'

vi.mock('./useSchedulePreview.js', () => ({ useSchedulePreview: () => ({ status: 'incomplete', data: null, refusal: null, retry: vi.fn() }) }))
vi.mock('./useServerClock.js', () => ({ useServerClock: () => 0 }))
const { default: ScheduleCard } = await import('./ScheduleCard.jsx')
const { CAPABILITIES, SCHEDULE_INFO } = await import('./automationsFixtures.js')
const { emptyForm } = await import('./editorModel.js')
const { emptySchedule } = await import('./scheduleModel.js')

afterEach(() => cleanup())

const scheduleInfo = { status: 'ready', info: SCHEDULE_INFO, saving: false, refetch: vi.fn(), save: vi.fn() }
const READY_COLUMNS = [
  { slug: 'a_fazer', label: 'A fazer', isDone: false },
  { slug: 'review', label: 'Review', isDone: false },
  { slug: 'feito', label: 'Feito', isDone: true },
]

function setup({ kind = 'daily', schedule = {}, agentKind = 'claude', columns = { status: 'ready', columns: READY_COLUMNS } } = {}) {
  const form = { ...emptyForm(CAPABILITIES), triggerEvent: kind, enabled: true, schedule: { ...emptySchedule(CAPABILITIES), ...schedule } }
  const props = {
    form, capabilities: CAPABILITIES, agentKind, saved: null, dirty: true, projectName: 'tasknexus', scheduleInfo, columns, toast: { push: vi.fn(), dismiss: vi.fn() },
    problemOf: () => undefined, onEnabledChange: vi.fn(), onSchedule: vi.fn(),
  }
  render(<ScheduleCard {...props} />)
  return props
}

describe('ScheduleCard weekly', () => {
  it('toggles a weekday on, keeping the days sorted', () => {
    const props = setup({ kind: 'weekly', schedule: { weekdays: [1, 5] } })
    fireEvent.click(screen.getByRole('checkbox', { name: 'Dia da semana: quarta-feira' }))
    expect(props.onSchedule).toHaveBeenCalledWith({ weekdays: [1, 3, 5] })
  })

  it('toggles a marked weekday off', () => {
    const props = setup({ kind: 'weekly', schedule: { weekdays: [1, 3, 5] } })
    expect(screen.getByRole('checkbox', { name: 'Dia da semana: quarta-feira' }).checked).toBe(true)
    fireEvent.click(screen.getByRole('checkbox', { name: 'Dia da semana: quarta-feira' }))
    expect(props.onSchedule).toHaveBeenCalledWith({ weekdays: [1, 5] })
  })

  it('selects Monday to Friday with the "Dias úteis" shortcut', () => {
    const props = setup({ kind: 'weekly', schedule: { weekdays: [6, 7] } })
    fireEvent.click(screen.getByRole('button', { name: 'Dias úteis' }))
    expect(props.onSchedule).toHaveBeenCalledWith({ weekdays: [1, 2, 3, 4, 5] })
  })

  it('shows the problem of the weekdays on the grid', () => {
    setup({ kind: 'weekly' })
    expect(screen.getAllByRole('checkbox', { name: /^Dia da semana:/ })).toHaveLength(7)
    cleanup()
    const problemOf = (field) => (field === 'trigger_config.weekdays' ? 'Marque pelo menos um dia.' : undefined)
    const form = { ...emptyForm(CAPABILITIES), triggerEvent: 'weekly', enabled: true, schedule: emptySchedule(CAPABILITIES) }
    render(<ScheduleCard form={form} capabilities={CAPABILITIES} agentKind="claude" saved={null} dirty scheduleInfo={scheduleInfo} columns={{ status: 'ready', columns: [] }} toast={{}} problemOf={problemOf} onEnabledChange={vi.fn()} onSchedule={vi.fn()} />)
    expect(screen.getByText('Marque pelo menos um dia.')).toBeTruthy()
    expect(screen.getByRole('checkbox', { name: 'Dia da semana: segunda-feira' }).getAttribute('aria-invalid')).toBe('true')
  })
})

describe('ScheduleCard before_due column filter', () => {
  it('lists the columns but the done one, and toggles a column', () => {
    const props = setup({ kind: 'before_due', schedule: { columns: ['review'] } })
    expect(screen.queryByRole('checkbox', { name: 'Feito' })).toBeNull()
    expect(screen.getByRole('checkbox', { name: 'Review' }).checked).toBe(true)
    fireEvent.click(screen.getByRole('checkbox', { name: 'A fazer' }))
    expect(props.onSchedule).toHaveBeenCalledWith({ columns: ['review', 'a_fazer'] })
    fireEvent.click(screen.getByRole('checkbox', { name: 'Review' }))
    expect(props.onSchedule).toHaveBeenCalledWith({ columns: [] })
  })

  it('lists every column when none of them is the done one, with the "all columns" help', () => {
    setup({ kind: 'before_due', columns: { status: 'ready', columns: READY_COLUMNS.filter((column) => !column.isDone) } })
    expect(screen.getByRole('checkbox', { name: 'A fazer' })).toBeTruthy()
    expect(screen.getByRole('checkbox', { name: 'Review' })).toBeTruthy()
    expect(screen.getByText('Sem nenhuma marcada, vale para todas as colunas, menos a concluída.')).toBeTruthy()
  })

  it('shows only the done column as nothing to filter on: no checkbox in the filter', () => {
    setup({ kind: 'before_due', columns: { status: 'ready', columns: [READY_COLUMNS[2]] } })
    const filter = screen.getByRole('group', { name: 'Colunas (opcional)' })
    expect(filter.querySelectorAll('input[type="checkbox"]')).toHaveLength(0)
  })

  it('flags a filtered column that no longer exists, and lets it be unmarked', () => {
    const props = setup({ kind: 'before_due', schedule: { columns: ['sumiu'] } })
    const gone = screen.getByRole('checkbox', { name: /“sumiu” \(não existe mais\)/ })
    expect(gone.checked).toBe(true)
    fireEvent.click(gone)
    expect(props.onSchedule).toHaveBeenCalledWith({ columns: [] })
  })

  it('does not flag a column as gone while the columns are loading, and says so', () => {
    setup({ kind: 'before_due', schedule: { columns: ['sumiu'] }, columns: { status: 'loading', columns: [] } })
    expect(screen.getByText('Carregando as colunas…')).toBeTruthy()
    expect(screen.queryByText(/não existe mais/)).toBeNull()
  })

  it('tells when the columns could not be read', () => {
    setup({ kind: 'before_due', columns: { status: 'failed', columns: [] } })
    expect(screen.getByRole('alert').textContent).toBe('Não consegui carregar as colunas do Board.')
  })
})

describe('ScheduleCard interval and terminal burst warning', () => {
  const WARNING = /Cada execução abre um terminal novo/

  it('warns with the count per day for a terminal below 60 minutes', () => {
    setup({ kind: 'interval', agentKind: 'terminal', schedule: { everyValue: '30', everyUnit: 'min' } })
    const note = screen.getByRole('note')
    expect(note.textContent).toContain('Cada execução abre um terminal novo: a cada 30 min são até 48 por dia. Se o comando deixar processos para trás, eles se acumulam.')
  })

  it('floors the count per day', () => {
    setup({ kind: 'interval', agentKind: 'terminal', schedule: { everyValue: '25', everyUnit: 'min' } })
    expect(screen.getByText(/a cada 25 min são até 57 por dia/)).toBeTruthy()
  })

  it('does not warn at 60 minutes, in hours, or when the unit makes it 60 or more', () => {
    setup({ kind: 'interval', agentKind: 'terminal', schedule: { everyValue: '60', everyUnit: 'min' } })
    expect(screen.queryByText(WARNING)).toBeNull()
    cleanup()
    setup({ kind: 'interval', agentKind: 'terminal', schedule: { everyValue: '1', everyUnit: 'h' } })
    expect(screen.queryByText(WARNING)).toBeNull()
  })

  it('warns at 59 minutes', () => {
    setup({ kind: 'interval', agentKind: 'terminal', schedule: { everyValue: '59', everyUnit: 'min' } })
    expect(screen.getByText(WARNING)).toBeTruthy()
  })

  it('does not warn for an agent that is not the terminal, or while the interval is empty or zero', () => {
    setup({ kind: 'interval', agentKind: 'claude', schedule: { everyValue: '30', everyUnit: 'min' } })
    expect(screen.queryByText(WARNING)).toBeNull()
    cleanup()
    setup({ kind: 'interval', agentKind: 'terminal', schedule: { everyValue: '', everyUnit: 'min' } })
    expect(screen.queryByText(WARNING)).toBeNull()
    cleanup()
    setup({ kind: 'interval', agentKind: 'terminal', schedule: { everyValue: '0', everyUnit: 'min' } })
    expect(screen.queryByText(WARNING)).toBeNull()
  })

  it('does not warn for a daily rule of a terminal', () => {
    setup({ kind: 'daily', agentKind: 'terminal' })
    expect(screen.queryByText(WARNING)).toBeNull()
  })

  it('sends the trimmed number and the unit that were typed', () => {
    const props = setup({ kind: 'interval' })
    fireEvent.change(screen.getByLabelText('A cada'), { target: { value: ' 45 ' } })
    expect(props.onSchedule).toHaveBeenCalledWith({ everyValue: '45' })
    fireEvent.change(screen.getByLabelText('Unidade do intervalo'), { target: { value: 'h' } })
    expect(props.onSchedule).toHaveBeenCalledWith({ everyUnit: 'h' })
  })
})

describe('ScheduleCard "Pular perdidos"', () => {
  it('sends skipMissed true when marked and false when unmarked', () => {
    const props = setup({ kind: 'daily', schedule: { skipMissed: false } })
    const box = screen.getByRole('checkbox', { name: /Pular perdidos/ })
    expect(box.checked).toBe(false)
    fireEvent.click(box)
    expect(props.onSchedule).toHaveBeenCalledWith({ skipMissed: true })
    cleanup()
    const marked = setup({ kind: 'daily', schedule: { skipMissed: true } })
    const checked = screen.getByRole('checkbox', { name: /Pular perdidos/ })
    expect(checked.checked).toBe(true)
    fireEvent.click(checked)
    expect(marked.onSchedule).toHaveBeenCalledWith({ skipMissed: false })
  })

  it('mentions the queue only for before_due, the kind with a card', () => {
    setup({ kind: 'before_due' })
    expect(screen.getByText(/Não vale para cards que esperam vaga na fila/)).toBeTruthy()
    cleanup()
    setup({ kind: 'daily' })
    expect(screen.queryByText(/Não vale para cards que esperam vaga na fila/)).toBeNull()
  })

  it('tells about the skipped next fire only when there is no card', () => {
    const skipped = /o próximo disparo é pulado, para não rodar duas ao mesmo tempo/
    setup({ kind: 'daily' })
    expect(screen.getByText(skipped)).toBeTruthy()
    cleanup()
    setup({ kind: 'before_due' })
    expect(screen.queryByText(skipped)).toBeNull()
  })
})
