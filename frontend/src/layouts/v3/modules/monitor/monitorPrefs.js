// The preferences of the monitor that belong to the DEVICE, never to the grid on the server (`monitor_layouts`): how many
// panels per row, and which grid of each source is the active one (C26.2). The only file of the monitor that touches web
// storage (monitorWriteGuard.test.js).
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

// The active grid of each source, on ONE key: `{ <id of the default grid of the scope>: <id of the active grid> }`, the
// latest choice last. Above MAX_ACTIVE_GRIDS entries the oldest one goes. A grid id the list no longer has is the caller's
// to fall back from (useMonitorLayout: the first grid, silently, CA05).
export const ACTIVE_GRIDS_KEY = 'tasknexus.v3.monitor.activeGrids'
export const MAX_ACTIVE_GRIDS = 64

// Same memory as above: the map of this session, used while the storage refuses to be read or written.
let rememberedGrids = null
let storageRefused = false

const isId = (value) => typeof value === 'string' && value.length > 0

function parseActiveGrids(raw) {
  if (typeof raw !== 'string') return null
  let value
  try {
    value = JSON.parse(raw)
  } catch {
    return null
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  return new Map(Object.entries(value).filter(([scopeId, gridId]) => isId(scopeId) && isId(gridId)))
}

function readActiveGrids() {
  if (!storageRefused) {
    try {
      const stored = parseActiveGrids(window.localStorage.getItem(ACTIVE_GRIDS_KEY))
      if (stored) return stored
    } catch {
      /* storage refused: fall back to the memory */
    }
  }
  return new Map(rememberedGrids ?? [])
}

export function readActiveGrid(scopeId) {
  return readActiveGrids().get(scopeId) ?? null
}

export function writeActiveGrid(scopeId, gridId) {
  if (!isId(scopeId) || !isId(gridId)) return
  const grids = readActiveGrids()
  grids.delete(scopeId)
  grids.set(scopeId, gridId)
  for (const oldest of grids.keys()) {
    if (grids.size <= MAX_ACTIVE_GRIDS) break
    grids.delete(oldest)
  }
  rememberedGrids = grids
  try {
    window.localStorage.setItem(ACTIVE_GRIDS_KEY, JSON.stringify(Object.fromEntries(grids)))
    storageRefused = false
  } catch {
    storageRefused = true
  }
}

// -> [the stored active grid id of the scope or null, choose(gridId)]. Reads again when the scope changes.
export function useActiveGrid(scopeId) {
  const [choice, setChoice] = useState(() => ({ scopeId, gridId: readActiveGrid(scopeId) }))
  const current = choice.scopeId === scopeId ? choice : { scopeId, gridId: readActiveGrid(scopeId) }
  if (current !== choice) setChoice(current)
  const choose = useCallback((gridId) => {
    if (!isId(gridId)) return
    writeActiveGrid(scopeId, gridId)
    setChoice({ scopeId, gridId })
  }, [scopeId])
  return [current.gridId, choose]
}

export function resetMonitorPrefsMemoryForTests() {
  remembered = null
  rememberedGrids = null
  storageRefused = false
}
