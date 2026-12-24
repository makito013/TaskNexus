import { FAILURE_STATUSES, isPlainFailure } from './runStates.js'

// "Erros, não vistas": the marks of the failures this device has already seen, kept per device (the server has no such
// field; what waits for a decision is counted by the server instead). One mark is an instant ("Erros" was shown), the
// other goes run by run ("Marcar como vista"). With editorDraft.js, the only file of the module
// that touches web storage (see automationWriteGuard.test.js).
export const RUNS_SEEN_KEY = 'tasknexus.v3.automations.runsSeenAt'
// { [runId]: ended_at }. The end is kept, not only the id: a repeated failure reuses the run and only moves `ended_at`.
export const RUNS_SEEN_BY_ID_KEY = 'tasknexus.v3.automations.runsSeenById'
const SEEN_BY_ID_LIMIT = 200

const listeners = new Set()
// Holds the per-run marks only while the storage refuses to take them.
let unsavedById = null

export function readSeenAt() {
  try {
    const value = Number(window.localStorage.getItem(RUNS_SEEN_KEY))
    return Number.isFinite(value) && value > 0 ? value : 0
  } catch {
    return 0
  }
}

export function writeSeenAt(epochSeconds) {
  try {
    window.localStorage.setItem(RUNS_SEEN_KEY, String(epochSeconds))
  } catch {
    /* storage is off: the count simply comes back */
  }
  listeners.forEach((listener) => listener(epochSeconds))
}

export function readSeenById() {
  if (unsavedById) return unsavedById
  try {
    const value = JSON.parse(window.localStorage.getItem(RUNS_SEEN_BY_ID_KEY))
    if (!value || typeof value !== 'object' || Array.isArray(value)) return {}
    return Object.fromEntries(Object.entries(value).filter(([, endedAt]) => Number.isFinite(endedAt)))
  } catch {
    return {}
  }
}

export function markRunSeen(runId, endedAt) {
  if (!Number.isFinite(endedAt)) return
  const newest = Object.entries({ ...readSeenById(), [runId]: endedAt }).sort((a, b) => b[1] - a[1])
  const byId = Object.fromEntries(newest.slice(0, SEEN_BY_ID_LIMIT))
  try {
    window.localStorage.setItem(RUNS_SEEN_BY_ID_KEY, JSON.stringify(byId))
    unsavedById = null
  } catch {
    unsavedById = byId
  }
  const at = readSeenAt()
  listeners.forEach((listener) => listener(at))
}

// Calls `listener` with the instant mark each time this tab writes one of the marks, or another tab changes them.
// Returns the function that stops it.
export function subscribeSeenAt(listener) {
  const onStorage = (event) => {
    // A null key is the whole storage being cleared.
    if (event.key === null) unsavedById = null
    if ([RUNS_SEEN_KEY, RUNS_SEEN_BY_ID_KEY, null].includes(event.key)) listener(readSeenAt())
  }
  listeners.add(listener)
  window.addEventListener('storage', onStorage)
  return () => {
    listeners.delete(listener)
    window.removeEventListener('storage', onStorage)
  }
}

// What "Marcar como vista" records of a run: nothing unless it failed, or a success acknowledged here would be taken
// for a seen failure.
export const failureEndOf = (run) => (FAILURE_STATUSES.includes(run.status) ? run.ended_at : undefined)

// `seen`: { at, byId }, the two marks.
export const isAckedFailure = (run, seen) =>
  FAILURE_STATUSES.includes(run.status) && (run.ended_at ?? 0) <= (seen.byId[run.id] ?? -1)

// The runs that failed or were interrupted and were not seen. The ones the person sent to "Erros" were seen by
// definition.
export const isUnseenFailure = (run, seen) =>
  isPlainFailure(run) && (run.ended_at ?? 0) > seen.at && !isAckedFailure(run, seen)

export function countUnseenErrors(runs, seen) {
  return runs.filter((run) => isUnseenFailure(run, seen)).length
}

// The newest `ended_at` among those failures (what the mark is set to when "Erros" is shown).
export function newestErrorEnd(runs) {
  return runs.reduce((latest, run) => (isPlainFailure(run) ? Math.max(latest, run.ended_at ?? 0) : latest), 0)
}
