import { fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { resetServerClock } from '../automations/serverClock.js'
import ScheduleBlock, { lastRunLine, sortSchedules } from './ScheduleBlock.jsx'

const now = Date.now() / 1000
const item = (extra) => ({
  automation_id: 1, name: 'Relatório', kind: 'daily', state: 'armed', next_fire_at: now + 600, pending_count: 0, last_fired_at: null, last_run: null, ...extra,
})

afterEach(() => resetServerClock())

describe('ScheduleBlock', () => {
  it('renders nothing when the server sent no schedules', () => {
    const { container } = render(<ScheduleBlock schedules={null} onOpenAutomation={() => {}} onCreate={() => {}} />)
    expect(container.innerHTML).toBe('')
  })

  it('is closed by default with the summary already saying how many are on', () => {
    const { container } = render(<ScheduleBlock schedules={[item({}), item({ automation_id: 2, state: 'paused' })]} onOpenAutomation={() => {}} onCreate={() => {}} />)
    expect(container.querySelector('details').open).toBe(false)
    expect(screen.getByRole('heading', { name: 'Agendamentos' })).toBeTruthy()
    expect(container.querySelector('summary').textContent).toMatch(/1 ligado/)
  })

  it('orders problem, then next to fire, then paused, then done', () => {
    const ordered = sortSchedules([
      item({ automation_id: 1, state: 'done' }), item({ automation_id: 2, state: 'paused' }),
      item({ automation_id: 3, next_fire_at: now + 900 }), item({ automation_id: 4, next_fire_at: now + 100 }), item({ automation_id: 5, state: 'problem' }),
    ])
    expect(ordered.map((entry) => entry.automation_id)).toEqual([5, 4, 3, 2, 1])
  })

  it('says what the last run did, and leaves the line out for an older server', () => {
    expect(lastRunLine(item({}))).toBeNull()
    expect(lastRunLine(item({ last_run: { status: 'skipped', failure_kind: 'schedule_missed', occurrence_at: 0, ended_at: 26 * 3600 } }))).toBe('Último: disparo perdido (servidor desligado, 26 h)')
  })

  it('opens the automation from the keyboard', () => {
    const onOpen = vi.fn()
    const { container } = render(<ScheduleBlock schedules={[item({})]} onOpenAutomation={onOpen} onCreate={() => {}} />)
    container.querySelector('details').open = true
    fireEvent.click(screen.getByRole('button', { name: 'Abrir a automação Relatório' }))
    expect(onOpen).toHaveBeenCalledWith(1)
  })

  it('shows the empty message with a way to create one', () => {
    const onCreate = vi.fn()
    const { container } = render(<ScheduleBlock schedules={[]} onOpenAutomation={() => {}} onCreate={onCreate} />)
    container.querySelector('details').open = true
    expect(screen.getByText('Nenhum agendamento ligado.')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: /Criar uma automação/ }))
    expect(onCreate).toHaveBeenCalled()
  })
})

describe('ScheduleBlock: a run skipped after it already tried', () => {
  it('does not say the run never opened', () => {
    const line = lastRunLine(item({ last_run: { status: 'skipped', failure_kind: 'card_left_column', attempt_count: 1 } }))
    expect(line).toContain('antes da nova tentativa')
    expect(line).not.toContain('antes de a execução abrir')
  })
})
