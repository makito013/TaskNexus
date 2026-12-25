import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import Button from '../../components/Button/Button.jsx'
import { useAnnounce } from '../../components/StatusAnnouncer/StatusAnnouncer.jsx'
import { useIslandReport } from '../../IslandContext.jsx'
import { moduleById } from '../../modules.js'
import { useFocusRescue, useFocusReturn } from '../monitor/focusReturn.js'
import AddWidgetDialog from './AddWidgetDialog.jsx'
import { ADD_BUTTON_ID, widgetTitleId } from './dashboardFocus.js'
import { useDashboard } from './DashboardProvider.jsx'
import { dashboardText } from './dashboardText.js'
import DashboardWidget from './DashboardWidget.jsx'
import { useDashboardGrids } from './useDashboardGrids.js'
import './Dashboard.css'

// When the widget with the focus leaves the list (taken out here or on another device), the focus goes to the heading of
// the one that took its place, or the previous one, or to the "Adicionar" of the empty Dashboard.
function useNeighbourFocus(listRef, layouts) {
  const focusedIdRef = useRef(null)
  const previousRef = useRef(layouts)
  const currentRef = useRef(layouts)
  currentRef.current = layouts
  const [neighbourRef] = useState(() => ({
    get current() {
      const index = previousRef.current.findIndex((layout) => layout.id === focusedIdRef.current)
      const now = currentRef.current
      const neighbour = now[Math.min(Math.max(index, 0), now.length - 1)]
      return document.getElementById(neighbour ? widgetTitleId(neighbour.id) : ADD_BUTTON_ID)
    },
  }))
  useFocusRescue(listRef, neighbourRef, [layouts])
  // After the rescue, which still needs the list as it was.
  useLayoutEffect(() => {
    previousRef.current = layouts
  }, [layouts])
  return useCallback((event) => {
    focusedIdRef.current = event.target.closest('[data-widget-id]')?.dataset.widgetId ?? null
  }, [])
}

// The Dashboard: the widgets the person chose, in one column, the same on every device. The list and its writes live in
// DashboardProvider; this screen starts and stops the reading. Focus on the heading is moved by the shell.
export default function DashboardScreen() {
  const { status, retrying, layouts, watch, retry, move, remove, refresh, onGridWrite } = useDashboard()
  const board = useDashboardGrids({ layouts, refresh, onGridWrite })
  const names = useMemo(() => new Map(layouts.map((layout) => [layout.id, layout.name])), [layouts])
  const announce = useAnnounce()
  const [adding, setAdding] = useState(false)
  const screenRef = useRef(null)
  const titleRef = useRef(null)
  const listRef = useRef(null)
  const addedIdRef = useRef(null)

  useEffect(() => watch(), [watch])
  useEffect(() => {
    document.title = `${dashboardText.title} · TaskNexus`
  }, [])

  const previousStatusRef = useRef(status)
  useEffect(() => {
    if (previousStatusRef.current !== 'ready' && status === 'ready') announce(dashboardText.loaded)
    previousStatusRef.current = status
  }, [status, announce])

  // "Tentar de novo" leaves with the failure.
  useFocusReturn(screenRef, { targetRef: titleRef, when: status })
  const onListFocus = useNeighbourFocus(listRef, layouts)

  // The failure is announced by the report, so the block on the screen is not an alert.
  const report = useMemo(() => {
    if (status === 'loading' || retrying) return { message: dashboardText.loading, state: 'thinking', actions: [], loading: true }
    if (status === 'failed') {
      return {
        message: dashboardText.failed,
        state: 'alert',
        actions: [{ label: dashboardText.retry, onClick: retry }],
        bubble: 'sticky',
        announce: true,
      }
    }
    return { message: moduleById('home').islandMessage, state: 'idle', actions: [] }
  }, [status, retrying, retry])
  useIslandReport('home', report)

  const openCatalog = () => {
    addedIdRef.current = null
    setAdding(true)
  }
  const closeCatalog = () => setAdding(false)
  const finishAdding = (layout) => {
    addedIdRef.current = layout.id
    setAdding(false)
  }
  // Read when the dialog closes: the button that opened it may have left with the empty state.
  const focusAfterDialog = () => (
    document.getElementById(addedIdRef.current ? widgetTitleId(addedIdRef.current) : ADD_BUTTON_ID)
  )

  const addButton = (
    <Button id={ADD_BUTTON_ID} variant="primary" onClick={openCatalog}>
      <span aria-hidden="true">+</span>
      {dashboardText.add}
    </Button>
  )

  return (
    <div ref={screenRef} className="v3-screen v3-dash">
      <header className="v3-dash__header">
        <h1 ref={titleRef} tabIndex={-1} className="v3-type-title-lg v3-screen__title">{dashboardText.title}</h1>
        {status === 'ready' && layouts.length > 0 ? addButton : null}
      </header>

      {status === 'loading' ? (
        <>
          <p className="v3-dash-muted v3-type-body">{dashboardText.loading}</p>
          <div className="v3-dash-skeleton" aria-hidden="true" />
          <div className="v3-dash-skeleton" aria-hidden="true" />
        </>
      ) : null}

      {status === 'failed' ? (
        <div className="v3-dash-block">
          <p className="v3-type-body">{dashboardText.failed}</p>
          <Button variant="primary" aria-disabled={retrying || undefined} aria-busy={retrying || undefined} onClick={retry}>
            {retrying ? dashboardText.retrying : dashboardText.retry}
          </Button>
        </div>
      ) : null}

      {status === 'ready' && layouts.length === 0 ? (
        <div className="v3-dash-block">
          <h2 className="v3-dash-block__title v3-type-title-sm">{dashboardText.emptyTitle}</h2>
          <p className="v3-dash-muted v3-type-body">{dashboardText.emptyBody}</p>
          {addButton}
        </div>
      ) : null}

      {status === 'ready' && layouts.length > 0 ? (
        <ul ref={listRef} className="v3-dash__widgets" onFocus={onListFocus}>
          {layouts.map((layout, index) => (
            <DashboardWidget
              key={layout.id}
              layout={layout}
              board={board}
              names={names}
              isFirst={index === 0}
              isLast={index === layouts.length - 1}
              onMove={move}
              onRemove={remove}
            />
          ))}
        </ul>
      ) : null}

      {adding ? <AddWidgetDialog onAdded={finishAdding} onClose={closeCatalog} returnFocusTo={focusAfterDialog} /> : null}
    </div>
  )
}
