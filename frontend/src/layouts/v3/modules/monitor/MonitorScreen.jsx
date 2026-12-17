import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useMediaQuery } from '../../../../hooks/useMediaQuery.js'
import { chatPath } from '../../sessions/ProjectsSessionsProvider.jsx'
import {
  countTerminals, isQueueRow, isWaitingRow, oneRowPerKey, panelKey, panelOf, rowKey, rowState, sortRows, waitingSummary, withRunDetails,
} from './activityModel.js'
import ActivityList from './ActivityList.jsx'
import ScheduleBlock from './ScheduleBlock.jsx'
import LiveGrid from './LiveGrid.jsx'
import MobileMonitor from './MobileMonitor.jsx'
import { usePanelsPerRow } from './monitorPrefs.js'
import { ProjectNameProvider } from './projectNameContext.js'
import { useActivity } from './useActivity.js'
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

// The monitor: the activity queue and the live grid of one source.
//   source: 'automations' (the runs) | 'project' (the chats and terminals of one project, `workspaceKey`); each source has
//           its own saved grids (useMonitorLayout)
//   markedKey: the row the address asked for ("Abrir no monitor" of a run): it starts selected and in view
//   navigate: the shell's navigate (open a chat, a terminal, the runs)
// Phone: a list and one item at a time (MobileMonitor). Tablet: the queue folds above the grid. Desktop: side by side.
//   runDetails: Map run id -> run (what the activity row lacks); waiting: { actions, notify } of the runs (the actions of a
//   run that waits), both only for the automations
//   projectName(key): the name of a project in the registry the host already reads (lot 3.5: the reasons name it)
export default function MonitorScreen({ source, workspaceKey = null, markedKey = null, navigate, runDetails = null, waiting = null, scheduleInfo = null, toast = null, projectName = null }) {
  const activity = useActivity({ source, workspaceKey })
  const grids = useMonitorLayout({ source, workspaceKey })
  const [panelsPerRow, setPanelsPerRow] = usePanelsPerRow()
  const phone = useMediaQuery(PHONE_QUERY)
  const desktop = useMediaQuery(DESKTOP_QUERY)
  const rows = useMemo(
    () => sortRows(oneRowPerKey(withRunDetails(activity.rows.filter(isQueueRow), runDetails))),
    [activity.rows, runDetails],
  )
  const rowsByKey = useMemo(() => new Map(rows.map((row) => [rowKey(row), row])), [rows])
  const pinnedKeys = useMemo(() => new Set(grids.panels.map(panelKey)), [grids.panels])
  const { text: announcement, announce } = useStateAnnouncer(rows, activity.status === 'ready', source === 'automations' ? activity.schedules : null)
  const [queueOpen, setQueueOpen] = useState(null)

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

  const status = activity.status === 'ready' && grids.status === 'failed' ? 'ready' : activity.status
  const queue = (
    <ActivityList
      status={status}
      rows={rows}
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

  let content
  if (phone) {
    content = (
      <MobileMonitor
        status={activity.status}
        rows={rows}
        onRetry={activity.refetch}
        onOpenChat={openChat}
        onOpenProcess={openProcess}
        onSeeDenied={seeDenied}
        markedKey={markedKey}
        waiting={waiting}
      />
    )
  } else {
    const grid = grids.status === 'failed' ? (
      <section className="v3-mon-grid" aria-labelledby="v3-mon-grid-title">
        <h2 id="v3-mon-grid-title" className="v3-type-title-sm">Grade ao vivo</h2>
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
      />
    )
    // ONE tree for desktop and tablet (same elements in the same places): crossing 1280 px only folds the queue, it never
    // remounts the grid, so no terminal panel lets go of its terminal and attaches again.
    const open = desktop || (queueOpen ?? (grids.panels.length === 0 || Boolean(markedKey)))
    content = (
      <div className={`v3-mon-layout ${desktop ? 'v3-mon-layout--side' : 'v3-mon-layout--stacked'}`}>
        {desktop ? null : (
          // Tablet: the queue folds above the grid; open while nothing is pinned or the address marks a row ("Abrir no
          // monitor"), folded otherwise once something is pinned (until the person chooses).
          <button type="button" className="v3-mon-fold v3-type-body-sm" aria-expanded={open} aria-controls="v3-mon-fold-body" onClick={() => setQueueOpen(!open)}>
            Fila de atividade · {rows.length}
          </button>
        )}
        <div id="v3-mon-fold-body" className="v3-mon-layout__queue" hidden={!open}>{queue}</div>
        {grid}
      </div>
    )
  }

  return (
    <ProjectNameProvider value={projectName}>
      <div className="v3-mon" data-source={source}>
        <p role="status" className="v3-mon-sr-only">{announcement}</p>
        {source === 'automations' ? (
          <ScheduleBlock schedules={activity.schedules} onOpenAutomation={openAutomation} onCreate={createAutomation} scheduleInfo={scheduleInfo} toast={toast} />
        ) : null}
        {content}
      </div>
    </ProjectNameProvider>
  )
}

