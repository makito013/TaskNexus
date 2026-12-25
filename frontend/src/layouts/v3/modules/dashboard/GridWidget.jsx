import { useEffect, useId, useRef, useState } from 'react'
import Button from '../../components/Button/Button.jsx'
import { chatPath } from '../../sessions/ProjectsSessionsProvider.jsx'
import { useProjectsSessions } from '../../sessions/useProjectsSessions.js'
import { useFocusReturn } from '../monitor/focusReturn.js'
import { originLabel, panelKey, rowState } from '../monitor/activityModel.js'
import LiveGrid, { DeadPanel } from '../monitor/LiveGrid.jsx'
import PanelHeader, { RemoveVerbContext } from '../monitor/PanelHeader.jsx'
import '../monitor/Monitor.css'
import { useDashboard } from './DashboardProvider.jsx'
import { dashboardText } from './dashboardText.js'
import { endedKeys, removalOf } from './gridModel.js'

// The compact card of a manual terminal: it has no panel here, "Abrir" goes to its screen.
function ProcessPanel({ panelId, row, title, caption, onUnpin, onOpen }) {
  return (
    <article className="v3-mon-panel v3-dash-grid__card" aria-labelledby={`${panelId}-title`}>
      <PanelHeader id={`${panelId}-title`} row={row} title={title} caption={caption} onUnpin={onUnpin} />
      <div className="v3-dash-grid__card-body">
        <p className="v3-dash-muted v3-type-body-sm">
          {row.status === 'stopped' ? dashboardText.processStopped : dashboardText.processRunning}
        </p>
        <Button size="sm" aria-label={dashboardText.openLabel(title)} onClick={onOpen}>{dashboardText.open}</Button>
      </div>
    </article>
  )
}

// A terminal another grid of the screen is reading.
function ElsewherePanel({ panelId, row, title, caption, ownerName, onUnpin, onShowHere }) {
  return (
    <article className="v3-mon-panel v3-dash-grid__card" aria-labelledby={`${panelId}-title`}>
      <PanelHeader id={`${panelId}-title`} row={row} title={title} caption={caption} onUnpin={onUnpin} />
      <div className="v3-dash-grid__card-body">
        <p className="v3-dash-muted v3-type-body-sm">{dashboardText.openElsewhere(ownerName)}</p>
        <Button size="sm" aria-label={dashboardText.showHereLabel(title)} onClick={onShowHere}>{dashboardText.showHere}</Button>
      </div>
    </article>
  )
}

// "Sem espaço (n)": who waits for a seat, at the foot of the grid.
function Tray({ keys, rowsByKey, onRemove }) {
  const [open, setOpen] = useState(false)
  const id = useId()
  const rows = keys.map((key) => [key, rowsByKey.get(key)]).filter(([, row]) => row)
  if (rows.length === 0) return null
  const waiting = rows.filter(([, row]) => row.status === 'awaiting_permission').length
  return (
    <div className="v3-dash-tray">
      <div className="v3-dash-tray__head">
        <Button size="sm" aria-expanded={open} aria-controls={open ? id : undefined} onClick={() => setOpen(!open)}>
          {dashboardText.tray(rows.length)}
        </Button>
        {waiting > 0 ? <span className="v3-dash-tray__waiting v3-type-caption">{dashboardText.trayWaiting(waiting)}</span> : null}
      </div>
      {open ? (
        <ul id={id} className="v3-dash-tray__list">
          {rows.map(([key, row]) => (
            <li key={key} className="v3-dash-tray__row">
              <div className="v3-dash-tray__text">
                <p className="v3-type-body-sm">{row.title}</p>
                <p className="v3-dash-muted v3-type-caption">{originLabel(row)} · {rowState(row).label}</p>
              </div>
              <Button size="sm" aria-label={dashboardText.removePanelLabel(row.title)} onClick={() => onRemove([key])}>
                {dashboardText.removePanel}
              </Button>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  )
}

// The body of a "Grade de chats" widget: the monitor's live grid bound to it, over the panels the server computed, and
// the tray of who has no seat.
//   board: what useDashboardGrids returns; names: Map grid id -> name
//   titleRef: the heading of the widget, where the focus goes when what had it leaves by itself
export default function GridWidget({ layout, board, names, titleRef }) {
  const { removePanels, limits } = useDashboard()
  const { goTo } = useProjectsSessions()
  const { activity, rowsByKey, views, owners, gate, phone, panelsPerRow, showHere } = board
  const view = views.get(layout.id)
  // "Mostrar aqui" leaves with its card: the focus goes to the title of the panel that took its place.
  const [focusRequest, setFocusRequest] = useState(null)
  useEffect(() => {
    if (focusRequest) document.getElementById(focusRequest.id)?.focus()
  }, [focusRequest])

  let state = 'ready'
  if (!view) state = activity.status === 'failed' || activity.error ? 'failed' : 'loading'
  // A state or a panel that leaves takes its focus with it.
  const bodyRef = useRef(null)
  useFocusReturn(bodyRef, { targetRef: titleRef, when: JSON.stringify([state, view?.panels.map(panelKey), view?.tray]) })

  const body = (content) => <div ref={bodyRef}>{content}</div>
  if (!view) {
    if (state === 'failed') {
      return body(
        <div className="v3-dash-grid__state">
          <p className="v3-type-body-sm">{dashboardText.gridFailed}</p>
          <Button onClick={activity.refetch}>{dashboardText.retry}</Button>
        </div>,
      )
    }
    return body(
      <>
        <p className="v3-dash-muted v3-type-body-sm">{dashboardText.gridLoading}</p>
        <div className="v3-dash-skeleton" aria-hidden="true" />
      </>,
    )
  }

  const remove = (keys) => removePanels(layout.id, keys.map((key) => removalOf(key, rowsByKey, layout)))
  const ended = endedKeys([...view.panels.map(panelKey), ...view.tray], rowsByKey)

  const renderPanel = (panel, row, props) => {
    if (!row) return <DeadPanel {...props} hint={dashboardText.deadHint} />
    const key = panelKey(panel)
    if (panel.kind === 'process') return <ProcessPanel {...props} row={row} onOpen={() => goTo(chatPath(key))} />
    const owner = owners.get(key)
    if (panel.kind === 'terminal' && owner && owner !== layout.id) {
      return (
        <ElsewherePanel
          {...props}
          row={row}
          ownerName={names.get(owner)}
          onShowHere={() => {
            showHere(key, layout.id)
            setFocusRequest({ id: `${props.panelId}-title` })
          }}
        />
      )
    }
    return null
  }

  const empty = view.panels.length === 0 && view.tray.length === 0
  return body(
    <div className="v3-dash-grid">
      {ended.length > 1 ? (
        <div className="v3-dash-grid__bar">
          <Button size="sm" onClick={() => remove(ended)}>{dashboardText.removeEnded(ended.length)}</Button>
        </div>
      ) : null}
      {empty ? (
        <p className="v3-dash-muted v3-type-body-sm">{layout.auto ? dashboardText.gridEmptyAuto : dashboardText.gridEmpty}</p>
      ) : (
        <RemoveVerbContext.Provider value={dashboardText.removePanel}>
          <LiveGrid
            grids={{ status: 'ready', layouts: [{ ...layout, panels: view.panels }], limits, activeId: null, busy: false }}
            gridId={layout.id}
            embedded
            emptyContent={<></>}
            rowsByKey={rowsByKey}
            panelsPerRow={panelsPerRow}
            onUnpin={(key) => remove([key])}
            onOpenChat={(key) => key && goTo(chatPath(key))}
            onSeeDenied={(runId) => goTo(`/automations/runs?run=${encodeURIComponent(runId)}`)}
            phone={phone}
            gate={gate}
            renderPanel={renderPanel}
          />
        </RemoveVerbContext.Provider>
      )}
      <Tray keys={view.tray} rowsByKey={rowsByKey} onRemove={remove} />
    </div>,
  )
}
