import { isPlainFailure } from './runStates.js'

// "Erros, não vistas": the mark of the failures this device has already seen, kept per device (the server has no such
// field; what waits for a decision is counted by the server instead). With editorDraft.js, the only file of the module
// that touches web storage (see automationWriteGuard.test.js).
export const RUNS_SEEN_KEY = 'tasknexus.v3.automations.runsSeenAt'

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
}

// The runs that failed or were interrupted after the mark. The ones the person sent to "Erros" were seen by definition.
export function countUnseenErrors(runs, seenAt) {
  return runs.filter((run) => isPlainFailure(run) && (run.ended_at ?? 0) > seenAt).length
}

// The newest `ended_at` among those failures (what the mark is set to when "Erros" is shown).
export function newestErrorEnd(runs) {
  return runs.reduce((latest, run) => (isPlainFailure(run) ? Math.max(latest, run.ended_at ?? 0) : latest), 0)
}
