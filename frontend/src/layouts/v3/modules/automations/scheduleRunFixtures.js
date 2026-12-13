// TEMPORARY fixtures of the runs a time trigger made. Written from contract C17 (03-arquiteto.md), NOT from a real answer:
// the `trigger_detail` of a time run (`missed`, `missed_count`, `late_seconds`, `pending`) only comes out of phase C. Swap
// these for the instance's real JSON at the integration (E0) and keep the tests green.
import { run } from './automationsFixtures.js'

const detail = (extra = {}) => ({
  kind: 'daily', occurrence_at: 1797249600, occurrence_key: 'schedule:12:t:2026-12-14T09:00', missed_count: 0, late_seconds: 0.4,
  due_date: null, pending: false, ...extra,
})

// A run of a `daily` rule that ran on time.
export const scheduledRun = (extra = {}) => run({
  id: 'run-sched', automation_id: 12, automation_name: 'Relatório diário', status: 'succeeded', trigger_source: 'schedule', card_id: null, card: null,
  dedupe_key: 'schedule:12:t:2026-12-14T09:00', started_at: 1797249600.4, ended_at: 1797249630, trigger_detail: detail(), ...extra,
})

// Ran 3 h 3 min late and gathered 2 missed occurrences.
export const lateScheduledRun = (extra = {}) => scheduledRun({
  id: 'run-late', started_at: 1797260580, trigger_detail: detail({ late_seconds: 10980, missed_count: 2 }), ...extra,
})

// Skipped: more than 24 h late.
export const missedRun = (extra = {}) => scheduledRun({
  id: 'run-missed', status: 'skipped', failure_kind: 'schedule_missed', started_at: null, ended_at: 1797350000,
  trigger_detail: detail({ late_seconds: 100000, missed_count: 0 }), ...extra,
})

// Skipped: the previous run was still active (grouped: 3 more in the last hour).
export const overlapRun = (extra = {}) => scheduledRun({
  id: 'run-overlap', status: 'skipped', failure_kind: 'previous_run_active', repeat_count: 3, started_at: null, ended_at: 1797249601, ...extra,
})

// A `before_due` run: has a card and the due date.
export const dueRun = (extra = {}) => scheduledRun({
  id: 'run-due', automation_id: 13, automation_name: 'Revisar prazos', card_id: 132, card: { id: 132, title: 'Corrigir login' },
  trigger_detail: detail({ kind: 'before_due', due_date: '2026-12-17', occurrence_key: 'schedule:13:c132:2026-12-17' }), ...extra,
})
