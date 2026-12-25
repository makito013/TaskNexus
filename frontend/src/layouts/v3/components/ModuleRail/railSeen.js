// What the module rail has already shown to the person on this device. Its own marks: seeing a badge changes neither the
// "Erros" counter of Automações nor the notices of the assistant.
export const ERRORS_SEEN_KEY = 'tasknexus.v3.rail.errorsSeen'
export const ARTIFACTS_SEEN_KEY = 'tasknexus.v3.rail.artifactsSeenAt'
// Above the runs the shell can watch at once, or a dropped mark would bring its "!" back.
const ERRORS_LIMIT = 500

const listeners = new Set()
// Each holds its mark only while the storage refuses to take it, until the page is reloaded.
let unsavedErrors = null
let unsavedArtifactsAt = null

// -> { [runId]: at }. A broken value is no mark at all.
export function readErrorsSeen() {
  if (unsavedErrors) return unsavedErrors
  try {
    const value = JSON.parse(window.localStorage.getItem(ERRORS_SEEN_KEY))
    if (!value || typeof value !== 'object' || Array.isArray(value)) return {}
    return Object.fromEntries(Object.entries(value).filter(([, at]) => Number.isFinite(at)))
  } catch {
    return {}
  }
}

// -> the instant of the newest artifact seen, or null while there is no baseline (0 is an empty one).
export function readArtifactsSeenAt() {
  if (unsavedArtifactsAt !== null) return unsavedArtifactsAt
  try {
    const raw = window.localStorage.getItem(ARTIFACTS_SEEN_KEY)
    // `Number` would read a missing or blank value as 0.
    if (raw === null || raw.trim() === '') return null
    const value = Number(raw)
    return Number.isFinite(value) && value >= 0 ? value : null
  } catch {
    return null
  }
}

const notify = () => listeners.forEach((listener) => listener())

// `problems`: [{ runId, at }]. Joined with what is saved now by the newest instant, so another tab is not undone.
export function markErrorsSeen(problems) {
  const saved = readErrorsSeen()
  const raised = problems.filter(({ runId, at }) => at > (saved[runId] ?? -1))
  if (raised.length === 0) return
  const byId = { ...saved }
  for (const { runId, at } of raised) byId[runId] = at
  // The ones being marked are kept whatever their age; the newest of the others fill the rest.
  const marking = new Set(problems.map(({ runId }) => String(runId)))
  const entries = Object.entries(byId).sort((a, b) => marking.has(b[0]) - marking.has(a[0]) || b[1] - a[1])
  const kept = Object.fromEntries(entries.slice(0, Math.max(ERRORS_LIMIT, marking.size)))
  try {
    window.localStorage.setItem(ERRORS_SEEN_KEY, JSON.stringify(kept))
    unsavedErrors = null
  } catch {
    unsavedErrors = kept
  }
  notify()
}

export function markArtifactsSeenAt(at) {
  const saved = readArtifactsSeenAt()
  if (saved !== null && saved >= at) return
  try {
    window.localStorage.setItem(ARTIFACTS_SEEN_KEY, String(at))
    unsavedArtifactsAt = null
  } catch {
    unsavedArtifactsAt = at
  }
  notify()
}

// Calls `listener` when a mark changes, here or in another tab. Returns the function that stops it.
export function subscribeRailSeen(listener) {
  const onStorage = ({ key }) => {
    // A null key is the whole storage being cleared.
    if (key === null) {
      unsavedErrors = null
      unsavedArtifactsAt = null
    }
    if ([ERRORS_SEEN_KEY, ARTIFACTS_SEEN_KEY, null].includes(key)) listener()
  }
  listeners.add(listener)
  window.addEventListener('storage', onStorage)
  return () => {
    listeners.delete(listener)
    window.removeEventListener('storage', onStorage)
  }
}
