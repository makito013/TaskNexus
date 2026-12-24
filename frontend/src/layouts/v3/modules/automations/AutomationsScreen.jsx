import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import Button from '../../components/Button/Button.jsx'
import Panel from '../../components/Panel/Panel.jsx'
import { useToast } from '../../components/Toast/toastContext.js'
import { useIslandReport } from '../../IslandContext.jsx'
import { moduleById } from '../../modules.js'
import { resolveProjectName } from '../chat/useProjectName.js'
import { useWorkspaceRegistry } from '../projects/useWorkspaceRegistry.js'
import ActivityTab from './ActivityTab.jsx'
import AutomationEditor from './AutomationEditor.jsx'
import AutomationList from './AutomationList.jsx'
import { AutomationsProvider } from './AutomationsContext.jsx'
import RunNowDialog from './RunNowDialog.jsx'
import RunsTab from './RunsTab.jsx'
import { isActive, isWaiting } from './runStates.js'
import { clearOrphanDrafts } from './editorDraft.js'
import { countUnseenErrors, writeSeenAt } from './runsSeen.js'
import { useAutomations } from './useAutomations.js'
import { useCapabilities } from './useCapabilities.js'
import { useRuns } from './useRuns.js'
import { useRunsSeen } from './useRunsSeen.js'
import { useScheduleInfo } from './useScheduleInfo.js'
import { useClockSkewNote } from './useServerClock.js'
import './Automations.css'

export const AUTOMATIONS_PATH = '/automations'
const TABS = [
  { id: 'list', label: 'Automações', path: AUTOMATIONS_PATH },
  { id: 'runs', label: 'Execuções', path: `${AUTOMATIONS_PATH}/runs` },
  { id: 'activity', label: 'Fila de atividade', path: `${AUTOMATIONS_PATH}/activity` },
]
const tabId = (id) => `v3-auto-tab-${id}`
const panelId = (id) => `v3-auto-panel-${id}`

// The tabs are routes (the browser's back button walks them). Arrows, Home and End move AND activate (WAI-ARIA tabs
// with automatic activation).
function Tabs({ active, onSelect, counters }) {
  const listRef = useRef(null)
  const move = (event, index) => {
    let target = null
    if (event.key === 'ArrowRight') target = (index + 1) % TABS.length
    else if (event.key === 'ArrowLeft') target = (index - 1 + TABS.length) % TABS.length
    else if (event.key === 'Home') target = 0
    else if (event.key === 'End') target = TABS.length - 1
    if (target === null) return
    event.preventDefault()
    onSelect(TABS[target])
    listRef.current?.querySelectorAll('[role="tab"]')[target]?.focus()
  }
  return (
    <div className="v3-auto-tabs" role="tablist" aria-label="Seções de Automações" ref={listRef}>
      {TABS.map((tab, index) => {
        const selected = tab.id === active
        const counter = counters[tab.id]
        return (
          <button
            key={tab.id}
            id={tabId(tab.id)}
            type="button"
            role="tab"
            aria-selected={selected}
            aria-controls={panelId(tab.id)}
            aria-label={counter ? counter.label : undefined}
            tabIndex={selected ? 0 : -1}
            className={`v3-auto-tab v3-type-body-sm${selected ? ' v3-auto-tab--active' : ''}`}
            onClick={() => onSelect(tab)}
            onKeyDown={(event) => move(event, index)}
          >
            {tab.label}
            {counter ? <span className="v3-auto-tab__count v3-type-mono-sm" aria-hidden="true">{counter.count}</span> : null}
          </button>
        )
      })}
    </div>
  )
}

function Loading() {
  return (
    <div role="status" aria-busy="true">
      <span className="v3-auto-sr-only">Carregando as automações…</span>
      <div aria-hidden="true" className="v3-auto-skeletons">
        {[0, 1, 2].map((index) => (
          <div key={index} className="v3-auto-skeleton">
            <i className="v3-auto-skeleton__bar v3-auto-skeleton__bar--wide" />
            <i className="v3-auto-skeleton__bar" />
          </div>
        ))}
      </div>
    </div>
  )
}

function LoadFailure({ onRetry }) {
  return (
    <Panel notice="fin" role="alert">
      <b>Não consegui carregar as automações.</b> Nada foi alterado.{' '}
      <Button variant="secondary" size="sm" onClick={onRetry}>Tentar de novo</Button>
    </Panel>
  )
}

// The module Automações: the heading, the tabs (Automações, Execuções, Fila de atividade) and the editor. The h1
// renders in every state (the shell moves the focus to it). The data is read once here and handed down by context.
//   route: the route of modules.js ({ tab: 'list' | 'runs' | 'activity' | 'editor', automationId, cloneFromId? })
//   navigate, replace: the shell's (`replace` changes the address without a new entry in the history); search: its query string ("?run=<id>" marks a run of the list)
//   registerLeaveGuard(guard): the shell's hook for the editor's "Sair sem salvar?" (card 412); absent, only the
//     editor's own back button asks
export default function AutomationsScreen({ route, navigate, replace = null, search = '', registerLeaveGuard = null }) {
  const toast = useToast()
  const capabilities = useCapabilities()
  const runs = useRuns()
  const automations = useAutomations({ onRunCreated: runs.refetch })
  // The zone and the clock of the server are read here, not only in the editor: the list already needs the offset for its first "em X".
  const scheduleInfo = useScheduleInfo()
  const skewNote = useClockSkewNote()
  const [runNowTarget, setRunNowTarget] = useState(null)
  const seen = useRunsSeen()
  // The automation the editor just saved: its row is shown, marked and focused when the list comes back (CA10).
  const [savedId, setSavedId] = useState(null)
  const tab = route?.tab ?? 'list'

  // The mark is for the return from that save only: opening any other tab or editor drops it.
  useEffect(() => {
    if (tab !== 'list') setSavedId(null)
  }, [tab])

  // The drafts of automations that no longer exist are dropped once the list is known (C13).
  useEffect(() => {
    if (automations.status === 'ready') clearOrphanDrafts(automations.automations.map((item) => item.id))
  }, [automations.status, automations.automations])

  useEffect(() => {
    document.title = 'Automações · TaskNexus'
  }, [])

  const go = useCallback((path) => navigate(path), [navigate])
  const openRunNow = useCallback((automation, options = {}) => setRunNowTarget({ automation, ...options }), [])
  const closeRunNow = useCallback(() => setRunNowTarget(null), [])

  // "Erros" was shown: its failures, up to that instant, are seen on this device.
  const markErrorsSeen = useCallback((newest) => {
    if (newest <= seen.at) return
    writeSeenAt(newest)
  }, [seen.at])

  // What waits for a decision is counted by the server (the same number on every device; only deciding lowers it). The
  // failures not seen yet are counted here, among the newest runs.
  const attention = runs.summary?.attention ?? 0
  const attentionText = `${attention}${runs.summary?.attention_capped ? '+' : ''}`
  const unseenErrors = useMemo(() => countUnseenErrors(runs.runs, seen), [runs.runs, seen])
  const activeCount = useMemo(() => runs.runs.filter(isActive).length, [runs.runs])
  const waitingCount = useMemo(() => runs.runs.filter(isWaiting).length, [runs.runs])
  const counters = {
    runs: attention + unseenErrors > 0 ? {
      count: `${attention + unseenErrors}${runs.summary?.attention_capped ? '+' : ''}`,
      label: [
        'Execuções',
        attention > 0 ? `${attentionText} ${attention === 1 ? 'pede' : 'pedem'} atenção` : null,
        unseenErrors > 0 ? `${unseenErrors} ${unseenErrors === 1 ? 'erro não visto' : 'erros não vistos'}` : null,
      ].filter(Boolean).join(', '),
    } : null,
    activity: activeCount > 0 ? { count: activeCount, label: `Fila de atividade, ${activeCount} ${activeCount === 1 ? 'ativa' : 'ativas'}` } : null,
  }

  const failed = automations.status === 'failed'
  const loading = automations.status === 'loading'
  const island = useMemo(() => {
    if (failed) {
      return {
        message: 'Não consegui carregar as automações.',
        state: 'alert',
        actions: [{ label: 'Tentar de novo', onClick: automations.refetch }],
        bubble: 'sticky',
        // The panel of the failure is only on the tab of the list; the other tabs do not show it.
        ...(tab !== 'list' ? { announce: true } : null),
      }
    }
    const reading = loading ? { loading: true } : null
    if (attention > 0 && tab !== 'runs') {
      return {
        message: `${attentionText} ${attention === 1 ? 'execução pede' : 'execuções pedem'} sua atenção.`,
        state: 'alert',
        actions: [{ label: 'Ver execuções', onClick: () => go(`${TABS[1].path}?view=attention`) }],
        ...reading,
      }
    }
    if (unseenErrors > 0 && tab !== 'runs') {
      return {
        message: `${unseenErrors} ${unseenErrors === 1 ? 'execução com erro ainda não vista' : 'execuções com erro ainda não vistas'}.`,
        state: 'alert',
        actions: [{ label: 'Ver execuções', onClick: () => go(`${TABS[1].path}?view=errors`) }],
        ...reading,
      }
    }
    if (waitingCount > 0 && tab !== 'runs') {
      return {
        message: `${waitingCount} ${waitingCount === 1 ? 'execução esperando' : 'execuções esperando'} para tentar de novo.`,
        state: 'idle',
        actions: [{ label: 'Ver execuções', onClick: () => go(`${TABS[1].path}?view=active&status=waiting_retry`) }],
        ...reading,
      }
    }
    return { message: moduleById('automations').islandMessage, state: 'idle', actions: [], ...reading }
  }, [failed, loading, attention, attentionText, unseenErrors, waitingCount, tab, automations.refetch, go])
  useIslandReport('automations', island)

  // The name of a project by its key (lot 3.5: the reasons of a run name the card's project, never its path).
  const registry = useWorkspaceRegistry()
  const projectName = useCallback(
    (key) => resolveProjectName(key, registry.index?.projectByKey ? registry.index : null) || null,
    [registry.index],
  )
  const data = useMemo(
    () => ({ capabilities, automations, runs, scheduleInfo, go, openRunNow, toast, projectName, registerLeaveGuard, savedId, markSaved: setSavedId }),
    [capabilities, automations, runs, scheduleInfo, go, openRunNow, toast, projectName, registerLeaveGuard, savedId],
  )

  const handleCreated = useCallback((run) => {
    closeRunNow()
    toast.push({
      text: run.card_id != null ? `Execução criada para #${run.card_id}.` : 'Execução criada.',
      kind: 'info',
      action: { label: 'Ver no monitor', onSelect: () => go(`${TABS[2].path}?run=${encodeURIComponent(run.id)}`) },
    })
  }, [closeRunNow, toast, go])

  const dialog = runNowTarget ? (
    <RunNowDialog
      key={`${runNowTarget.automation.id}:${runNowTarget.cardId ?? ''}`}
      automation={runNowTarget.automation}
      initialCard={runNowTarget.card ?? (runNowTarget.cardId != null ? { id: runNowTarget.cardId } : null)}
      onClose={closeRunNow}
      onCreated={handleCreated}
      onViewRun={(runId) => { closeRunNow(); go(`${TABS[1].path}?run=${encodeURIComponent(runId)}`) }}
    />
  ) : null

  if (tab === 'editor') {
    return (
      <AutomationsProvider value={data}>
        <AutomationEditor
          key={route.cloneFromId != null ? `clone:${route.cloneFromId}` : route.automationId ?? 'new'}
          automationId={route.automationId}
          cloneFromId={route.cloneFromId}
        />
        {skewNote ? <p className="v3-type-caption v3-auto-muted v3-auto-skew">{skewNote}</p> : null}
        {dialog}
      </AutomationsProvider>
    )
  }

  return (
    <AutomationsProvider value={data}>
      <div className="v3-screen v3-auto-screen">
        <header className="v3-auto-header">
          <div className="v3-auto-header__text">
            <h1 tabIndex={-1} className="v3-type-title-lg v3-screen__title">Automações</h1>
            <p className="v3-type-body-sm v3-auto-muted">Ações que o agente roda sozinho, num chat novo, sem você precisar olhar.</p>
          </div>
          <Button variant="primary" onClick={() => go(`${AUTOMATIONS_PATH}/new`)}>Nova automação</Button>
        </header>

        <Tabs active={tab} onSelect={(next) => go(next.path)} counters={counters} />

        {TABS.map((item) => (
          <div
            key={item.id}
            id={panelId(item.id)}
            role="tabpanel"
            aria-labelledby={tabId(item.id)}
            hidden={item.id !== tab}
            className="v3-auto-panel"
          >
            {item.id === tab && item.id === 'list' && (
              automations.status === 'loading' ? <Loading />
                : failed ? <LoadFailure onRetry={automations.refetch} />
                  : <AutomationList />
            )}
            {item.id === tab && item.id === 'runs' && <RunsTab search={search} replace={replace} unseenErrors={unseenErrors} onErrorsSeen={markErrorsSeen} />}
            {item.id === tab && item.id === 'activity' && <ActivityTab search={search} />}
          </div>
        ))}
        {skewNote ? <p className="v3-type-caption v3-auto-muted v3-auto-skew">{skewNote}</p> : null}
      </div>
      {dialog}
    </AutomationsProvider>
  )
}
