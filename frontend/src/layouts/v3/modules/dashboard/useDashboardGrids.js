import { useCallback, useEffect, useMemo, useState } from 'react'
import { useAnnounce } from '../../components/StatusAnnouncer/StatusAnnouncer.jsx'
import { useMediaQuery } from '../../../../hooks/useMediaQuery.js'
import { PHONE_QUERY } from '../chat/viewport.js'
import { panelKey } from '../monitor/activityModel.js'
import { usePanelsPerRow } from '../monitor/monitorPrefs.js'
import { useActivity } from '../monitor/useActivity.js'
import { terminalSlotsOf, useTerminalGate } from '../monitor/useTerminalGate.js'
import { dashboardText } from './dashboardText.js'
import { gridView, isChatGrid, rowsByKeyOf, terminalOwners } from './gridModel.js'
import { useGridAnnouncements } from './useGridAnnouncements.js'

// What all the chat grids of the screen share: ONE activity read, ONE terminal gate (the phone connects one terminal on
// the whole page), which grid owns a terminal two of them show, and what is collapsed (memory only).
export function useDashboardGrids({ layouts, refresh, onGridWrite }) {
  const chatGrids = useMemo(() => layouts.filter(isChatGrid), [layouts])
  const activity = useActivity({ source: 'dashboard', enabled: chatGrids.length > 0 })
  const rowsByKey = useMemo(() => rowsByKeyOf(activity.rows), [activity.rows])
  const views = useMemo(() => {
    const computed = new Map(activity.grids.map((grid) => [grid.id, grid]))
    return new Map(chatGrids.map((layout) => [layout.id, gridView(layout, computed.get(layout.id), rowsByKey)]))
  }, [chatGrids, activity.grids, rowsByKey])

  const phone = useMediaQuery(PHONE_QUERY)
  const [panelsPerRow, setPanelsPerRow] = usePanelsPerRow()
  const [collapsed, setCollapsed] = useState(() => new Set())
  const [preferred, setPreferred] = useState({})

  const open = chatGrids
    .filter((layout) => !collapsed.has(layout.id))
    .map((layout) => ({ id: layout.id, panels: views.get(layout.id)?.panels ?? [] }))
  const owners = terminalOwners(open, preferred)
  const gate = useTerminalGate({
    phone,
    slots: open.flatMap(({ id, panels }) => terminalSlotsOf({
      gridId: id,
      panels: panels.filter((panel) => owners.get(panelKey(panel)) === id),
      rowsByKey,
    })),
  })

  // Said once for the whole screen: every grid shows it.
  const announce = useAnnounce()
  useEffect(() => {
    if (activity.status === 'failed') announce(dashboardText.gridFailed)
  }, [activity.status, announce])

  const { mute, unmute } = useGridAnnouncements({ activity, layouts: chatGrids, rowsByKey, refresh })
  const { reload } = activity
  useEffect(() => onGridWrite((id, phase) => {
    if (phase === 'start') {
      mute(id)
      return
    }
    if (id !== null) unmute(id)
    void reload()
  }), [onGridWrite, mute, unmute, reload])

  const toggleCollapsed = useCallback((id) => {
    setCollapsed((current) => {
      const next = new Set(current)
      if (!next.delete(id)) next.add(id)
      return next
    })
  }, [])
  const showHere = useCallback((key, gridId) => setPreferred((current) => ({ ...current, [key]: gridId })), [])

  return { activity, rowsByKey, views, owners, gate, phone, panelsPerRow, setPanelsPerRow, collapsed, toggleCollapsed, showHere }
}
