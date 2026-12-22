import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { useMediaQuery } from '../../../../hooks/useMediaQuery.js'
import { chatPath } from '../../sessions/ProjectsSessionsProvider.jsx'
import {
  countTerminals, isQueueRow, isWaitingRow, oneRowPerKey, panelKey, panelOf, queueRows, rowKey, rowState, sortRows, waitingSummary, withRunDetails, PROJECT_ROW_FILTERS, ROW_FILTERS,
} from './activityModel.js'
import ActivityList from './ActivityList.jsx'
import ScheduleBlock from './ScheduleBlock.jsx'
import GridNotice from './GridNotice.jsx'
import GridSheet from './GridSheet.jsx'
import LiveGrid from './LiveGrid.jsx'
import MobileMonitor from './MobileMonitor.jsx'
import { usePanelsPerRow } from './monitorPrefs.js'
import { ProjectNameProvider } from './projectNameContext.js'
import { useActivity } from './useActivity.js'
import { useOnScreen } from './useOnScreen.js'
import { gridText, useMonitorLayout } from './useMonitorLayout.js'
import './Monitor.css'

export const PHONE_QUERY = '(max-width: 767px)'
export const DESKTOP_QUERY = '(min-width: 1280px)'
const ANNOUNCE_EVERY_MS = 2000

// The ONE status region of the monitor: what changed state since the last poll, at most one sentence every 2 s (the
// newest wins). Never a live region per panel.
// The missed occurrences the server reports in `schedules[].last_run`, keyed by (automation, occurrence): the first ready read
// is only the base and announces nothing; several new ones in one read become one sentence with a count.
export function newMissedOccurrences(schedules, seen) {
  const fresh = []
  for (const item of schedules ?? []) {
    const last = item.last_run
    if (!last || last.failure_kind !== 'schedule_missed') continue
    const key = `${item.automation_id}:${last.occurrence_at ?? last.id}`
    if (!seen.has(key)) {
      seen.add(key)
      fresh.push(item)
    }
  }
  return fresh
}

export function missedSentence(fresh) {
  if (fresh.length === 0) return null
  if (fresh.length === 1) return `${fresh[0].name}: um horário foi perdido e não rodou.`
  return `${fresh.length} horários foram perdidos e não rodaram.`
}

// The sentence a person's own action asks for (`announce`) is written at once, ahead of the 2 s limit, and restarts the
// clock; the state changes of the queue keep the limit. The same sentence twice in a row still counts as a new write.
function useStateAnnouncer(rows, ready, schedules = null) {
  const [text, setText] = useState('')
  const [repeat, setRepeat] = useState(false)
  const previousRef = useRef(null)
  const queueRef = useRef(null)
  const lastRef = useRef(0)
  const timerRef = useRef(null)
  const missedSeenRef = useRef(null)
  useEffect(() => {
    if (!ready) return
    const previous = previousRef.current
    previousRef.current = new Map(rows.map((row) => [rowKey(row), row.status]))
    const firstRead = !previous
    let missed = null
    if (Array.isArray(schedules)) {
      if (!missedSeenRef.current) {
        missedSeenRef.current = new Set()
        newMissedOccurrences(schedules, missedSeenRef.current)
      } else missed = missedSentence(newMissedOccurrences(schedules, missedSeenRef.current))
    }
    if (firstRead && !missed) return
    const changed = firstRead ? [] : rows.filter((row) => previous.has(rowKey(row)) && previous.get(rowKey(row)) !== row.status)
    if (changed.length === 0 && !missed) return
    const row = changed[changed.length - 1]
    const summary = row && isWaitingRow(row) ? waitingSummary(row) : null
    if (missed) queueRef.current = missed
    else {
      queueRef.current = isWaitingRow(row)
        ? `${row.title} entrou em espera.${summary ? ` Nova ${summary.replace(/^tentativa/, 'tentativa:')}.` : ''}`
        : `${row.title}: ${rowState(row).label.toLocaleLowerCase('pt-BR')}.`
    }
    const flush = () => {
      timerRef.current = null
      lastRef.current = Date.now()
      setText(queueRef.current)
    }
    const wait = ANNOUNCE_EVERY_MS - (Date.now() - lastRef.current)
    if (wait <= 0) flush()
    else if (!timerRef.current) timerRef.current = setTimeout(flush, wait)
  }, [rows, ready, schedules])
  useEffect(() => () => clearTimeout(timerRef.current), [])
  const announce = useCallback((sentence) => {
    clearTimeout(timerRef.current)
    timerRef.current = null
    queueRef.current = null
    lastRef.current = Date.now()
    setText(sentence)
    setRepeat((current) => !current)
  }, [])
  return { text: repeat ? `${text}\u200b` : text, announce }
}

const VIEWS = [
  { id: 'queue', slot: 'v3-mon-fold-body' },
  { id: 'grid', slot: 'v3-mon-grid-slot' },
]

// The switch of the phone between its two views: a tablist of two tabs, automatic activation (only the shown view is
// visible, switching is light). "Grade · n" says how many panels the active grid holds.
function PhoneViewSwitch({ view, panelCount, onChange }) {
  const onKeyDown = (event) => {
    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return
    event.preventDefault()
    const index = VIEWS.findIndex((item) => item.id === view)
    let next = index
    if (event.key === 'ArrowRight') next = (index + 1) % VIEWS.length
    else if (event.key === 'ArrowLeft') next = (index - 1 + VIEWS.length) % VIEWS.length
    else if (event.key === 'Home') next = 0
    else next = VIEWS.length - 1
    onChange(VIEWS[next].id)
    event.currentTarget.querySelectorAll('[role="tab"]')[next]?.focus()
  }
  const label = { queue: 'Fila', grid: `Grade, ${panelCount} ${panelCount === 1 ? 'painel' : 'painéis'}` }
  const text = { queue: 'Fila', grid: `Grade · ${panelCount}` }
  return (
    <div className="v3-mon-views" role="tablist" aria-label="Visão do monitor" onKeyDown={onKeyDown}>
      {VIEWS.map((item) => {
        const on = item.id === view
        return (
          <button
            key={item.id}
            type="button"
            role="tab"
            id={`v3-mon-view-${item.id}`}
            aria-selected={on}
            aria-controls={item.slot}
            aria-label={label[item.id]}
            tabIndex={on ? 0 : -1}
            className={`v3-mon-filter v3-mon-view v3-type-body-sm${on ? ' v3-mon-filter--on' : ''}`}
            onClick={() => onChange(item.id)}
          >
            {text[item.id]}
          </button>
        )
      })}
    </div>
  )
}

// The monitor: the activity queue and the live grid of one source.
//   source: 'automations' (the runs) | 'project' (the chats and terminals of one project, `workspaceKey`); each source has
//           its own saved grids (useMonitorLayout)
//   markedKey: the row the address asked for ("Abrir no monitor" of a run): it starts selected and in view
//   navigate: the shell's navigate (open a chat, a terminal, the runs)
// Phone: two views, "Fila" (a list and one item at a time, MobileMonitor) and "Grade" (the grid in one column). Tablet:
// the queue folds above the grid. Desktop: side by side.
//   runDetails: Map run id -> run (what the activity row lacks); waiting: { actions, notify } of the runs (the actions of a
//   run that waits), both only for the automations
//   rowFilter(row): when given, only the rows it accepts exist for the screen (card 413: the monitor of a project)
//   projectName(key): the name of a project in the registry the host already reads (lot 3.5: the reasons name it)
export default function MonitorScreen({ source, workspaceKey = null, markedKey = null, navigate, runDetails = null, waiting = null, scheduleInfo = null, toast = null, projectName = null, rowFilter = null }) {
  const activity = useActivity({ source, workspaceKey })
  const grids = useMonitorLayout({ source, workspaceKey })
  const [panelsPerRow, setPanelsPerRow] = usePanelsPerRow()
  const phone = useMediaQuery(PHONE_QUERY)
  const desktop = useMediaQuery(DESKTOP_QUERY)
  const rows = useMemo(() => {
    const accepted = rowFilter ? activity.rows.filter(rowFilter) : activity.rows
    return sortRows(oneRowPerKey(withRunDetails(accepted.filter(isQueueRow), runDetails)))
  }, [activity.rows, runDetails, rowFilter])
  const rowsByKey = useMemo(() => new Map(rows.map((row) => [rowKey(row), row])), [rows])
  const pinnedKeys = useMemo(() => new Set(grids.panels.map(panelKey)), [grids.panels])
  const { text: announcement, announce } = useStateAnnouncer(rows, activity.status === 'ready', source === 'automations' ? activity.schedules : null)
  const [queueOpen, setQueueOpen] = useState(null)
  // Only a project has older chats to show. The grid keeps reading every row; this narrows the queue alone.
  const [showAllChats, setShowAllChats] = useState(false)
  const listed = useMemo(
    () => queueRows(rows, { showAll: showAllChats, keep: new Set([...pinnedKeys, markedKey]) }),
    [rows, showAllChats, pinnedKeys, markedKey],
  )
  const rowFilters = source === 'project' ? PROJECT_ROW_FILTERS : ROW_FILTERS
  const allChats = source === 'project'
    ? { checked: showAllChats, hidden: rows.length - listed.length, onChange: setShowAllChats }
    : null

  const openChat = useCallback((key) => key && navigate(chatPath(key)), [navigate])
  const openProcess = useCallback((row) => navigate(chatPath(row.refs?.pty_session_key ?? row.id)), [navigate])
  const seeDenied = useCallback((runId) => navigate(`/automations/runs?run=${encodeURIComponent(runId)}`), [navigate])
  const openAutomation = useCallback((id) => navigate(id == null ? '/automations' : `/automations/${id}`), [navigate])
  const createAutomation = useCallback(() => navigate('/automations/new'), [navigate])
  const gridName = grids.active?.name ?? null
  const pin = useCallback(async (selected) => {
    const result = await grids.pin(selected.map(panelOf))
    if (result.ok && selected.length > 0) {
      const name = result.layout?.name ?? gridName
      announce(selected.length === 1 ? gridText.pinned(selected[0].title, name) : `${selected.length} itens fixados na grade “${name}”.`)
    }
    return result
  }, [grids, gridName, announce])
  const unpin = useCallback(async (key) => {
    const title = rowsByKey.get(key)?.title ?? 'Item fora da fila'
    const result = await grids.unpin(key)
    if (result.ok && result.layout) announce(gridText.unpinned(title, result.layout.name))
    return result
  }, [grids, rowsByKey, announce])

  // -- the phone's two views (ADR-AUT-41): "Fila" and "Grade", over ONE tree ----------------------------------------
  const rootRef = useRef(null)
  const gridSlotRef = useRef(null)
  const gridOnScreen = useOnScreen(gridSlotRef)
  const [phoneView, setPhoneView] = useState('queue')
  // Decided while rendering (never in an effect, where one commit would hide the grid and let go of its terminal):
  // opening already narrow starts on "Fila"; falling to the phone with the grid on screen starts on "Grade" (A7, C144).
  const [seenPhone, setSeenPhone] = useState(phone)
  if (seenPhone !== phone) {
    setSeenPhone(phone)
    if (phone) setPhoneView(gridOnScreen ? 'grid' : 'queue')
  }
  const gridShown = !phone || phoneView === 'grid'
  const queueShown = phone && phoneView === 'queue'
  // A focus asked for a node that a view change unhides: taken after the commit that shows it.
  const focusAfterRef = useRef(null)
  const [focusRequest, setFocusRequest] = useState(0)
  useLayoutEffect(() => {
    const selector = focusAfterRef.current
    if (!selector) return
    focusAfterRef.current = null
    rootRef.current?.querySelector(selector)?.focus()
  }, [focusRequest, phoneView])
  const showView = useCallback((view, focusSelector = null) => {
    focusAfterRef.current = focusSelector
    setPhoneView(view)
    setFocusRequest((count) => count + 1)
  }, [])
  const goToQueue = useCallback(() => showView('queue', '#v3-mon-queue-title, [data-item-back]'), [showView])
  const openGrid = useCallback(() => showView('grid', '#v3-mon-grid-title'), [showView])

  // The sheet of grids of the phone: closes when the device stops being a phone (C145), the focus then on the open tab.
  const [sheetOpen, setSheetOpen] = useState(false)
  if (sheetOpen && !phone) setSheetOpen(false)
  const phoneRef = useRef(phone)
  phoneRef.current = phone
  const openSheet = useCallback(() => setSheetOpen(true), [])
  const closeSheet = useCallback(() => setSheetOpen(false), [])
  const sheetFocusBack = useCallback(
    () => (phoneRef.current ? null : rootRef.current?.querySelector('[role="tab"][aria-selected="true"]') ?? null),
    [],
  )

  const pinRow = useCallback((row) => pin([row]), [pin])
  const notice = grids.notice ? (
    <GridNotice notice={grids.notice} undo={null} onDismissNotice={grids.dismissNotice} onRetry={grids.retry} />
  ) : null

  const status = activity.status === 'ready' && grids.status === 'failed' ? 'ready' : activity.status
  const queue = phone ? (
    <MobileMonitor
      status={activity.status}
      rows={listed}
      allChats={allChats}
      rowFilters={rowFilters}
      onRetry={activity.refetch}
      onOpenChat={openChat}
      onOpenProcess={openProcess}
      onSeeDenied={seeDenied}
      markedKey={markedKey}
      waiting={waiting}
      gridName={grids.status === 'ready' ? gridName : null}
      pinnedKeys={pinnedKeys}
      onPin={pinRow}
      onUnpin={unpin}
      onOpenSheet={grids.status === 'ready' ? openSheet : null}
      onOpenGrid={openGrid}
      inView={queueShown}
      notice={notice}
    />
  ) : (
    <ActivityList
      status={status}
      rows={listed}
      allChats={allChats}
      rowFilters={rowFilters}
      error={activity.error}
      pinnedKeys={pinnedKeys}
      pinnedTerminals={countTerminals(grids.panels)}
      gridName={gridName}
      onPin={pin}
      onUnpin={unpin}
      onRetry={activity.refetch}
      onOpenProcess={openProcess}
      markedKey={markedKey}
      waiting={waiting}
    />
  )

  const grid = grids.status === 'failed' ? (
    <section className="v3-mon-grid" aria-labelledby="v3-mon-grid-title">
      <h2 id="v3-mon-grid-title" tabIndex={-1} className="v3-type-title-sm">Grade ao vivo</h2>
      <div className="v3-mon-state" role="alert">
        <p className="v3-type-body-sm"><b>Não consegui carregar a grade.</b></p>
        <button type="button" className="v3-mon-link v3-mon-touch" onClick={grids.retry}>Tentar de novo</button>
      </div>
    </section>
  ) : (
    <LiveGrid
      grids={grids}
      announce={announce}
      queueReady={activity.status === 'ready'}
      rowsByKey={rowsByKey}
      panelsPerRow={panelsPerRow}
      onPanelsPerRowChange={setPanelsPerRow}
      onUnpin={unpin}
      onOpenChat={openChat}
      onSeeDenied={seeDenied}
      waiting={waiting}
      phone={phone}
      inView={gridShown}
      onOpenSheet={openSheet}
      onGoToQueue={goToQueue}
    />
  )

  // ONE tree at every width (ADR-AUT-41, CA17), always three places: [top strip, queue, grid]. The top strip is the
  // view switch (phone), the fold of the queue (tablet) or nothing (desktop); the queue is MobileMonitor (phone) or
  // ActivityList, hidden while out of view; the grid is the SAME LiveGrid everywhere, hidden on the phone's "Fila" view.
  // Crossing 767/768 or 1279/1280 only swaps the strip and the queue: the grid and its connected terminal stay.
  const open = desktop || (queueOpen ?? (grids.panels.length === 0 || Boolean(markedKey)))
  let strip = null
  if (phone) {
    strip = <PhoneViewSwitch view={phoneView} panelCount={grids.panels.length} onChange={(view) => showView(view)} />
  } else if (!desktop) {
    // Tablet: the queue folds above the grid; open while nothing is pinned or the address marks a row ("Abrir no
    // monitor"), folded otherwise once something is pinned (until the person chooses).
    strip = (
      <button type="button" className="v3-mon-fold v3-type-body-sm" aria-expanded={open} aria-controls="v3-mon-fold-body" onClick={() => setQueueOpen(!open)}>
        Fila de atividade · {listed.length}
      </button>
    )
  }
  const content = (
    <div className={`v3-mon-layout ${desktop ? 'v3-mon-layout--side' : 'v3-mon-layout--stacked'}`}>
      {strip}
      <div id="v3-mon-fold-body" className="v3-mon-layout__queue" hidden={phone ? !queueShown : !open}>{queue}</div>
      <div id="v3-mon-grid-slot" ref={gridSlotRef} className="v3-mon-layout__grid" hidden={!gridShown}>{grid}</div>
    </div>
  )

  return (
    <ProjectNameProvider value={projectName}>
      <div ref={rootRef} className="v3-mon" data-source={source}>
        <p role="status" className="v3-mon-sr-only">{announcement}</p>
        {source === 'automations' ? (
          <ScheduleBlock schedules={activity.schedules} onOpenAutomation={openAutomation} onCreate={createAutomation} scheduleInfo={scheduleInfo} toast={toast} />
        ) : null}
        {content}
        <GridSheet open={sheetOpen && phone} grids={grids} announce={announce} onClose={closeSheet} returnFocusTo={sheetFocusBack} />
      </div>
    </ProjectNameProvider>
  )
}

