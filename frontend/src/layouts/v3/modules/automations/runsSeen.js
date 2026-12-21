import { ATTENTION_STATUSES, hasPendingAttention } from './runStates.js'

// "Pedem atenção, não vistas": the mark of what this device has already seen, kept per device (the server has no such
// field). The count is the runs that ended with a warning, failed or were interrupted AFTER the mark. With
// editorDraft.js, the only file of the module that touches web storage (see automationWriteGuard.test.js).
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

// A notice of the final step ("Me avisar") stays counted until the server clears it (`ack`), whatever this device saw.
export function countUnseenAttention(runs, seenAt) {
  return runs.filter((run) => (ATTENTION_STATUSES.includes(run.status) && (run.ended_at ?? 0) > seenAt) || hasPendingAttention(run)).length
}

// The newest `ended_at` among the runs that ask for attention (what "seen" is set to when the person opens the tab).
export function newestAttentionEnd(runs) {
  return runs.reduce((latest, run) => (ATTENTION_STATUSES.includes(run.status) ? Math.max(latest, run.ended_at ?? 0) : latest), 0)
}
