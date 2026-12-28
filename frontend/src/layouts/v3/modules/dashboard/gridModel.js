// What a chat grid of the Dashboard shows, from the activity read (`source=dashboard`) and the list of widgets. Pure.
import {
  MAX_PANELS, MAX_TERMINAL_PANELS, countTerminals, isEndedRun, panelKey, panelOf, rowKey,
} from '../monitor/activityModel.js'

export const isChatGrid = (layout) => (layout.kind ?? 'chat_grid') === 'chat_grid'

export const rowsByKeyOf = (rows) => new Map(rows.map((row) => [rowKey(row), row]))

// What the newest list already took out of a grid, and the activity read may still carry: an automatic grid remembers
// the removed keys; a manual one holds only its pinned panels.
function takenOut(layout) {
  if (layout.auto) {
    const removed = new Set(layout.removed_keys ?? [])
    return (key) => removed.has(key)
  }
  const pinned = new Set((layout.panels ?? []).map(panelKey))
  return (key) => !pinned.has(key)
}

// -> { panels: [{ kind, ref }], tray: [key] } of a grid the activity read knows, or null. The panels are the computed
// `panel_keys`, never `layout.panels` (only the pinned ones).
export function gridView(layout, computed, rowsByKey) {
  if (!computed) return null
  const gone = takenOut(layout)
  const stored = new Map((layout.panels ?? []).map((panel) => [panelKey(panel), panel]))
  const panelFor = (key) => {
    const row = rowsByKey.get(key)
    if (row) return panelOf(row)
    return stored.get(key) ?? { kind: 'chat', ref: { chat_session_key: key } }
  }
  return {
    panels: computed.panel_keys.filter((key) => !gone(key)).map(panelFor),
    tray: computed.overflow_keys.filter((key) => !gone(key)),
  }
}

// One terminal has one reader: of the grids that show it (display order), the first one, unless the person asked for
// another ("Mostrar aqui").   grids: [{ id, panels }] -> Map key -> id of the grid that owns it
export function terminalOwners(grids, preferred) {
  const holders = new Map()
  for (const { id, panels } of grids) {
    for (const panel of panels) {
      if (panel.kind !== 'terminal') continue
      const key = panelKey(panel)
      holders.set(key, [...(holders.get(key) ?? []), id])
    }
  }
  return new Map([...holders].map(([key, ids]) => [key, ids.includes(preferred[key]) ? preferred[key] : ids[0]]))
}

// What a removed panel needs to come back, captured while its row is still there.
export function removalOf(key, rowsByKey, layout) {
  const row = rowsByKey.get(key)
  const panel = row ? panelOf(row) : (layout.panels ?? []).find((stored) => panelKey(stored) === key)
  return { key, title: row?.title ?? 'Item sem atividade recente', panel: panel ?? null }
}

export const endedKeys = (keys, rowsByKey) => keys.filter((key) => isEndedRun(rowsByKey.get(key)))

// How many of `added` would find no seat in a grid showing `seated`. An ended run gives its seat up to them.
export function overflowCount(seated, added, rowsByKey) {
  const taken = seated.filter((panel) => !isEndedRun(rowsByKey.get(panelKey(panel))))
  let waiting = 0
  for (const panel of added) {
    const fits = taken.length < MAX_PANELS && (panel.kind !== 'terminal' || countTerminals(taken) < MAX_TERMINAL_PANELS)
    if (fits) taken.push(panel)
    else waiting += 1
  }
  return waiting
}

// How a "pin" of `panels` that was answered ended: how many wait for a seat, and how many the server did not store
// because their conversation no longer exists.
export function pinOutcome(panels, { layout, waitingKeys = [] }) {
  const stored = new Set((layout.panels ?? []).map(panelKey))
  return { waiting: waitingKeys.length, gone: panels.filter((panel) => !stored.has(panelKey(panel))).length }
}

// Which of the panels on screen may give their seat to `incoming`: at the terminal cap, a terminal only trades with a
// terminal.
export function swapTargets(incoming, seated) {
  const terminalsFull = incoming.kind === 'terminal' && countTerminals(seated) >= MAX_TERMINAL_PANELS
  return terminalsFull ? seated.filter((panel) => panel.kind === 'terminal') : seated
}
