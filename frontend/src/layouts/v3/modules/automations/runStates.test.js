import { describe, it, expect } from 'vitest'
import viewCases from './runViewCases.json'
import { RUN_VIEWS, hasPendingAttention, naturalViewOf, needsAttention, sortRuns, stateOf, viewLabel, viewOf, viewOfParam, viewOfStatus } from './runStates.js'
import { countUnseenErrors, newestErrorEnd } from './runsSeen.js'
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
      run({ id: 'failed', status: 'failed', queued_at: 3 }),
      run({ id: 'early', status: 'waiting_retry', next_attempt_at: 100, queued_at: 2 }),
      run({ id: 'queued', status: 'queued', queued_at: 5 }),
      run({ id: 'running', status: 'running', queued_at: 4 }),
      run({ id: 'notice', status: 'succeeded', queued_at: 1, attention_at: 7 }),
    ]
    expect(sortRuns(runs).map((item) => item.id)).toEqual(['running', 'queued', 'early', 'late', 'notice', 'ended', 'skip', 'failed'])
  })

  it('counts a notice as attention until it is cleared or the run is triaged, and never a skipped run', () => {
    const notice = run({ status: 'succeeded', attention_at: 5 })
    expect(hasPendingAttention(notice)).toBe(true)
    expect(needsAttention(notice)).toBe(true)
    expect(hasPendingAttention(run({ status: 'succeeded', attention_at: 5, triage: 'done' }))).toBe(false)
    expect(needsAttention(run({ status: 'skipped', attention_at: 5 }))).toBe(false)
  })
})

describe('the tab of a run', () => {
  it.each(viewCases.map((item) => [item.name, item]))('%s', (_name, { view, status, triage, attention_at, triaged_at }) => {
    expect(viewOf({ status, triage, attention_at, triaged_at })).toBe(view)
  })

  it('the table covers every status and every tab', () => {
    expect(new Set(viewCases.map((item) => item.status)).size).toBe(10)
    expect(new Set(viewCases.map((item) => item.view))).toEqual(new Set(RUN_VIEWS.map((item) => item.id)))
  })

  it('a run without the field `triage` counts as not triaged', () => {
    expect(viewOf({ status: 'succeeded_with_warnings' })).toBe('attention')
    expect(viewOf({ status: 'failed' })).toBe('errors')
    expect(viewOf({ status: 'succeeded', attention_at: 5 })).toBe('attention')
  })

  it('says where a triaged run goes back to', () => {
    expect(naturalViewOf(run({ status: 'succeeded_with_warnings', triage: 'done' }))).toBe('attention')
    expect(naturalViewOf(run({ status: 'failed', attention_at: 5, triage: 'done' }))).toBe('attention')
    expect(naturalViewOf(run({ status: 'failed', triage: 'done' }))).toBe('errors')
  })

  it('reads the tab of an address', () => {
    expect(['active', 'attention', 'errors', 'done'].map(viewOfParam)).toEqual(['active', 'attention', 'errors', 'done'])
    expect(viewOfParam('bogus')).toBe('active')
    expect(viewOfParam(null)).toBeNull()
    expect(viewOfStatus('waiting_retry')).toBe('active')
    expect(viewOfStatus('skipped')).toBe('done')
    expect(viewOfStatus('failed')).toBe('errors')
    expect(viewOfStatus('interrupted')).toBe('errors')
    expect(viewOfStatus('succeeded_with_warnings')).toBe('attention')
    expect(viewOfStatus('bogus')).toBeNull()
    expect(viewOfStatus(null)).toBeNull()
  })

  it('names the four tabs in order', () => {
    expect(RUN_VIEWS.map((item) => viewLabel(item.id))).toEqual(['Em andamento', 'Pedem atenção', 'Erros', 'Concluídas'])
  })
})

describe('the failures this device has not seen', () => {
  const runs = [
    run({ status: 'failed', ended_at: 100 }),
    run({ status: 'interrupted', ended_at: 150 }),
    run({ status: 'failed', ended_at: 900, attention_at: 3 }),
    run({ status: 'failed', ended_at: 900, triage: 'error' }),
    run({ status: 'succeeded_with_warnings', ended_at: 900 }),
  ]
  it('counts only the plain failures after the mark', () => {
    expect(countUnseenErrors(runs, { at: 0, byId: {} })).toBe(2)
    expect(countUnseenErrors(runs, { at: 100, byId: {} })).toBe(1)
    expect(countUnseenErrors(runs, { at: 150, byId: {} })).toBe(0)
  })
  it('the mark goes to the newest of them', () => {
    expect(newestErrorEnd(runs)).toBe(150)
    expect(newestErrorEnd([])).toBe(0)
  })
})
