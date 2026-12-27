// What the person chose about the assistant, kept on this device only. An empty storage means "on".
import { PET_IDS } from '../Pet/petShapes.js'

export const PREFS_KEY = 'tasknexus.v3.assistant.prefs'
// The robot of the open module.
export const AUTO_PET = 'auto'
export const DEFAULT_PREFS = Object.freeze({ enabled: true, pet: AUTO_PET })

// `fallback`: what holds when the storage cannot be read.
export function readPrefs(fallback = DEFAULT_PREFS) {
  try {
    const saved = JSON.parse(window.localStorage.getItem(PREFS_KEY))
    return {
      enabled: typeof saved?.enabled === 'boolean' ? saved.enabled : DEFAULT_PREFS.enabled,
      pet: PET_IDS.includes(saved?.pet) ? saved.pet : DEFAULT_PREFS.pet,
    }
  } catch {
    // Refused storage or a broken value.
    return fallback
  }
}

// Returns whether the browser kept it.
export function writePrefs({ enabled, pet }) {
  try {
    window.localStorage.setItem(PREFS_KEY, JSON.stringify({ enabled, pet }))
    return true
  } catch {
    return false
  }
}
