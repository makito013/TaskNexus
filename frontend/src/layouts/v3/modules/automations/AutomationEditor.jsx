import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import Button from '../../components/Button/Button.jsx'
import Dialog, { DialogIcon } from '../../components/Dialog/Dialog.jsx'
import Panel from '../../components/Panel/Panel.jsx'
import { useWorkspaceRegistry } from '../projects/useWorkspaceRegistry.js'
import { useAutomationsData } from './AutomationsContext.jsx'
import ApproveAllConfirm from './ApproveAllConfirm.jsx'
import CapabilityNotice from './CapabilityNotice.jsx'
import CommandField from './CommandField.jsx'
import OnFinishCard from './OnFinishCard.jsx'
import RetryField from './RetryField.jsx'
import ScheduleCard from './ScheduleCard.jsx'
import SentenceGaps from './SentenceGaps.jsx'
import ToolPermissionList from './ToolPermissionList.jsx'
import { TimezoneBanner } from './TimezoneBlock.jsx'
import TriggerCard from './TriggerCard.jsx'
import VariablePalette from './VariablePalette.jsx'
import { AGENT_KIND_LABELS, formatIn, hasBrokenVariable, secondsToMinutes } from './automationModel.js'
import {
  agentById, applyAgentChange, applyTrigger, capsOfAgent, fullPermissionText, projectScope, emptyForm, fieldIdFor, fieldLabelFor, firesByItself, formFromAutomation, isDirty,
  isEventTrigger, kindOfAgent, lossesOnAgentChange, modelLabel, modelsOf, modelUnavailable, MODEL_UNAVAILABLE_MESSAGE, toInput, requiredParamNames, slashCommandFolder, slashCommandMode, triggerHasCard,
  triggerMeta, validateForm,
} from './editorModel.js'
import { clearDraft, readDraft, writeDraft } from './editorDraft.js'
import { describeSaveRefusal } from './runErrors.js'
import { isScheduleKind, kindNeedsZone } from './scheduleModel.js'
import { formatServerWhen } from './serverClock.js'
import { useBoardColumns } from './useBoardColumns.js'
import { useCommandPreview } from './useCommandPreview.js'
import { useReadyCommands } from './useReadyCommands.js'

const LEAVE_TITLE_ID = 'v3-auto-leave-title'

// "Permissões do agente" of an agent that only runs with full permission (the Antigravity, Designer F5.2 with C23.3):
// no list to pick, and the confirmation of "Aprovar tudo" is still asked before saving.
function FullPermissionCard({ agentName, confirmed, problem, onConfirm }) {
  const [confirming, setConfirming] = useState(false)
  return (
    <section className="v3-auto-card" id="v3-auto-f-permissions" tabIndex={-1} aria-label="Permissões do agente">
      <h2 className="v3-type-label">Permissões do agente</h2>
      <div className="v3-callout v3-callout--warn">
        <DialogIcon name="alert" />
        <p className="v3-type-body-sm">{fullPermissionText(agentName)}</p>
      </div>
      {confirmed ? (
        <p className="v3-type-caption v3-auto-muted">Permissão total confirmada.</p>
      ) : (
        <div className="v3-auto-inline-actions">
          <Button variant="secondary" size="sm" onClick={() => setConfirming(true)}>Confirmar permissão total</Button>
        </div>
      )}
      {problem ? <p className="v3-msg v3-msg--err">{problem}</p> : null}
      {confirming ? (
        <ApproveAllConfirm
          unrestrictedAgent={agentName}
          onCancel={() => setConfirming(false)}
          onConfirm={() => { setConfirming(false); onConfirm() }}
        />
      ) : null}
    </section>
  )
}

function Skeleton() {
  return (
    <div className="v3-screen v3-auto-screen" role="status" aria-busy="true">
      <h1 tabIndex={-1} className="v3-type-title-lg v3-screen__title">Automação</h1>
      <span className="v3-auto-sr-only">Carregando a automação…</span>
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

function Blocked({ title, children, action }) {
  return (
    <div className="v3-screen v3-auto-screen">
      <h1 tabIndex={-1} className="v3-type-title-lg v3-screen__title">{title}</h1>
      <Panel notice="fin" role="alert">{children} {action}</Panel>
    </div>
  )
}

const focusById = (id) => document.getElementById(id)?.focus()

// What the server says is wrong with an automation that was saved (a column that was deleted since), in words. Shown
// when the editor opens, not only when the person saves.
const OPEN_PROBLEMS = {
  'trigger_config.column': 'A coluna do gatilho foi apagada. A automação não dispara até você escolher outra.',
  'trigger_config.columns': 'Uma coluna do filtro foi apagada. A automação não dispara até você ajustar o filtro.',
  'on_finish.move_to_column': 'A coluna do “Mover o card para” foi apagada. Escolha outra.',
}

// What the server says is wrong with a saved time automation, by code (the field `trigger_config` alone is ambiguous).
const OPEN_PROBLEMS_BY_CODE = {
  timezone_unavailable: 'O fuso do servidor não está disponível; a automação fica sem agendamento.',
  schedule_overdue: 'O horário passou e o disparo não aconteceu. Veja as execuções e o aviso do fuso.',
}
const openProblemText = (problem) => OPEN_PROBLEMS_BY_CODE[problem.code] ?? OPEN_PROBLEMS[problem.field] ?? null

function EditorBody({ existing, capabilities }) {
  const { automations, go, openRunNow, toast, scheduleInfo, registerLeaveGuard, markSaved } = useAutomationsData()
  const startForm = useMemo(() => (existing ? formFromAutomation(existing, capabilities.data) : emptyForm(capabilities.data)), [existing, capabilities.data])
  const [initial, setInitial] = useState(startForm)
  // A draft kept on this device (card 412) comes back over the saved form; the saved automation itself is not touched.
  const [restored] = useState(() => readDraft(existing?.id ?? null, startForm))
  const [form, setFormState] = useState(restored ? { ...startForm, ...restored, approveAllConfirmed: startForm.approveAllConfirmed } : startForm)
  const [draftNotice, setDraftNotice] = useState(Boolean(restored))
  const [saved, setSaved] = useState(existing)
  const [serverProblems, setServerProblems] = useState([])
  const [showProblems, setShowProblems] = useState(false)
  const [saving, setSaving] = useState(false)
  const [pendingAgent, setPendingAgent] = useState(null)
  // { proceed } while the "Sair sem salvar?" dialog asks; `proceed` goes where the person asked to go.
  const [leaving, setLeaving] = useState(null)
  const commandRef = useRef(null)
  const caps = capabilities.data
  const registry = useWorkspaceRegistry()
  const columns = useBoardColumns({ enabled: true })

  const setForm = useCallback((patch) => {
    setServerProblems([])
    setFormState((current) => ({ ...current, ...patch }))
  }, [])

  const agent = agentById(caps, form.agentId)
  const kind = kindOfAgent(caps, form.agentId)
  const agentCaps = capsOfAgent(caps, form.agentId)
  const projects = useMemo(() => {
    const list = (registry.index?.projects ?? []).filter((project) => !project.archived || project.key === form.folderRef)
    const options = list.map((project) => ({
      key: project.key, name: project.name, label: `${project.workspaceName} / ${project.name}`, workspaceName: project.workspaceName,
    }))
    // The saved project stays listed even when the registry lost it (the legacy filter names it by its key).
    for (const key of [form.folderRef, form.savedFolderRef]) {
      if (key && !options.some((option) => option.key === key)) options.push({ key, name: key, label: key })
    }
    return options
  }, [registry.index, form.folderRef, form.savedFolderRef])
  // What the card filter offers. The root folder of a workspace is left out: the workspace filter covers its cards.
  const workspaces = useMemo(() => (registry.index?.workspaces ?? []).filter((workspace) => !workspace.archived).map((workspace) => ({
    key: workspace.key,
    name: workspace.name,
    folders: workspace.projects.filter((project) => !project.archived && project.key !== workspace.key).map(({ key, name }) => ({ key, name })),
  })), [registry.index])

  // Lot 3.5 (contract C19.8): the "/" menu lists the global commands, and the project's too only with a fixed project.
  const slashEnabled = Boolean(agentCaps?.slash_commands)
  const commandsState = useReadyCommands({ folderRef: slashCommandFolder(form), agentId: form.agentId, enabled: slashEnabled })
  const slash = useMemo(
    () => ({ enabled: slashEnabled, commands: commandsState, mode: slashCommandMode(form), caps: agentCaps }),
    [slashEnabled, commandsState, form, agentCaps],
  )
  const previewParams = useMemo(() => Object.fromEntries(form.params.map((param) => [param.name, 'exemplo'])), [form.params])
  const previewable = Boolean(agent?.available)
    && form.command.trim() !== ''
    && !hasBrokenVariable(form.command)
    && !(agentCaps?.template_mode === 'env' && form.command.includes('{{'))
  const preview = useCommandPreview({ agentId: form.agentId, command: form.command, params: previewParams, enabled: previewable })

  const clientProblems = useMemo(
    () => validateForm(form, caps, {
      commands: commandsState.status === 'ready' ? commandsState.all : null,
      columns: columns.status === 'ready' ? columns.columns : null,
    }),
    [form, caps, commandsState, columns.status, columns.columns],
  )
  const problems = useMemo(() => [...clientProblems, ...serverProblems], [clientProblems, serverProblems])
  const shown = showProblems ? problems : serverProblems
  const problemOf = (...fields) => shown.find((problem) => fields.includes(problem.field))?.message
  const dirty = isDirty(form, initial)
  // The draft lives under the id of the saved automation ('new' until it is created).
  const draftKey = saved?.id ?? null

  // The latest values, for what outlives a render: the leave guard, the page events and a save that ends late.
  const latestRef = useRef(null)
  latestRef.current = { dirty, form, initial, draftKey }
  // Why the editor is done ('saved', 'kept' or 'discarded'), or null while it is open. Once done, no draft is written
  // and nothing asks before leaving (the editor's own navigation never meets its own dialog, C2).
  const closedRef = useRef(null)
  const mountedRef = useRef(false)
  const draftTimerRef = useRef(null)

  const cancelDraftWrite = useCallback(() => {
    window.clearTimeout(draftTimerRef.current)
    draftTimerRef.current = null
  }, [])
  // Writes the pending draft at once (C11, C12): only with changes, and only while the editor is open.
  const flushDraft = useCallback(() => {
    cancelDraftWrite()
    const latest = latestRef.current
    if (closedRef.current || !latest.dirty) return
    writeDraft(latest.draftKey, latest.initial, latest.form)
  }, [cancelDraftWrite])
  const close = useCallback((reason) => {
    closedRef.current = reason
    cancelDraftWrite()
  }, [cancelDraftWrite])

  // Autosave of the draft: while the form differs from the saved one it is kept on this device; back to equal, it goes.
  useEffect(() => {
    if (closedRef.current) return undefined
    if (!dirty) {
      clearDraft(draftKey)
      return undefined
    }
    draftTimerRef.current = window.setTimeout(flushDraft, 400)
    return cancelDraftWrite
  }, [dirty, form, initial, draftKey, flushDraft, cancelDraftWrite])

  // The short delay never loses text: the tab going to the background, the page going away or the editor unmounting
  // write the pending draft at once (the unmount writes only with changes and while open, so StrictMode is harmless).
  useEffect(() => {
    mountedRef.current = true
    const onVisibility = () => {
      if (document.visibilityState === 'hidden') flushDraft()
    }
    document.addEventListener('visibilitychange', onVisibility)
    window.addEventListener('pagehide', flushDraft)
    return () => {
      mountedRef.current = false
      document.removeEventListener('visibilitychange', onVisibility)
      window.removeEventListener('pagehide', flushDraft)
      flushDraft()
    }
  }, [flushDraft])

  // Closing or reloading the tab with unsaved changes asks first (the draft is kept either way). Not once the person
  // chose to leave: the switch to the V2 reloads the page right after.
  useEffect(() => {
    if (!dirty) return undefined
    const warn = (event) => {
      if (closedRef.current) return
      flushDraft()
      event.preventDefault()
      event.returnValue = ''
    }
    window.addEventListener('beforeunload', warn)
    return () => window.removeEventListener('beforeunload', warn)
  }, [dirty, flushDraft])

  // The leave guard (card 412): any way out of the editor (its back button, the rail, the island, a chat, the browser's
  // back, the switch to the V2) asks once when there are changes; with none, it just goes.
  const shouldAsk = useCallback(() => latestRef.current.dirty && !closedRef.current, [])
  const askToLeave = useCallback((proceed) => {
    if (shouldAsk()) setLeaving({ proceed })
    else proceed()
  }, [shouldAsk])
  useEffect(
    () => registerLeaveGuard?.({ shouldAsk, ask: (proceed) => setLeaving({ proceed }) }),
    [registerLeaveGuard, shouldAsk],
  )

  const insertAtCursor = useCallback((text, { atStart = false } = {}) => {
    const field = commandRef.current
    setServerProblems([])
    setFormState((current) => {
      const start = atStart ? 0 : (field?.selectionStart ?? current.command.length)
      const end = atStart ? 0 : (field?.selectionEnd ?? start)
      const next = `${current.command.slice(0, start)}${text}${atStart ? ' ' : ''}${current.command.slice(end)}`
      const caret = start + text.length + (atStart ? 1 : 0)
      window.setTimeout(() => {
        field?.focus()
        field?.setSelectionRange?.(caret, caret)
      }, 0)
      return { ...current, command: next }
    })
  }, [])

  const isNew = !saved
  const eventTrigger = isEventTrigger(form.triggerEvent)
  const timed = isScheduleKind(form.triggerEvent)
  const hasCard = triggerHasCard(form.triggerEvent)
  const pickTrigger = (event) => setForm(applyTrigger(form, event, { isNew, capabilities: caps }))
  const setSchedule = (patch) => setForm({ schedule: { ...form.schedule, ...patch } })

  const pickAgent = (agentId) => {
    if (agentId === form.agentId) return
    const lost = lossesOnAgentChange(form, caps, agentId)
    if (lost.length > 0) setPendingAgent({ agentId, lost })
    else setForm(applyAgentChange(form, caps, agentId))
  }
  const confirmAgent = () => {
    setForm(applyAgentChange(form, caps, pendingAgent.agentId))
    setPendingAgent(null)
  }

  const focusFirst = (list) => {
    const field = list[0]?.field
    window.setTimeout(() => focusById(fieldIdFor(field)), 0)
  }

  // What a saved automation still has to fix (a column deleted since, the zone of the server...), as the editor shows it.
  const openProblems = (saved?.problems ?? []).filter((item) => openProblemText(item))

  // The toast of a saved automation. It offers "Ligar" when the automation is off and fires by itself, and "Rodar
  // agora" when it can run (CA13). "Ligar" works from anywhere; "Rodar agora" opens its dialog in this module, so it
  // is not offered once the person already left the editor (`offerRun` false).
  const announceSaved = (answer, { offerRun }) => {
    const firesItself = answer.trigger_type === 'card_event' || answer.trigger_type === 'schedule'
    const runNow = offerRun && (answer.enabled || firesItself) ? { label: 'Rodar agora', onSelect: () => openRunNow(answer) } : null
    if (answer.trigger_type === 'schedule' && answer.enabled && answer.problems?.some((item) => item.code === 'timezone_unavailable')) {
      toast.push({ text: 'Automação salva, mas não dispara: o fuso do servidor não está disponível.', kind: 'info', action: runNow })
    } else if (answer.trigger_type === 'schedule' && answer.enabled) {
      const nextFire = answer.schedule?.next_fire_at
      toast.push({
        text: typeof nextFire === 'number'
          ? `Automação salva. Próximo disparo: ${formatServerWhen(nextFire, { iso: answer.schedule.next_fire_local })} · ${formatIn(nextFire)}.`
          : 'Automação salva.',
        kind: 'info',
        action: runNow,
      })
    } else if (firesItself && !answer.enabled) {
      toast.push({
        text: answer.trigger_type === 'schedule'
          ? 'Automação salva. Ela está desligada: ligue para começar a disparar nos horários.'
          : 'Automação salva. Ela está desligada: ligue para começar a disparar.',
        kind: 'info',
        action: { label: 'Ligar', onSelect: () => automations.setEnabled(answer.id, true).then((updated) => {
          // The server turned it on: the form and the saved copy follow, or the next save would turn it off again.
          const enabled = updated?.enabled ?? true
          setSaved((current) => (current && current.id === answer.id ? { ...current, enabled } : current))
          setInitial((current) => ({ ...current, enabled }))
          setFormState((current) => ({ ...current, enabled }))
        }).catch(() => toast.push({ text: 'Não consegui ligar a automação.', kind: 'error' })) },
      })
    } else {
      toast.push({ text: answer.trigger_type === 'card_event' ? 'Automação salva. Dispara a partir de agora.' : 'Automação salva.', kind: 'info', action: runNow })
    }
  }

  // Saving closes the editor and goes back to the list (card 412), unless the person already left (C5) or typed while
  // it was saving (C6): then what was typed stays as a draft over the new saved version, and nothing navigates.
  const save = async () => {
    setShowProblems(true)
    if (clientProblems.length > 0) {
      focusFirst(clientProblems)
      return
    }
    // Nothing changed and nothing open to fix: no write, back to the list (CA12).
    if (saved && !dirty && openProblems.length === 0) {
      close('saved')
      toast.push({ text: 'Nada a salvar.', kind: 'info' })
      go('/automations')
      return
    }
    const submitted = form
    const submittedKey = draftKey
    setSaving(true)
    setServerProblems([])
    try {
      const input = toInput(form, caps)
      const answer = saved ? await automations.update(saved.id, input) : await automations.create(input)
      const next = formFromAutomation(answer, caps)
      const latest = latestRef.current.form
      const typedMeanwhile = isDirty(latest, submitted)
      const stillHere = mountedRef.current && !closedRef.current
      cancelDraftWrite()
      clearDraft(submittedKey)
      if (typedMeanwhile && closedRef.current !== 'discarded') writeDraft(answer.id, next, latest)
      if (stillHere) {
        if (!typedMeanwhile) {
          close('saved')
          setFormState(next)
        }
        setInitial(next)
        setSaved(answer)
        setShowProblems(false)
        setDraftNotice(false)
      }
      announceSaved(answer, { offerRun: stillHere })
      if (stillHere && !typedMeanwhile) {
        markSaved?.(answer.id)
        go('/automations')
      }
    } catch (error) {
      const refusal = describeSaveRefusal(error)
      if (!mountedRef.current || closedRef.current) {
        // The person left while it was saving: only a toast can tell them.
        toast.push({ text: `Não consegui salvar “${submitted.name}”. ${refusal.message}`, kind: 'error' })
        return
      }
      const problem = { field: refusal.field ?? 'name', message: refusal.message }
      setServerProblems([problem])
      // A time that already passed cannot be switched on: the switch goes back, and the focus goes to the date.
      if (refusal.code === 'schedule_in_past') setFormState((current) => ({ ...current, enabled: false }))
      focusFirst([problem])
    } finally {
      if (mountedRef.current) setSaving(false)
    }
  }

  const discardDraft = () => {
    cancelDraftWrite()
    clearDraft(draftKey)
    setFormState(initial)
    setServerProblems([])
    setDraftNotice(false)
  }
  const leaveKeepingDraft = () => {
    writeDraft(draftKey, initial, form)
    close('kept')
    setLeaving(null)
    leaving.proceed()
  }
  const leaveDiscarding = () => {
    close('discarded')
    clearDraft(draftKey)
    setLeaving(null)
    leaving.proceed()
  }

  // The switch of an automation that fires by itself only controls the automatic firing: "Rodar agora" stays open.
  const savedByEvent = saved?.trigger_type === 'card_event' || saved?.trigger_type === 'schedule'
  const canRun = Boolean(saved) && !dirty && (saved.enabled || savedByEvent)
  const runHint = !saved ? 'Salve para rodar'
    : dirty ? 'Salve para rodar'
      : !saved.enabled ? (savedByEvent ? 'Roda uma vez, mesmo desligada.' : 'Desligada. Ligue na lista para rodar.')
        : null
  const meta = triggerMeta(caps, form.triggerEvent)
  const usedParams = requiredParamNames(form, kind)
  const projectName = projects.find((item) => item.key === form.folderRef)?.label ?? null
  const scope = projectScope(form, {
    nameOf: (key) => projects.find((item) => item.key === key)?.name ?? key,
    workspaceNameOf: (key) => workspaces.find((item) => item.key === key)?.name ?? key,
  })
  const models = modelsOf(caps)
  const modelGone = kind === 'claude' && modelUnavailable(form, caps)
  const modelError = modelGone ? MODEL_UNAVAILABLE_MESSAGE : problemOf('model')
  const limits = agentCaps?.limits?.max_duration_seconds
  const idleLimits = agentCaps?.limits?.idle_end_seconds
  const usesDescription = kind === 'terminal' ? form.command.includes('TN_CARD_DESCRIPTION') : form.command.includes('{{card.description}}')

  return (
    <div className="v3-screen v3-auto-screen v3-auto-editor">
      <header className="v3-auto-topbar">
        <Button variant="text" className="v3-auto-touch" onClick={() => askToLeave(() => go('/automations'))}>← Automações</Button>
        <h1 tabIndex={-1} className="v3-type-title-lg v3-screen__title v3-auto-topbar__title">{saved?.name ?? 'Nova automação'}</h1>
      </header>

      {draftNotice && dirty ? (
        <div className="v3-callout v3-callout--info" role="status">
          <DialogIcon name="alert" />
          {isNew ? (
            <p className="v3-type-body-sm">
              Continuando a automação que você começou.{' '}
              <button type="button" className="v3-auto-linkbtn" onClick={discardDraft}>Começar do zero</button>
            </p>
          ) : (
            <p className="v3-type-body-sm">
              Rascunho recuperado deste aparelho. A automação salva não mudou.{' '}
              <button type="button" className="v3-auto-linkbtn" onClick={discardDraft}>Descartar rascunho</button>
            </p>
          )}
        </div>
      ) : null}

      <div className="v3-auto-bar">
        <div className="v3-field v3-auto-bar__name">
          <label className="v3-field__label" htmlFor="v3-auto-f-name">Nome da automação</label>
          <input
            id="v3-auto-f-name"
            className="v3-input"
            value={form.name}
            maxLength={80}
            aria-invalid={problemOf('name') ? 'true' : undefined}
            aria-describedby={problemOf('name') ? 'v3-auto-name-error' : undefined}
            onChange={(event) => setForm({ name: event.target.value })}
          />
          {problemOf('name') ? <span id="v3-auto-name-error" className="v3-msg v3-msg--err">{problemOf('name')}</span> : null}
        </div>
        <div className="v3-auto-bar__actions">
          <Button
            variant="secondary"
            aria-disabled={!canRun || undefined}
            aria-describedby={runHint ? 'v3-auto-run-hint' : undefined}
            onClick={() => { if (canRun) openRunNow(saved) }}
          >
            Rodar agora
          </Button>
          <Button variant="primary" onClick={save} disabled={saving}>{saving ? 'Salvando…' : 'Salvar'}</Button>
        </div>
        {runHint ? <span id="v3-auto-run-hint" className="v3-type-caption v3-auto-muted">{runHint}</span> : null}
      </div>

      <SentenceGaps
        form={form}
        capabilities={caps}
        projects={projects}
        workspaces={workspaces}
        columns={columns}
        problems={shown}
        onChange={setForm}
        onAgentPick={pickAgent}
        onTrigger={pickTrigger}
        onFocusField={focusById}
      />

      {openProblems.length > 0 ? (
        <ul className="v3-auto-problems" role="status" aria-label="Precisa de ajuste">
          {openProblems.map((item) => (
            <li key={`${item.code}:${item.field}`} className="v3-msg v3-msg--warn">
              <DialogIcon name="alert" size={14} />
              <button type="button" className="v3-auto-linkbtn" onClick={() => focusById(fieldIdFor(item.field))}>{fieldLabelFor(item.field)}</button>
              : {openProblemText(item)}
            </li>
          ))}
        </ul>
      ) : null}

      {showProblems && problems.length > 0 ? (
        <ul className="v3-auto-problems" role="status" aria-live="polite" aria-label="Problemas">
          {problems.map((problem, index) => (
            <li key={`${problem.field}:${index}`} className="v3-msg v3-msg--err">
              <button type="button" className="v3-auto-linkbtn" onClick={() => focusById(fieldIdFor(problem.field))}>
                {fieldLabelFor(problem.field)}
              </button>
              : {problem.message}
            </li>
          ))}
        </ul>
      ) : <div role="status" aria-live="polite" className="v3-auto-sr-only" />}
      {registry.status === 'failed' ? (
        <Panel notice="fin" role="alert">
          Não consegui carregar o cadastro de pastas.{' '}
          <Button variant="secondary" size="sm" onClick={() => registry.refetch().catch(() => {})}>Tentar de novo</Button>
        </Panel>
      ) : null}

      <TimezoneBanner scheduleInfo={scheduleInfo} toast={toast} relevant={timed && kindNeedsZone(form.triggerEvent)} />

      <div className="v3-auto-grid">
        <CommandField
          ref={commandRef}
          value={form.command}
          onChange={(command) => setForm({ command })}
          kind={kind}
          variables={caps.variables}
          params={form.params}
          preview={previewable ? preview : { status: 'idle', preview: null }}
          error={problemOf('command')}
          slash={slash}
          hasDescription={usesDescription}
          triggerVariables={meta?.variables ?? null}
        />
        <VariablePalette
          variables={caps.variables}
          kind={kind}
          params={form.params}
          command={form.command}
          showCommands={slashEnabled}
          onInsert={insertAtCursor}
          onAddParam={(param) => setForm({ params: [...form.params, { ...param, value: '' }] })}
          onRemoveParam={(name) => setForm({ params: form.params.filter((param) => param.name !== name) })}
          triggerVariables={meta?.variables ?? null}
          eventTrigger={firesByItself(form.triggerEvent)}
          hasCard={hasCard}
          columns={columns}
          projects={projects}
          usedParams={usedParams}
          problemOf={problemOf}
          onParamValue={(name, value) => setForm({ params: form.params.map((param) => (param.name === name ? { ...param, value } : param)) })}
        />
      </div>

      <div className="v3-auto-cards">
        {eventTrigger ? (
          <TriggerCard capabilities={caps} enabled={form.enabled} onEnabledChange={(enabled) => setForm({ enabled })} projectName={projectName} scope={scope} />
        ) : null}
        {timed ? (
          <ScheduleCard
            form={form}
            capabilities={caps}
            agentKind={kind}
            saved={saved}
            dirty={dirty}
            projectName={projectName}
            scope={scope}
            scheduleInfo={scheduleInfo}
            columns={columns}
            toast={toast}
            problemOf={problemOf}
            onEnabledChange={(enabled) => setForm({ enabled })}
            onSchedule={setSchedule}
          />
        ) : null}
        <section className="v3-auto-card" aria-label="Agente executor">
          <h2 className="v3-type-label">Agente executor</h2>
          <p className="v3-type-body-sm">
            {agent ? `${AGENT_KIND_LABELS[kind] ?? agent.name}${kind === 'claude' ? ' · via chat do TaskNexus' : ' · via terminal'}` : 'Nenhum agente escolhido'}
          </p>
          <p className="v3-type-caption v3-auto-muted">Para trocar, use a lacuna do agente na frase.</p>
          {kind === 'claude' ? (
            models ? (
              <div className="v3-field">
                <label className="v3-field__label" htmlFor="v3-auto-f-model">Modelo</label>
                <select
                  id="v3-auto-f-model"
                  className="v3-input"
                  value={form.model ?? ''}
                  aria-invalid={modelError ? 'true' : undefined}
                  aria-describedby="v3-auto-model-help"
                  onChange={(event) => setForm({ model: event.target.value || null })}
                >
                  <option value="">Padrão do agente</option>
                  {modelGone ? <option value={form.model}>{form.model} (indisponível)</option> : null}
                  {models.map((item) => <option key={item.value} value={item.value}>{item.display_name || item.value}</option>)}
                </select>
                <span id="v3-auto-model-help" className={modelError ? 'v3-msg v3-msg--err' : 'v3-field__help'}>
                  {modelError ?? 'Vale para o trabalho principal e para o ao finalizar.'}
                </span>
              </div>
            ) : (
              <div className="v3-field">
                <p className="v3-type-body-sm">Modelo: {form.model ? modelLabel(caps, form.model) : 'Padrão do agente'}</p>
                <span className="v3-field__help">Não consegui carregar a lista de modelos. O valor salvo foi mantido.</span>
              </div>
            )
          ) : null}
          <CapabilityNotice kind={kind} agent={agent} />
          {pendingAgent ? (
            <div className="v3-callout v3-callout--warn" role="alert">
              <div>
                <p>
                  Trocar para {AGENT_KIND_LABELS[kindOfAgent(caps, pendingAgent.agentId)] ?? 'o novo agente'} remove: {pendingAgent.lost.join(', ')}.
                </p>
                <div className="v3-auto-inline-actions">
                  <Button variant="secondary" size="sm" onClick={confirmAgent}>Trocar mesmo assim</Button>
                  <Button variant="secondary" size="sm" onClick={() => setPendingAgent(null)}>Manter {AGENT_KIND_LABELS[kind] ?? 'o atual'}</Button>
                </div>
              </div>
            </div>
          ) : null}
        </section>

        {agentCaps?.tool_allowlist ? (
          <ToolPermissionList
            tools={caps.tools}
            form={form}
            onChange={setForm}
            problem={problemOf('allowed_tools', 'approve_all_confirmed', 'permission_mode')}
          />
        ) : agentCaps?.approve_all_required ? (
          <FullPermissionCard
            agentName={AGENT_KIND_LABELS[kind] ?? agent?.name ?? 'agente'}
            confirmed={form.permissionMode === 'approve_all' && form.approveAllConfirmed}
            problem={problemOf('approve_all_confirmed', 'permission_mode', 'allowed_tools')}
            onConfirm={() => setForm({ permissionMode: 'approve_all', approveAllConfirmed: true, allowedTools: [] })}
          />
        ) : (
          <section className="v3-auto-card" id="v3-auto-f-permissions" tabIndex={-1} aria-label="Permissões do agente">
            <h2 className="v3-type-label">Permissões do agente</h2>
            <p className="v3-type-body-sm">
              {kind === 'terminal'
                ? 'Sem restrições. O comando roda cru.'
                : 'Área restrita fixa. O codex escreve só na pasta da execução e não pede aprovação. Você não escolhe ferramentas.'}
            </p>
          </section>
        )}

        <section className="v3-auto-card" aria-label="Tempo máximo">
          <h2 className="v3-type-label">Tempo máximo</h2>
          <div className="v3-field">
            <label className="v3-field__label" htmlFor="v3-auto-f-time">Tempo máximo (minutos)</label>
            <input
              id="v3-auto-f-time"
              className="v3-input"
              inputMode="numeric"
              value={form.maxMinutes}
              placeholder={limits && !agentCaps?.max_duration_required ? String(secondsToMinutes(limits.default)) : undefined}
              aria-invalid={problemOf('max_duration_seconds') ? 'true' : undefined}
              aria-describedby="v3-auto-time-help"
              onChange={(event) => setForm({ maxMinutes: event.target.value.trim() })}
            />
            <span id="v3-auto-time-help" className={problemOf('max_duration_seconds') ? 'v3-msg v3-msg--err' : 'v3-field__help'}>
              {problemOf('max_duration_seconds')
                ?? (limits ? `De ${secondsToMinutes(limits.min)} a ${secondsToMinutes(limits.max)} min${agentCaps.max_duration_required ? '. Obrigatório para este agente.' : '. Se ficar vazio, vale o padrão.'}` : '')}
            </span>
          </div>
          {agentCaps?.idle_end ? (
            <div className="v3-field">
              <label className="v3-field__label" htmlFor="v3-auto-f-idle">Fica parado sem avisar (segundos)</label>
              <input
                id="v3-auto-f-idle"
                className="v3-input"
                inputMode="numeric"
                value={form.idleSeconds}
                aria-invalid={problemOf('idle_end_seconds') ? 'true' : undefined}
                onChange={(event) => setForm({ idleSeconds: event.target.value.trim() })}
              />
              <span className={problemOf('idle_end_seconds') ? 'v3-msg v3-msg--err' : 'v3-field__help'}>
                {problemOf('idle_end_seconds') ?? (idleLimits ? `De ${idleLimits.min} a ${idleLimits.max} s. O codex é encerrado se ficar parado esse tempo.` : '')}
              </span>
            </div>
          ) : null}
        </section>

        <RetryField
          value={form.retryMax}
          kind={kind}
          hasCard={hasCard}
          capabilities={caps}
          error={problemOf('retry_max')}
          onChange={(retryMax) => setForm({ retryMax })}
        />

        <OnFinishCard
          form={form}
          capabilities={caps}
          kind={kind}
          hasCard={hasCard}
          agentCaps={agentCaps}
          columns={columns}
          problem={problemOf}
          onChange={setForm}
          slash={slash}
        />

      </div>

      {leaving ? (
        <Dialog
          open
          size="narrow"
          title={saving ? 'Sair enquanto salva?' : 'Sair sem salvar?'}
          titleId={LEAVE_TITLE_ID}
          onClose={() => setLeaving(null)}
          footer={(
            <>
              <span className="v3-dialog__footer-spacer" />
              <Button data-autofocus variant="secondary" onClick={() => setLeaving(null)}>Continuar editando</Button>
              <Button variant="secondary" onClick={leaveKeepingDraft}>{saving ? 'Sair e guardar o que digitei depois' : 'Sair e guardar rascunho'}</Button>
              <Button variant="primary" className="v3-auto-danger" onClick={leaveDiscarding}>{saving ? 'Sair sem o que digitei depois' : 'Descartar'}</Button>
            </>
          )}
        >
          {/* A save in flight is never aborted: what was sent is saved, and the choice only covers what was typed after. */}
          <p className="v3-type-body-sm">
            {saving
              ? 'O que você já enviou está sendo salvo e vai ficar salvo. A escolha vale só para o que você digitou depois de clicar em Salvar: guardar como rascunho neste aparelho ou deixar de lado. Se o salvamento falhar, você recebe um aviso.'
              : isNew
                ? 'Esta automação ainda não foi criada. Se guardar o rascunho, ele volta quando você abrir Nova automação.'
                : 'O que você mudou nesta automação ainda não foi salvo. A automação salva continua como está; se guardar o rascunho, ele volta quando você reabrir.'}
          </p>
        </Dialog>
      ) : null}
    </div>
  )
}

// The editor of a new automation or of one that exists. It waits for the two reads it stands on (the capabilities
// and, for an existing one, the list); the body then owns the form.
export default function AutomationEditor({ automationId }) {
  const { capabilities, automations, go } = useAutomationsData()
  const existing = automationId != null ? automations.automations.find((item) => item.id === automationId) ?? null : null
  const back = <Button variant="secondary" size="sm" onClick={() => go('/automations')}>Voltar para as automações</Button>

  if (capabilities.status === 'failed') {
    return (
      <Blocked title="Automação" action={<Button variant="secondary" size="sm" onClick={capabilities.refetch}>Tentar de novo</Button>}>
        <b>Não consegui carregar o que cada agente pode fazer.</b> Nada foi alterado.
      </Blocked>
    )
  }
  if (capabilities.status !== 'ready' || (automationId != null && automations.status === 'loading')) return <Skeleton />
  if (automationId != null && automations.status === 'failed') {
    return (
      <Blocked title="Automação" action={<Button variant="secondary" size="sm" onClick={automations.refetch}>Tentar de novo</Button>}>
        <b>Não consegui carregar a automação.</b> Nada foi alterado.
      </Blocked>
    )
  }
  if (automationId != null && !existing) {
    return <Blocked title="Automação" action={back}><b>Esta automação não existe mais.</b></Blocked>
  }
  return <EditorBody existing={existing} capabilities={capabilities} />
}
