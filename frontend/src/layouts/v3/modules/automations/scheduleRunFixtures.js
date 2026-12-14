// Runs a time trigger made. Every `trigger_detail` is a real answer of the test instance (03b-provas-faseC.md, live
// smoke C11 and the scheduler suites), with the run's `trigger_config` as `_run_out` returns it (the rule frozen in the
// run's snapshot when it fired).
import { run } from './automationsFixtures.js'

// The `daily` at 09:00 that ran on time (test_daily_0900_..., automation 1).
const ON_TIME = {
  kind: 'daily', occurrence_at: 1800014400.0, occurrence_key: 'schedule:1:t:2027-01-15T09:00', missed_count: 0,
  late_seconds: 0.4, missed: false, due_date: null, pending: false,
}
// The `interval` of 10 min after a gap of about 30 min (live C11, step 2): the latest occurrence, two gathered.
const GATHERED = {
  kind: 'interval', occurrence_at: 1797200267.8757558, occurrence_key: 'schedule:1:i:1797200267', missed_count: 2,
  late_seconds: 196.861, missed: true, due_date: null, pending: false,
}
// The `daily` at 19:26 missed by about 3 h with the server down (live C11, step 3).
const LATE = {
  kind: 'daily', occurrence_at: 1797200760.0, occurrence_key: 'schedule:2:t:2026-12-13T19:26', missed_count: 0,
  late_seconds: 10540.59, missed: true, due_date: null, pending: false,
}
// The `once` missed by more than 24 h (live C11, step 4): skipped `schedule_missed`.
const MISSED = {
  kind: 'once', occurrence_at: 1797211620.0, occurrence_key: 'schedule:3:t:2026-12-13T22:27', missed_count: 0,
  late_seconds: 89716.532, missed: true, due_date: null, pending: false,
}

export const scheduleDetails = { ON_TIME, GATHERED, LATE, MISSED }

// A run of a `daily` rule that ran on time.
export const scheduledRun = (extra = {}) => run({
  id: 'run-sched', automation_id: 1, automation_name: 'Relatório diário', status: 'succeeded', trigger_source: 'schedule', card_id: null, card: null,
  started_at: ON_TIME.occurrence_at + ON_TIME.late_seconds, ended_at: ON_TIME.occurrence_at + 30, trigger_detail: { ...ON_TIME },
  trigger_config: { kind: 'daily', at: '09:00', skip_missed: false }, ...extra,
})

// Ran about 2 h 56 min late (missed with the server down).
export const lateScheduledRun = (extra = {}) => scheduledRun({
  id: 'run-late', automation_id: 2, started_at: LATE.occurrence_at + LATE.late_seconds, ended_at: LATE.occurrence_at + LATE.late_seconds + 5,
  trigger_detail: { ...LATE }, trigger_config: { kind: 'daily', at: '19:26', skip_missed: false }, ...extra,
})

// Gathered 2 missed occurrences of an interval in one run.
export const gatheredRun = (extra = {}) => scheduledRun({
  id: 'run-gathered', started_at: GATHERED.occurrence_at + GATHERED.late_seconds, ended_at: GATHERED.occurrence_at + GATHERED.late_seconds + 3,
  trigger_detail: { ...GATHERED }, trigger_config: { kind: 'interval', every_minutes: 10, skip_missed: false }, ...extra,
})

// Skipped: more than 24 h late.
export const missedRun = (extra = {}) => scheduledRun({
  id: 'run-missed', automation_id: 3, status: 'skipped', failure_kind: 'schedule_missed', started_at: null,
  ended_at: MISSED.occurrence_at + MISSED.late_seconds, trigger_detail: { ...MISSED },
  trigger_config: { kind: 'once', date: '2026-12-13', at: '22:27', skip_missed: false }, ...extra,
})

// Skipped: the previous run was still active (grouped: 3 more in the last hour).
export const overlapRun = (extra = {}) => scheduledRun({
  id: 'run-overlap', status: 'skipped', failure_kind: 'previous_run_active', repeat_count: 3, started_at: null,
  ended_at: ON_TIME.occurrence_at + 1, ...extra,
})

// A `before_due` run: has a card and the due date (key `schedule:<aid>:c<card>:<due date>`, phase C).
export const dueRun = (extra = {}) => scheduledRun({
  id: 'run-due', automation_id: 13, automation_name: 'Revisar prazos', card_id: 132, card: { id: 132, title: 'Corrigir login' },
  trigger_detail: { ...ON_TIME, kind: 'before_due', occurrence_key: 'schedule:13:c132:2027-01-17', due_date: '2027-01-17' },
  trigger_config: { kind: 'before_due', days_before: 2, at: '09:00', skip_missed: false }, ...extra,
})
