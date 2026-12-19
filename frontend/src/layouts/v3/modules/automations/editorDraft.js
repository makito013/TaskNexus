// Draft of the automation editor, kept per device (card 412). The saved automation is never touched by a draft: it only
// lives here until the person saves (then it is cleared) or discards it. A draft remembers the form it was started
// from (`baseline`); when the saved automation changed since, the draft is stale and is dropped instead of restored.
// The only file of the module, with runsSeen.js, that touches web storage (see automationWriteGuard.test.js).
const PREFIX = 'tasknexus.v3.automations.draft.'

const keyOf = (automationId) => `${PREFIX}${automationId ?? 'new'}`

export function readDraft(automationId, baseline) {
  try {
    const raw = window.localStorage.getItem(keyOf(automationId))
    if (!raw) return null
    const parsed = JSON.parse(raw)
    if (!parsed || typeof parsed !== 'object' || !parsed.form || parsed.baseline !== JSON.stringify(baseline)) {
      clearDraft(automationId)
      return null
    }
    return parsed.form
  } catch {
    return null
  }
}

export function writeDraft(automationId, baseline, form) {
  try {
    window.localStorage.setItem(keyOf(automationId), JSON.stringify({ baseline: JSON.stringify(baseline), form }))
  } catch {
    /* storage is off or full: the draft is simply not kept */
  }
}

export function clearDraft(automationId) {
  try {
    window.localStorage.removeItem(keyOf(automationId))
  } catch {
    /* nothing to clear */
  }
}
