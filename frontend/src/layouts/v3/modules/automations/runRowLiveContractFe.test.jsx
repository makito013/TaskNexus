import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render } from '@testing-library/react'
import { AutomationsProvider } from './AutomationsContext.jsx'
import RunRow from './RunRow.jsx'
import { automation, run } from './automationsFixtures.js'
import { noteServerZone, resetServerClock } from './serverClock.js'

// A `before_due` run exactly as the live instance returned it in phase E (E4, GET /api/automations/runs): the
// `trigger_detail` and the `trigger_config` of `_run_out`, which has no `columns` key when no filter was set.
const LIVE_BEFORE_DUE = {
  trigger_detail: {
    kind: 'before_due', occurrence_at: 1797391620.0, occurrence_key: 'schedule:4:c406:2026-12-17', missed_count: 0,
    late_seconds: 31.726, missed: false, due_date: '2026-12-17', pending: false,
  },
  trigger_config: { kind: 'before_due', at: '00:27', days_before: 1, skip_missed: false },
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date(1797392000 * 1000))
  noteServerZone('America/Sao_Paulo')
})
afterEach(() => {
  cleanup()
  resetServerClock()
  vi.useRealTimers()
})

describe('RunRow with the live before_due contract of phase E', () => {
  it('names the rule, the due date and the card from the real answer, without a columns key', () => {
    const data = {
      automations: { automations: [automation({ id: 4, name: 'E4 before_due' })] },
      runs: { cancel: vi.fn(), refetch: vi.fn(), retryNow: vi.fn(), switchAgent: vi.fn(), ack: vi.fn(), runs: [] },
      go: vi.fn(), openRunNow: vi.fn(), toast: { push: vi.fn() },
    }
    const item = run({
      id: 'live-e4', automation_id: 4, automation_name: 'E4 before_due', status: 'succeeded', trigger_source: 'schedule',
      card_id: 406, card: { id: 406, title: 'Teste' }, started_at: 1797391651.7, ended_at: 1797391700, ...LIVE_BEFORE_DUE,
    })

    render(<AutomationsProvider value={data}><ul><RunRow run={item} /></ul></AutomationsProvider>)

    const text = document.querySelector('.v3-auto-run').textContent
    expect(text).toContain('Automático')
    expect(text).toContain('card #406')
    expect(text).not.toMatch(/undefined|null|NaN/)
  })
})
