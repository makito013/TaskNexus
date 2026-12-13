import { describe, it, expect } from 'vitest'
import { RUN_FILTERS, filterOfStatus, hasPendingAttention, needsAttention, sortRuns, stateOf } from './runStates.js'
import { countUnseenAttention } from './runsSeen.js'
import { run } from './automationsFixtures.js'

describe('runStates (phase 2)', () => {
  it('keeps the labels of the phase 1 for the two states the phase reaches', () => {
    expect(stateOf('waiting_retry').label).toBe('Em espera')
    expect(stateOf('skipped').label).toBe('Pulada')
  })

  it('orders running, queued, waiting by the earliest next attempt, attention, then the rest', () => {
    const runs = [
      run({ id: 'ended', status: 'succeeded', queued_at: 9 }),
      run({ id: 'skip', status: 'skipped', queued_at: 8 }),
      run({ id: 'late', status: 'waiting_retry', next_attempt_at: 500, queued_at: 1 }),
      run({ id: 'attn', status: 'failed', queued_at: 3 }),
      run({ id: 'early', status: 'waiting_retry', next_attempt_at: 100, queued_at: 2 }),
      run({ id: 'queued', status: 'queued', queued_at: 5 }),
      run({ id: 'running', status: 'running', queued_at: 4 }),
      run({ id: 'notice', status: 'succeeded', queued_at: 1, attention_at: 7 }),
    ]
    expect(sortRuns(runs).map((item) => item.id)).toEqual(['running', 'queued', 'early', 'late', 'attn', 'notice', 'ended', 'skip'])
  })

  it('filters waiting and skipped, and skipped is part of the ended ones', () => {
    const test = (id, item) => RUN_FILTERS.find((filter) => filter.id === id).test(item)
    expect(test('waiting', run({ status: 'waiting_retry' }))).toBe(true)
    expect(test('waiting', run({ status: 'queued' }))).toBe(false)
    expect(test('skipped', run({ status: 'skipped' }))).toBe(true)
    expect(test('ended', run({ status: 'skipped' }))).toBe(true)
    expect(RUN_FILTERS.map((filter) => filter.label)).toEqual(['Todas', 'Em andamento', 'Em espera', 'Pedem atenção', 'Puladas', 'Encerradas'])
  })

  it('reads the status of an address', () => {
    expect(filterOfStatus('waiting_retry')).toBe('waiting')
    expect(filterOfStatus('skipped')).toBe('skipped')
    expect(filterOfStatus('running')).toBeNull()
    expect(filterOfStatus(null)).toBeNull()
  })

  it('counts a notice as attention until it is cleared, and never a skipped run', () => {
    const notice = run({ status: 'succeeded', attention_at: 5 })
    expect(hasPendingAttention(notice)).toBe(true)
    expect(needsAttention(notice)).toBe(true)
    expect(needsAttention(run({ status: 'skipped', attention_at: 5 }))).toBe(false)
    expect(needsAttention(run({ status: 'skipped' }))).toBe(false)
    const runs = [notice, run({ status: 'failed', ended_at: 100 }), run({ status: 'failed', ended_at: 100, attention_at: 3 }), run({ status: 'skipped', ended_at: 100 })]
    expect(countUnseenAttention(runs, 0)).toBe(3)
    expect(countUnseenAttention(runs, 200)).toBe(2)
  })
})
