// What the person chose about the assistant and the module rail, kept on this device only. An empty storage means "on".
import { PET_IDS } from '../Pet/petShapes.js'

export const PREFS_KEY = 'tasknexus.v3.assistant.prefs'
// The robot of the open module.
export const AUTO_PET = 'auto'
// How the module rail draws the modules: their robots, or a plain menu of icons and names.
export const RAIL_STYLES = Object.freeze(['robots', 'plain'])
export const DEFAULT_PREFS = Object.freeze({ enabled: true, pet: AUTO_PET, railStyle: 'robots' })

// `fallback`: what holds when the storage cannot be read.
export function readPrefs(fallback = DEFAULT_PREFS) {
  try {
    const saved = JSON.parse(window.localStorage.getItem(PREFS_KEY))
    return {
      enabled: typeof saved?.enabled === 'boolean' ? saved.enabled : DEFAULT_PREFS.enabled,
      pet: PET_IDS.includes(saved?.pet) ? saved.pet : DEFAULT_PREFS.pet,
      railStyle: RAIL_STYLES.includes(saved?.railStyle) ? saved.railStyle : DEFAULT_PREFS.railStyle,
    }
  } catch {
    // Refused storage or a broken value.
    return fallback
  }
}

// Returns whether the browser kept it.
export function writePrefs({ enabled, pet, railStyle }) {
  try {
    window.localStorage.setItem(PREFS_KEY, JSON.stringify({ enabled, pet, railStyle }))
    return true
  } catch {
    return false
  }
}

// The newest card question the person ignored: one number, so that a reload does not bring the notice back.
export const IGNORED_QUESTION_KEY = 'tasknexus.v3.assistant.ignoredQuestion'

export function readIgnoredQuestionId() {
  try {
    const id = Number(window.localStorage.getItem(IGNORED_QUESTION_KEY))
    return Number.isSafeInteger(id) && id > 0 ? id : 0
  } catch {
    return 0
  }
}

// Never lowered, whatever another tab wrote. A refused storage leaves the number in the memory of the caller.
export function writeIgnoredQuestionId(id) {
  try {
    window.localStorage.setItem(IGNORED_QUESTION_KEY, String(Math.max(id, readIgnoredQuestionId())))
    return true
  } catch {
    return false
  }
}
