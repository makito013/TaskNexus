// Which layout this tab boots: V3 by default, V2 only when the tab already has
// that choice stored (V2 also opens as the fallback when V3 fails to load, see
// runBoot.js). The choice lives in sessionStorage, so it is per tab: a reload
// keeps it, while a new tab or a reopened PWA starts on V3 again. Any storage failure (private window, blocked site data) reads as V3.
//
// This is the only module that reads or writes the choice. The layouts never
// touch the key themselves: V2 receives `switchLayout` as a callback from the
// boot, and layouts/v3 may not import src/boot (see boundaries.test.js).

export const LAYOUT_STORAGE_KEY = 'tasknexus.layout'
export const DEFAULT_LAYOUT = 'v3'
const V2_CHOICE = 'v2'

function defaultStorage() {
  try {
    return window.sessionStorage
  } catch {
    // Reading the property itself throws when site data is blocked.
    return null
  }
}

// 'v2' only when this tab stored that choice; 'v3' otherwise.
export function readLayoutChoice(storage = defaultStorage()) {
  try {
    return storage?.getItem(LAYOUT_STORAGE_KEY) === V2_CHOICE ? V2_CHOICE : DEFAULT_LAYOUT
  } catch {
    return DEFAULT_LAYOUT
  }
}

// Stores the choice for this tab and reloads the document at the root: the two
// layouts have different route tables, so the current path means nothing to the
// other one. Returns false when the choice could not be stored (the reload still
// happens and the tab boots on the default layout).
export function switchLayout(layout, { storage = defaultStorage(), location = window.location } = {}) {
  let stored = true
  try {
    if (layout === V2_CHOICE) storage.setItem(LAYOUT_STORAGE_KEY, V2_CHOICE)
    else storage.removeItem(LAYOUT_STORAGE_KEY)
  } catch (error) {
    stored = false
    console.warn('[layoutChoice] could not store the layout choice; booting the default layout', error)
  }
  location.assign('/')
  return stored
}
