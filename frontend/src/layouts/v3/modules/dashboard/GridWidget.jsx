import { useEffect, useId, useRef, useState } from 'react'
import Button from '../../components/Button/Button.jsx'
import { useToast } from '../../components/Toast/toastContext.js'
import { chatPath } from '../../sessions/ProjectsSessionsProvider.jsx'
import { useProjectsSessions } from '../../sessions/useProjectsSessions.js'
import { useFocusReturn } from '../monitor/focusReturn.js'
import { useRuns } from '../automations/useRuns.js'
import {
  isEndedRun, isWaitingRow, originLabel, panelKey, panelOf, rowState, withRunDetails,
} from '../monitor/activityModel.js'
import LiveGrid, { DeadPanel } from '../monitor/LiveGrid.jsx'
import PanelHeader, { RemoveVerbContext } from '../monitor/PanelHeader.jsx'
import '../automations/Automations.css'
import '../monitor/Monitor.css'
import { useDashboard } from './DashboardProvider.jsx'
import { dashboardText } from './dashboardText.js'
import { useWaitingRequests } from './WaitingWidget.jsx'
import { endedKeys, removalOf, rowsByKeyOf, swapTargets } from './gridModel.js'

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

// The runs of the automations, read only while a panel waits for its next attempt: what the row of the activity lacks
// and the actions of the wait.
function WaitingRuns({ onRead }) {
  const runs = useRuns()
  useEffect(() => onRead(runs), [runs, onRead])
  return null
}

// Which panel on screen leaves for the one of the tray.
function SwapChoice({ incoming, seated, rowsByKey, onSwap, onCancel }) {
  const firstRef = useRef(null)
  useEffect(() => firstRef.current?.querySelector('button')?.focus(), [])
  const targets = swapTargets(panelOf(incoming.row), seated)
    .map((panel) => ({ key: panelKey(panel), title: rowsByKey.get(panelKey(panel))?.title }))
    .filter((target) => target.title)
  return (
    <div ref={firstRef} className="v3-dash-tray__swap">
      <p className="v3-type-caption">{dashboardText.swapQuestion(incoming.row.title)}</p>
      {targets.map((target) => (
        <Button
          key={target.key}
          size="sm"
          aria-label={dashboardText.swapWithLabel(target.title, incoming.row.title)}
          onClick={() => onSwap({ key: incoming.key, title: incoming.row.title }, target)}
        >
          {target.title}
        </Button>
      ))}
      <Button size="sm" variant="text" onClick={onCancel}>{dashboardText.cancel}</Button>
    </div>
  )
}

// Whether "Esperando você" lists this item: its conversation asks for something, under any of the keys it goes by.
function isRequested(key, row, requests) {
  const refs = row.refs ?? {}
  const conversations = [key, refs.chat_session_key, refs.pty_session_key, refs.attempt_id && `automation:${refs.attempt_id}`]
  return row.status === 'awaiting_permission' || conversations.some((conversation) => requests.has(`chat:${conversation}`))
}

// "Sem espaço (n)": who waits for a seat, at the foot of the grid.
function Tray({ keys, seated, rowsByKey, onRemove, onSwap }) {
  const [open, setOpen] = useState(false)
  const [swapping, setSwapping] = useState(null)
  const id = useId()
  const requests = new Set(useWaitingRequests().map((item) => item.id))
  const rows = keys.map((key) => [key, rowsByKey.get(key)]).filter(([, row]) => row)
  if (rows.length === 0) return null
  const waiting = rows.filter(([key, row]) => isRequested(key, row, requests)).length
  // The choice leaves with its buttons: the focus goes back to the one that opened it.
  const closeSwap = (index) => {
    document.getElementById(`${id}-swap-${index}`)?.focus()
    setSwapping(null)
  }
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
          {rows.map(([key, row], index) => (
            <li key={key}>
              <div className="v3-dash-tray__row">
                <div className="v3-dash-tray__text">
                  <p className="v3-type-body-sm">{row.title}</p>
                  <p className="v3-dash-muted v3-type-caption">{originLabel(row)} · {rowState(row).label}</p>
                </div>
                {/* An ended run gives its seat up to anything live: it has none to take. */}
                {isEndedRun(row) ? null : (
                  <Button
                    id={`${id}-swap-${index}`}
                    size="sm"
                    aria-label={dashboardText.swapLabel(row.title)}
                    aria-expanded={swapping === key}
                    onClick={() => setSwapping(swapping === key ? null : key)}
                  >
                    {dashboardText.swap}
                  </Button>
                )}
                <Button size="sm" aria-label={dashboardText.removePanelLabel(row.title)} onClick={() => onRemove([key])}>
                  {dashboardText.removePanel}
                </Button>
              </div>
              {swapping === key ? (
                <SwapChoice
                  incoming={{ key, row }}
                  seated={seated}
                  rowsByKey={rowsByKey}
                  onSwap={(incoming, outgoing) => {
                    closeSwap(index)
                    onSwap(incoming, outgoing)
                  }}
                  onCancel={() => closeSwap(index)}
                />
              ) : null}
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
export default function GridWidget({ layout, board, names, titleRef, onAddChats }) {
  const { removePanels, swapPanels, limits } = useDashboard()
  const toast = useToast()
  const [runs, setRuns] = useState(null)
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

  const hasWaiting = Boolean(view?.panels.some((panel) => isWaitingRow(rowsByKey.get(panelKey(panel)))))
  const details = hasWaiting && runs?.status === 'ready' ? new Map(runs.runs.map((run) => [run.id, run])) : null
  const gridRows = details ? rowsByKeyOf(withRunDetails(activity.rows, details)) : rowsByKey
  // No `ack`: the strip of an ended run offers nothing here.
  const waiting = hasWaiting && runs ? {
    actions: { retryNow: runs.retryNow, switchAgent: runs.switchAgent, cancel: runs.cancel },
    notify: (text, kind) => toast.push({ text, kind }),
  } : null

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
      {activity.error ? <p className="v3-dash-muted v3-type-caption">{dashboardText.gridStale}</p> : null}
      {ended.length > 1 ? (
        <div className="v3-dash-grid__bar">
          <Button size="sm" onClick={() => remove(ended)}>{dashboardText.removeEnded(ended.length)}</Button>
        </div>
      ) : null}
      {empty ? (
        <div className="v3-dash-grid__state">
          <p className="v3-dash-muted v3-type-body-sm">{layout.auto ? dashboardText.gridEmptyAuto : dashboardText.gridEmpty}</p>
          {layout.auto ? null : <Button size="sm" onClick={onAddChats}>{dashboardText.addChats}</Button>}
        </div>
      ) : (
        <RemoveVerbContext.Provider value={dashboardText.removePanel}>
          <LiveGrid
            grids={{ status: 'ready', layouts: [{ ...layout, panels: view.panels }], limits, activeId: null, busy: false }}
            gridId={layout.id}
            embedded
            emptyContent={<></>}
            rowsByKey={gridRows}
            waiting={waiting}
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
      <Tray
        keys={view.tray}
        seated={view.panels}
        rowsByKey={rowsByKey}
        onRemove={remove}
        onSwap={(incoming, outgoing) => swapPanels(layout.id, incoming, outgoing)}
      />
      {hasWaiting ? <WaitingRuns onRead={setRuns} /> : null}
    </div>,
  )
}
