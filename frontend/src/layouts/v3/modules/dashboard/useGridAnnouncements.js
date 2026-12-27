import { useCallback, useEffect, useRef } from 'react'
import { useAnnounce } from '../../components/StatusAnnouncer/StatusAnnouncer.jsx'
import { dashboardText } from './dashboardText.js'

// Says what enters and leaves the grids by itself. Each successful activity read is compared, per grid, with the one
// before (`panel_keys` and `overflow_keys` together: leaving the tray for a seat is not an entry). The first read of a
// grid is its baseline.
//   -> { mute(id), unmute(id) } around a write of this device: what it changes is not said
//   refresh(): reads the list of widgets now, to tell a conversation that ended from a grid edited elsewhere
export function useGridAnnouncements({ activity, layouts, rowsByKey, refresh }) {
  const announce = useAnnounce()
  const seenRef = useRef(new Map()) // id -> { items: Map key -> row, revision }
  const mutedRef = useRef(new Map()) // id -> writes in flight
  const latestRef = useRef(null)
  latestRef.current = { layouts, rowsByKey, refresh }

  const confirmEnded = useCallback(async (ended) => {
    const result = await latestRef.current.refresh()
    if (!result.ok || !result.layouts) return
    const said = new Set()
    for (const { gridId, revision, key, title } of ended) {
      // A grid edited since the last read lost the panel by that edit, not because the conversation ended.
      if (said.has(key) || result.layouts.find((layout) => layout.id === gridId)?.revision !== revision) continue
      said.add(key)
      announce(dashboardText.chatEnded(title))
    }
  }, [announce])

  useEffect(() => {
    if (activity.status !== 'ready') return
    const { layouts: list, rowsByKey: rows } = latestRef.current
    const ended = []
    for (const computed of activity.grids) {
      const layout = list.find((item) => item.id === computed.id)
      if (!layout || mutedRef.current.has(computed.id)) continue
      const items = new Map([...computed.panel_keys, ...computed.overflow_keys].map((key) => [key, rows.get(key)]))
      const before = seenRef.current.get(computed.id)
      seenRef.current.set(computed.id, { items, revision: layout.revision })
      if (!before) continue
      const entered = [...items.keys()].filter((key) => !before.items.has(key))
      if (entered.length === 1) announce(dashboardText.chatEntered(items.get(entered[0])?.title ?? 'Chat', layout.name))
      else if (entered.length > 1) announce(dashboardText.chatsEntered(entered.length, layout.name))
      for (const [key, row] of before.items) {
        // A run is history: it only leaves a grid by an edit or by age.
        if (!items.has(key) && row && row.kind !== 'run') {
          ended.push({ gridId: computed.id, revision: before.revision, key, title: row.title })
        }
      }
    }
    if (ended.length > 0) void confirmEnded(ended)
  }, [activity.status, activity.grids, announce, confirmEnded])

  const mute = useCallback((id) => {
    mutedRef.current.set(id, (mutedRef.current.get(id) ?? 0) + 1)
    seenRef.current.delete(id)
  }, [])
  const unmute = useCallback((id) => {
    const count = mutedRef.current.get(id) ?? 0
    if (count > 1) mutedRef.current.set(id, count - 1)
    else mutedRef.current.delete(id)
  }, [])

  return { mute, unmute }
}
