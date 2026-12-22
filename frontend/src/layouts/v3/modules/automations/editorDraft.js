// Draft of the automation editor, kept per device (card 412). The saved automation is never touched by a draft: it only
// lives here until the person saves (then it is cleared) or discards it. A draft remembers the form it was started
// from (`baseline`); when the saved automation changed since, the draft is stale and is dropped instead of restored.
// The only file of the module, with runsSeen.js, that touches web storage (see automationWriteGuard.test.js).
const PREFIX = 'tasknexus.v3.automations.draft.'

const keyOf = (automationId) => `${PREFIX}${automationId ?? 'new'}`

// The draft of a copy that was not created yet (card 410): apart from the draft of "Nova automação" and of the source.
export const cloneDraftId = (sourceId) => `clone:${sourceId}`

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

// Drops the drafts of automations that no longer exist (deleted elsewhere, on another tab or device), and of copies
// whose source no longer exists. The draft of a new automation is kept: it has no id to check.
export function clearOrphanDrafts(existingIds) {
  try {
    const storage = window.localStorage
    const kept = new Set([keyOf(null), ...existingIds.flatMap((id) => [keyOf(id), keyOf(cloneDraftId(id))])])
    const orphans = []
    for (let index = 0; index < storage.length; index += 1) {
      const key = storage.key(index)
      if (key?.startsWith(PREFIX) && !kept.has(key)) orphans.push(key)
    }
    for (const key of orphans) storage.removeItem(key)
  } catch {
    /* storage is off: there is nothing kept to clear */
  }
}
