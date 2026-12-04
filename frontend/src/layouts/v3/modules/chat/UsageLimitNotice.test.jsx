import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest'
import { act, cleanup, render, screen } from '@testing-library/react'
import UsageLimitNotice from './UsageLimitNotice.jsx'
import { formatRemaining, limitLabel, limitWindowTitle, periodTitle, usageTone } from './usageFormat.js'

// A local wall clock (the notice formats in the browser's time zone): 2026-12-03 22:00.
const NOW = new Date(2026, 11, 3, 22, 0).getTime()
const limit = (overrides = {}) => ({
  window: '5-hour', resets: '2:10am', timeZone: 'America/Sao_Paulo', resetsAt: new Date(2026, 11, 4, 2, 10).getTime(), exact: false,
  ...overrides,
})

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(NOW)
})
afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

describe('UsageLimitNotice', () => {
  it('says which limit was hit and when it resets', () => {
    render(<UsageLimitNotice limit={limit()} />)

    const notice = screen.getByRole('status')
    expect(notice.textContent).toContain('Limite de 5 horas atingido')
    expect(notice.textContent).toContain('Volta amanhã às 02:10 · em 4h 10min')
  })

  it('keeps the countdown out of what a screen reader announces', () => {
    render(<UsageLimitNotice limit={limit()} />)

    const countdown = screen.getByText('· em 4h 10min', { exact: false })
    expect(countdown.getAttribute('aria-hidden')).toBe('true')
    expect(countdown.textContent).toBe(' · em 4h 10min')
  })

  it('counts down and leaves by itself at the reset instant', () => {
    render(<UsageLimitNotice limit={limit({ resetsAt: NOW + 90 * 60000 })} />)
    expect(screen.getByRole('status').textContent).toContain('em 1h 30min')

    act(() => { vi.advanceTimersByTime(60 * 60000) })
    expect(screen.getByRole('status').textContent).toContain('em 30 min')

    act(() => { vi.advanceTimersByTime(30 * 60000) })
    expect(screen.queryByRole('status')).toBeNull()
  })

  it('shows nothing for a limit that already reset (a history from yesterday)', () => {
    render(<UsageLimitNotice limit={limit({ resetsAt: NOW - 1000 })} />)

    expect(screen.queryByRole('status')).toBeNull()
  })

  it('falls back to the CLI words when the reset instant is unknown', () => {
    render(<UsageLimitNotice limit={limit({ resetsAt: null, window: 'weekly', resets: 'Dec 7, 3am' })} />)

    expect(screen.getByRole('status').textContent).toBe('Limite semanal atingidoVolta: Dec 7, 3am (America/Sao_Paulo)')
  })

  it('shows nothing without a limit', () => {
    const { container } = render(<UsageLimitNotice limit={null} />)

    expect(container.innerHTML).toBe('')
  })
})

describe('usage labels', () => {
  it('translates the labels the CLI prints and keeps unknown ones', () => {
    expect(limitLabel('Current session')).toBe('Sessão atual')
    expect(limitLabel('Current week (all models)')).toBe('Semana (todos os modelos)')
    expect(limitLabel('Current week (Opus)')).toBe('Semana (Opus)')
    expect(limitLabel('Something new')).toBe('Something new')
    expect(periodTitle('Last 24h')).toBe('Últimas 24h')
    expect(periodTitle('Last 7d')).toBe('Últimos 7 dias')
    expect(limitWindowTitle('five_hour')).toBe('Limite de 5 horas atingido')
    expect(limitWindowTitle('seven_day_opus')).toBe('Limite semanal do Opus atingido')
    expect(limitWindowTitle(null)).toBe('Limite de uso atingido')
  })

  it('formats the time left and the tone of a bar', () => {
    expect(formatRemaining(20_000)).toBe('em 1 min')
    expect(formatRemaining(0)).toBe('em menos de 1 min')
    expect(formatRemaining(2 * 3600_000)).toBe('em 2h')
    expect(formatRemaining(50 * 3600_000)).toBe('em 2 dias')
    expect([usageTone(10), usageTone(75), usageTone(100)]).toEqual(['kan', 'fin', 'danger'])
  })
})
