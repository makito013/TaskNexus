// The preference of the live grids that belongs to the DEVICE, never to the grid on the server (`monitor_layouts`): how
// many panels per row. The only file of this module that touches web storage (monitorWriteGuard.test.js).
import { useCallback, useState } from 'react'

export const PANELS_PER_ROW_KEY = 'tasknexus.v3.monitor.panelsPerRow'
export const MIN_PANELS_PER_ROW = 1
export const MAX_PANELS_PER_ROW = 6
export const DEFAULT_PANELS_PER_ROW = 3

// A module memory backs the storage: a device that refuses to write still keeps the choice until a reload.
let remembered = null

function isPanelsPerRow(value) {
  return Number.isInteger(value) && value >= MIN_PANELS_PER_ROW && value <= MAX_PANELS_PER_ROW
}

export function readPanelsPerRow() {
  try {
    const stored = Number(window.localStorage.getItem(PANELS_PER_ROW_KEY))
    if (isPanelsPerRow(stored)) return stored
  } catch {
    /* storage refused: fall back to the memory */
  }
  return remembered ?? DEFAULT_PANELS_PER_ROW
}

export function writePanelsPerRow(value) {
  if (!isPanelsPerRow(value)) return
  remembered = value
  try {
    window.localStorage.setItem(PANELS_PER_ROW_KEY, String(value))
  } catch {
    /* the memory above keeps it for this session */
  }
}

export function usePanelsPerRow() {
  const [value, setValue] = useState(readPanelsPerRow)
  const choose = useCallback((next) => {
    if (!isPanelsPerRow(next)) return
    writePanelsPerRow(next)
    setValue(next)
  }, [])
  return [value, choose]
}

export function resetMonitorPrefsMemoryForTests() {
  remembered = null
}
