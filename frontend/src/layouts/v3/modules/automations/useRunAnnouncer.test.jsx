import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, renderHook } from '@testing-library/react'
import { ANNOUNCE_EVERY_MS, useRunAnnouncer } from './useRunAnnouncer.js'
import { noteServerNow, noteServerZone, resetServerClock } from './serverClock.js'

const T0 = 1797178018
const skipped = (id, extra = {}) => ({
  id, automation_name: 'Relatório', status: 'skipped', failure_kind: 'schedule_missed', card_id: null, queued_at: T0 - 5, started_at: null, ended_at: T0 - 5, ...extra,
})
const running = (id) => ({ id, automation_name: 'Relatório', status: 'running', failure_kind: null, card_id: null, queued_at: T0 - 5, started_at: T0 - 5, ended_at: null })

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(new Date(T0 * 1000))
  noteServerZone('America/Sao_Paulo')
})
afterEach(() => {
  resetServerClock()
  vi.useRealTimers()
})

function mount(initial) {
  return renderHook(({ runs, ready }) => useRunAnnouncer(runs, ready), { initialProps: { runs: initial, ready: true } })
}

describe('useRunAnnouncer (C76: fresh follows the server clock)', () => {
  it('announces nothing for what the first read held', () => {
    const { result } = mount([skipped('a')])
    expect(result.current).toBe('')
  })

  it('does nothing while the list is not ready and takes the first ready one as the base', () => {
    const { result, rerender } = renderHook(({ runs, ready }) => useRunAnnouncer(runs, ready), { initialProps: { runs: [], ready: false } })
    rerender({ runs: [skipped('a')], ready: true })
    expect(result.current).toBe('')
    rerender({ runs: [skipped('a'), skipped('b')], ready: true })
    expect(result.current).toContain('foi pulada')
  })

  it('announces a skipped run that arrives fresh, with the reason in lower case', () => {
    const { result, rerender } = mount([running('a')])
    rerender({ runs: [running('a'), skipped('b', { failure_kind: 'previous_run_active' })], ready: true })
    expect(result.current).toBe('A execução de Relatório foi pulada: a execução anterior ainda não terminou.')
  })

  it('announces a run that turns skipped, once', () => {
    const { result, rerender } = mount([running('a')])
    rerender({ runs: [skipped('a')], ready: true })
    const first = result.current
    expect(first).toMatch(/foi pulada/)
    rerender({ runs: [skipped('a')], ready: true })
    expect(result.current).toBe(first)
  })

  it('does not announce an old skipped run that came with "load more" (older than 10 min)', () => {
    const { result, rerender } = mount([running('a')])
    rerender({ runs: [running('a'), skipped('old', { ended_at: T0 - 3 * 3600, queued_at: T0 - 3 * 3600 })], ready: true })
    expect(result.current).toBe('')
  })

  it('a device two hours AHEAD of the server still sees a fresh skipped run as fresh', () => {
    vi.setSystemTime(new Date((T0 + 7200) * 1000))
    noteServerNow(T0)
    const { result, rerender } = mount([running('a')])
    rerender({ runs: [running('a'), skipped('b')], ready: true })
    expect(result.current).toMatch(/foi pulada/)
  })

  it('a device two hours BEHIND the server does not make an old run look fresh', () => {
    vi.setSystemTime(new Date((T0 - 7200) * 1000))
    noteServerNow(T0)
    const { result, rerender } = mount([running('a')])
    rerender({ runs: [running('a'), skipped('old', { ended_at: T0 - 3600, queued_at: T0 - 3600 })], ready: true })
    expect(result.current).toBe('')
  })

  it('announces a run that enters the wait with the next attempt hour in the server zone', () => {
    const { result, rerender } = mount([running('a')])
    rerender({ runs: [{ ...running('a'), status: 'waiting_retry', next_attempt_at: T0 + 3600 }], ready: true })
    expect(result.current).toBe('A execução de Relatório entrou em espera. Nova tentativa às 14:06.')
  })

  it('names the card of a before_due run', () => {
    const { result, rerender } = mount([running('a')])
    rerender({ runs: [running('a'), skipped('b', { card_id: 132 })], ready: true })
    expect(result.current).toContain('A execução de Relatório (card #132) foi pulada')
  })

  it('says at most one sentence every 2 s, the newest wins', () => {
    const { result, rerender } = mount([running('a')])
    rerender({ runs: [running('a'), skipped('b', { failure_kind: 'previous_run_active' })], ready: true })
    expect(result.current).toMatch(/anterior ainda não terminou/)
    rerender({ runs: [running('a'), skipped('b', { failure_kind: 'previous_run_active' }), skipped('c', { failure_kind: 'queue_full' })], ready: true })
    expect(result.current).toMatch(/anterior ainda não terminou/)
    act(() => { vi.advanceTimersByTime(ANNOUNCE_EVERY_MS + 1) })
    expect(result.current).toMatch(/fila cheia/)
  })

  it('clears its timer on unmount', () => {
    const { rerender, unmount } = mount([running('a')])
    rerender({ runs: [running('a'), skipped('b')], ready: true })
    rerender({ runs: [running('a'), skipped('b'), skipped('c')], ready: true })
    expect(() => { unmount(); vi.advanceTimersByTime(5000) }).not.toThrow()
  })
})

describe('useRunAnnouncer: a run skipped after it already tried', () => {
  it('announces that it was not resumed', () => {
    const { result, rerender } = mount([running('a')])
    rerender({ runs: [skipped('a', { failure_kind: 'card_left_column', attempt_count: 1 })], ready: true })
    expect(result.current).toContain('antes da nova tentativa')
    expect(result.current).not.toContain('antes de a execução abrir')
  })
})

describe('useRunAnnouncer and the waits (card 443)', () => {
  const waiting = (extra = {}) => ({ ...running('a'), status: 'waiting_retry', next_attempt_at: T0 + 3600, ...extra })

  it('names the usage limit and when the run goes on', () => {
    const { result, rerender } = mount([running('a')])
    rerender({ runs: [waiting({ limit_wait: true })], ready: true })
    expect(result.current).toMatch(/^A execução de Relatório entrou em espera pelo limite de uso do Claude\. Continua .+ às \d{2}:\d{2}.*\.$/)
  })

  it('says nothing when a busy conversation puts the run back to wait', () => {
    const { result, rerender } = mount([running('a')])
    rerender({ runs: [waiting({ limit_wait: true, waiting_for_chat: true })], ready: true })
    expect(result.current).toBe('')
  })
})

describe('useRunAnnouncer and the pause (card 465)', () => {
  it('says that a run now waits for the answers of its card', () => {
    const { result, rerender } = mount([running('a')])
    rerender({ runs: [{ ...running('a'), status: 'waiting_answers' }], ready: true })
    expect(result.current).toBe('A execução de Relatório está esperando respostas no card.')
  })
})
