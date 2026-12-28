import { useCallback, useEffect, useRef, useState } from 'react'
import { DASHBOARD_PATH } from '../../modules.js'
import { panelKey } from '../monitor/activityModel.js'
import { isChatGrid } from './gridModel.js'

// The heading of a panel on the page, or undefined while its grid is not drawn.
function panelTitleOf(gridId, key) {
  const widget = [...document.querySelectorAll('[data-widget-id]')].find((node) => node.dataset.widgetId === gridId)
  const panel = [...(widget?.querySelectorAll('[data-panel-key]') ?? [])].find((node) => node.dataset.panelKey === key)
  return panel?.querySelector('h3')
}

// "?run=<id>" of the address (the "Ver no Dashboard" of a run): finds the grid that shows it, opens that grid if it is
// folded and moves the focus to the panel. The address is spent at once, so going back to the Dashboard asks for nothing.
//   ready: the list of widgets was read; board: what useDashboardGrids returns
//   -> { runId, state, gridId, find(runId), clear() } where `state` is null (nothing asked, or found on the screen),
//      'looking', 'tray' (it waits in "Sem espaço" of `gridId`) or 'missing' (in no grid)
export function useRunLink({ search, replace, ready, layouts, board }) {
  const [link, setLink] = useState(null) // { runId, state, gridId?, reread }
  const rereadingRef = useRef(null) // the link a fresh read was asked for
  const asked = new URLSearchParams(search).get('run')
  const { activity, views, collapsed, toggleCollapsed } = board
  const { status, reload } = activity

  const find = useCallback((runId) => setLink({ runId, state: 'looking', reread: false }), [])
  const clear = useCallback(() => setLink(null), [])

  useEffect(() => {
    if (!asked) return
    find(asked)
    replace?.(DASHBOARD_PATH)
  }, [asked, find, replace])

  // It turned up after the notice (a grid took it by itself): the notice has nothing to say any more, and whoever is on
  // it goes to the panel.
  const shown = link?.state === 'missing' && [...views.values()].some((view) => (
    view?.tray.includes(link.runId) || view?.panels.some((panel) => panelKey(panel) === link.runId)
  ))
  useEffect(() => {
    if (!shown) return
    if (document.activeElement?.closest('.v3-dash-notice')) find(link.runId)
    else setLink(null)
  }, [shown, find, link])

  useEffect(() => {
    if (link?.state !== 'looking' || !ready) return
    const { runId, reread } = link
    const grids = layouts.filter(isChatGrid)
    if (grids.length === 0) {
      setLink({ runId, state: 'missing' })
      return
    }
    if (status !== 'ready') return // the read tries again by itself
    const seated = grids.find(({ id }) => views.get(id)?.panels.some((panel) => panelKey(panel) === runId))
    const holder = seated ?? grids.find(({ id }) => views.get(id)?.tray.includes(runId))
    if (holder) {
      if (collapsed.has(holder.id)) toggleCollapsed(holder.id)
      setLink({ runId, state: seated ? 'seated' : 'tray', gridId: holder.id })
      return
    }
    if (reread) {
      setLink({ runId, state: 'missing' })
      return
    }
    // The run may be newer than what is on the screen.
    if (rereadingRef.current === link) return
    rereadingRef.current = link
    void reload().then((read) => {
      if (read) setLink((current) => (current === link ? { runId, state: 'looking', reread: true } : current))
      // Nothing is known without an answer: the next good read of the poll asks again.
      else if (rereadingRef.current === link) rereadingRef.current = null
    })
  }, [link, ready, layouts, status, views, collapsed, toggleCollapsed, reload])

  useEffect(() => {
    if (link?.state !== 'seated') return
    panelTitleOf(link.gridId, link.runId)?.focus()
    setLink(null)
  }, [link])

  return { runId: link?.runId ?? null, state: link?.state === 'seated' ? null : link?.state ?? null, gridId: link?.gridId ?? null, find, clear }
}
