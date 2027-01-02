import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import SchedulePreview from './SchedulePreview.jsx'
import { DUE_PREVIEW, SCHEDULE_PREVIEW } from './automationsFixtures.js'
import { noteServerNow, noteServerZone, resetServerClock } from './serverClock.js'

const SERVER_NOW = 1797178018
// Known: these texts are the ones of a device in the zone of the server; elsewhere "(hora do servidor)" comes along.
const inAnotherZone = new Date(SERVER_NOW * 1000).getTimezoneOffset() !== 180

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date(SERVER_NOW * 1000))
})
afterEach(() => {
  cleanup()
  resetServerClock()
  vi.useRealTimers()
})

const preview = (extra = {}) => ({ status: 'ready', data: SCHEDULE_PREVIEW, refusal: null, retry: vi.fn(), ...extra })

describe('SchedulePreview', () => {
  it('asks the person to complete the fields while the rule is incomplete or idle', () => {
    render(<SchedulePreview preview={preview({ status: 'incomplete', data: null })} kind="daily" />)
    expect(screen.getByText('Complete os campos para ver os próximos disparos.')).toBeTruthy()
    cleanup()
    render(<SchedulePreview preview={preview({ status: 'idle', data: null })} kind="daily" />)
    expect(screen.getByText('Complete os campos para ver os próximos disparos.')).toBeTruthy()
  })

  it.skipIf(inAnotherZone)('lists the next fires in the server zone, with the year and how long until each', () => {
    render(<SchedulePreview preview={preview()} kind="daily" />)
    const list = screen.getByRole('list', { name: 'Próximos disparos' })
    const items = list.querySelectorAll('li')
    expect(items).toHaveLength(2)
    expect(items[0].textContent).toBe('seg, 14/12/2026 às 09:00 · em 19 h 54 min')
    expect(screen.getByRole('heading', { name: 'Próximos disparos' })).toBeTruthy()
  })

  it('is not a live region: the only alert is the network error', () => {
    const { container } = render(<SchedulePreview preview={preview()} kind="daily" />)
    expect(container.querySelector('[role="alert"], [role="status"], [aria-live]')).toBeNull()
  })

  it('says there are no fires ahead, with the wording of the kind', () => {
    render(<SchedulePreview preview={preview({ data: { ...SCHEDULE_PREVIEW, next: [] } })} kind="once" />)
    expect(screen.getByText('Nenhum disparo pela frente.')).toBeTruthy()
    cleanup()
    render(<SchedulePreview preview={preview({ data: { ...SCHEDULE_PREVIEW, next: [] } })} kind="before_due" />)
    expect(screen.getByText('Nenhum card casa com a regra agora.')).toBeTruthy()
  })

  it('says a nonexistent hour was moved (spring-forward gap) and drops the relative time', () => {
    const data = { ...SCHEDULE_PREVIEW, next: [{ at: 1797249600, local: '2026-12-14T03:00:00-02:00', dst: 'gap' }] }
    render(<SchedulePreview preview={preview({ data })} kind="daily" at="02:30" />)
    const item = screen.getByRole('list', { name: 'Próximos disparos' }).querySelector('li')
    expect(item.textContent).toContain('ajustado (02:30 não existe neste dia)')
    expect(item.textContent).not.toMatch(/em \d/)
  })

  it('says an hour that happens twice fires on the first', () => {
    const data = { ...SCHEDULE_PREVIEW, next: [{ at: 1797249600, local: '2026-12-14T01:30:00-02:00', dst: 'fold' }] }
    render(<SchedulePreview preview={preview({ data })} kind="daily" at="01:30" />)
    expect(screen.getByText(/acontece duas vezes neste dia; dispara na primeira/)).toBeTruthy()
  })

  it('shows the cards that enter now, the ones already past, the overflow and the unreadable due dates', () => {
    const cards = {
      count: 14, invalid_due_dates: 2,
      sample: [
        { id: 1, title: 'Late one', fire_at: SERVER_NOW - 60, local: '2026-12-13T08:59:00-03:00' },
        ...Array.from({ length: 11 }, (_, index) => ({ id: 10 + index, title: `Card ${index}`, fire_at: SERVER_NOW + 3600, local: '2026-12-13T10:00:00-03:00' })),
      ],
    }
    render(<SchedulePreview preview={preview({ data: { ...DUE_PREVIEW, cards } })} kind="before_due" />)
    expect(screen.getByText('14 cards entram agora.')).toBeTruthy()
    const list = screen.getByRole('list', { name: 'Cards que entram agora' })
    expect(list.querySelectorAll('li')).toHaveLength(10)
    expect(list.querySelector('li').textContent).toBe('#1 · Late one · já passou, não dispara.')
    expect(screen.getByText('e mais 4')).toBeTruthy()
    expect(screen.getByText('2 cards têm prazo em formato que não entendo e ficam de fora.')).toBeTruthy()
  })

  it('uses the singular for one card', () => {
    const cards = { count: 1, invalid_due_dates: 1, sample: [{ id: 5, title: 'Only', fire_at: SERVER_NOW + 60, local: '2026-12-13T10:00:00-03:00' }] }
    render(<SchedulePreview preview={preview({ data: { ...DUE_PREVIEW, cards } })} kind="before_due" />)
    expect(screen.getByText('1 card entra agora.')).toBeTruthy()
    expect(screen.getByText('1 card tem prazo em formato que não entendo e fica de fora.')).toBeTruthy()
  })

  it('without a server zone offers to fix it instead of a list, and the button calls onFixZone', () => {
    const onFixZone = vi.fn()
    const data = { ...SCHEDULE_PREVIEW, next: [], problems: [{ code: 'timezone_unavailable' }] }
    render(<SchedulePreview preview={preview({ data })} kind="daily" onFixZone={onFixZone} />)
    expect(screen.getByText(/Sem prévia: o fuso do servidor não está disponível/)).toBeTruthy()
    expect(screen.queryByRole('list', { name: 'Próximos disparos' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Corrigir fuso' }))
    expect(onFixZone).toHaveBeenCalled()
  })

  it('shows the refusal of the server in words (a date in the past)', () => {
    render(<SchedulePreview preview={preview({ status: 'refused', data: null, refusal: { code: 'schedule_in_past', field: 'trigger_config.date' } })} kind="once" />)
    expect(screen.getByText(/passou|passado/i)).toBeTruthy()
  })

  it('a failed first read is an alert with a retry; a failed re-read keeps the old list and adds the alert', () => {
    const retry = vi.fn()
    render(<SchedulePreview preview={preview({ status: 'failed', data: null, retry })} kind="daily" />)
    expect(screen.getByRole('alert').textContent).toContain('Não consegui calcular a prévia.')
    fireEvent.click(screen.getByRole('button', { name: 'Tentar de novo' }))
    expect(retry).toHaveBeenCalledTimes(1)
    cleanup()
    render(<SchedulePreview preview={preview({ status: 'failed', retry })} kind="daily" />)
    expect(screen.getByRole('list', { name: 'Próximos disparos' })).toBeTruthy()
    expect(screen.getByRole('alert').textContent).toContain('Não consegui calcular a prévia.')
  })

  it('marks the section busy and dims the old list while a new one is being asked for', () => {
    const { container } = render(<SchedulePreview preview={preview({ status: 'loading' })} kind="daily" />)
    expect(container.querySelector('section').getAttribute('aria-busy')).toBe('true')
    expect(container.querySelector('.v3-auto-preview__dim')).not.toBeNull()
    expect(screen.getByRole('list', { name: 'Próximos disparos' })).toBeTruthy()
  })

  it('shows "Calculando…" on a first read and no busy flag once it is ready', () => {
    const { container } = render(<SchedulePreview preview={preview({ status: 'loading', data: null })} kind="daily" />)
    expect(screen.getByText('Calculando…')).toBeTruthy()
    cleanup()
    const ready = render(<SchedulePreview preview={preview()} kind="daily" />)
    expect(ready.container.querySelector('section').hasAttribute('aria-busy')).toBe(false)
    expect(container).toBeTruthy()
  })

  it('follows the server clock, not the device (device 2 h ahead: "em 19 h 54 min" stays right)', () => {
    vi.setSystemTime(new Date((SERVER_NOW + 7200) * 1000))
    noteServerNow(SERVER_NOW)
    render(<SchedulePreview preview={preview()} kind="daily" />)
    expect(screen.getByRole('list', { name: 'Próximos disparos' }).querySelector('li').textContent).toMatch(/em 19 h 54 min$/)
  })

  it('does not throw for a zone name the browser cannot read (C78)', () => {
    noteServerZone('Nowhere/Nothing')
    const data = { ...SCHEDULE_PREVIEW, next: [{ at: 1797249600, dst: 'normal' }] }
    expect(() => render(<SchedulePreview preview={preview({ data })} kind="daily" />)).not.toThrow()
    expect(screen.getByRole('list', { name: 'Próximos disparos' }).querySelector('li').textContent).toMatch(/às \d{2}:\d{2}/)
  })
})

describe('SchedulePreview, the card folder without a filter (lot 3.5)', () => {
  const withProjects = {
    ...DUE_PREVIEW,
    cards: { ...DUE_PREVIEW.cards, sample: DUE_PREVIEW.cards.sample.map((card, index) => ({ ...card, project_ref: index === 0 ? 'cliente/site' : null })) },
  }

  it('names the project of each card when the rule watches every project', () => {
    render(<SchedulePreview preview={preview({ data: withProjects })} kind="before_due" allProjects projectName={(key) => (key === 'cliente/site' ? 'Site' : null)} />)
    const items = screen.getByRole('list', { name: 'Cards que entram agora' }).querySelectorAll('li')
    expect(items[0].textContent).toMatch(/^#406 · B9 prazo em 3 dias · Pasta Site · /)
    expect(items[1].textContent).not.toMatch(/Pasta/)  // the answer did not say its project: the line stays as before
  })

  it('keeps the lines as before with a filter', () => {
    render(<SchedulePreview preview={preview({ data: withProjects })} kind="before_due" />)
    const items = screen.getByRole('list', { name: 'Cards que entram agora' }).querySelectorAll('li')
    expect(items[0].textContent).not.toMatch(/Pasta/)
  })
})
