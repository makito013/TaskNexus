import { useEffect, useRef, useState } from 'react'
import Button from '../../components/Button/Button.jsx'
import Chip from '../../components/Chip/Chip.jsx'
import Dialog, { DialogIcon } from '../../components/Dialog/Dialog.jsx'
import { dashboardRunPath } from '../../modules.js'
import { chatPath } from '../../sessions/ProjectsSessionsProvider.jsx'
import { useAutomationsData } from './AutomationsContext.jsx'
import PausedRun from './PausedRun.jsx'
import RunStateChip from './RunStateChip.jsx'
import WaitingActions from './WaitingActions.jsx'
import { agentLabel, cardLabel, describeTrigger, formatAgo, formatDuration, formatIn } from './automationModel.js'
import { finalStepRunning, onFinishRows } from './onFinishModel.js'
import {
  CHAT_WAIT_TEXT, LIMIT_WAIT_TEXT, RESUMES_NEXT_TEXT, continuesAt, dayAndHour, denialsOf, formatClock, lastCountedAttempt,
  lastFailureNote, limitWaitNote, reasonFor, triesUsed, waitKind, warningLines,
} from './runReasons.js'
import { scheduleOriginText } from './scheduleModel.js'
import { canCancel, hasPendingAttention, naturalViewOf, viewLabel } from './runStates.js'
import { failureEndOf } from './runsSeen.js'
import { formatServerWhen } from './serverClock.js'
import { useNow } from './useNow.js'

const REASON_ACTIONS = {
  view_run: 'Ver a execução', view_parent: 'Ver a execução', view_waiting: 'Ver execuções em espera',
  edit_automation: 'Editar a automação', codex_setup: 'Configurar o codex',
}
const CHAIN_MAX_FALLBACK = 3
const RELATIVE_WAIT_MAX_SECONDS = 24 * 3600

// What a run in `waiting_retry` says: a busy conversation and the usage limit have no try counter and no last failure.
function WaitingLines({ run, automation, now, projectName }) {
  const kind = waitKind(run)
  if (kind === 'chat') return <p className="v3-type-body-sm">{CHAT_WAIT_TEXT}</p>
  if (kind === 'limit') {
    const when = continuesAt(run)
    const soon = when && run.next_attempt_at - now < RELATIVE_WAIT_MAX_SECONDS
    return (
      <>
        <p className="v3-type-body-sm">{`${LIMIT_WAIT_TEXT}${when ? ` ${when}` : ''}${soon ? ` · ${formatIn(run.next_attempt_at, now)}` : ''}`}</p>
        <p className="v3-type-caption v3-auto-muted">{limitWaitNote(run)}</p>
      </>
    )
  }
  const clock = formatClock(run.next_attempt_at)
  const failure = lastFailureNote(run, automation, { projectName })
  return (
    <>
      <p className="v3-type-body-sm">
        {`Tentativa ${(triesUsed(run) ?? 0) + 1} de ${(run.retry_max ?? 0) + 1}`}
        {clock ? ` às ${clock} · ${formatIn(run.next_attempt_at, now)}` : ''}
      </p>
      {failure ? <p className="v3-type-caption v3-auto-muted">{failure}</p> : null}
    </>
  )
}

function CancelDialog({ run, busy, finalStep, onClose, onConfirm }) {
  return (
    <Dialog
      open
      size="narrow"
      title={finalStep ? 'Cancelar o ao finalizar?' : 'Cancelar esta execução?'}
      titleId={`v3-auto-cancel-${run.id}`}
      onClose={onClose}
      footer={(
        <>
          <span className="v3-dialog__footer-spacer" />
          <Button data-autofocus variant="secondary" onClick={onClose} disabled={busy}>Voltar</Button>
          <Button variant="primary" className="v3-auto-danger" onClick={onConfirm} disabled={busy}>
            {busy ? 'Cancelando…' : (finalStep ? 'Cancelar o passo' : 'Cancelar execução')}
          </Button>
        </>
      )}
    >
      <p className="v3-type-body-sm">
        {finalStep
          ? 'O trabalho principal já terminou e fica como concluído. Só o passo final para.'
          : 'O agente para agora. O que ele já alterou não é desfeito.'}
      </p>
    </Dialog>
  )
}

function Denials({ run, automation, go }) {
  const denials = denialsOf(run)
  return (
    <div className="v3-auto-run__denials">
      <p className="v3-type-body-sm">
        <b>{denials.length === 1 ? '1 ação foi negada.' : `${denials.length} ações foram negadas.`}</b> A execução terminou mesmo assim.
      </p>
      <ul aria-label="O que foi negado">
        {denials.map((denial) => (
          <li key={`${denial.tool}:${denial.target}`}>
            <span className="v3-type-mono-sm">{denial.tool}</span>
            {denial.target ? <span className="v3-type-mono-sm v3-auto-muted"> {denial.target}</span> : null}
            <span className="v3-type-caption v3-auto-muted"> · {denial.reason}</span>
          </li>
        ))}
      </ul>
      {automation ? (
        <Button variant="text" size="sm" onClick={() => go(`/automations/${automation.id}`)}>Editar a lista de ferramentas</Button>
      ) : null}
    </div>
  )
}

// How many occurrences a grouped row stands for (the first one + `repeat_count`): a skip repeated within the hour, or a
// scheduled run refused because its model left the catalog (contract C25), which repeats until the automation is saved.
function repeatText(run) {
  if (!(run.repeat_count > 0)) return ''
  const times = run.repeat_count + 1
  if (run.status === 'skipped') return ` · ${times} vezes na última hora`
  if (run.status === 'failed' && run.failure_kind === 'model_not_allowed') return ` · bloqueada ${times} vezes`
  return ''
}

const TRIAGE_CHOICES = [
  { outcome: 'done', label: 'Marcar como concluída' },
  { outcome: 'error', label: 'Marcar como erro' },
]

// What the person decides about a run: the two choices in "Pedem atenção" (`asking`), or what was decided with the way
// back. `error`: the text of a choice that did not go through. (The list looks for the buttons by `data-triage`.)
function Triage({ run, asking, error, extraActions, onTriage, onUntriage }) {
  const back = `Voltar para ${viewLabel(naturalViewOf(run))}`
  return (
    <>
      <div className="v3-auto-triage" role="group" aria-label="Triagem desta execução">
        {asking ? TRIAGE_CHOICES.map(({ outcome, label }) => (
          <Button
            key={outcome}
            data-triage={outcome}
            variant="secondary"
            size="sm"
            className="v3-auto-touch"
            aria-label={`${label}: ${rowName(run)}`}
            onClick={() => onTriage(run, outcome)}
          >
            {label}
          </Button>
        )) : (
          <>
            <Chip tone="neutral">{run.triage === 'done' ? 'Marcada por você como concluída' : 'Marcada por você como erro'}</Chip>
            <Button data-triage="undo" variant="text" size="sm" className="v3-auto-touch" aria-label={`${back}: ${rowName(run)}`} onClick={() => onUntriage(run)}>{back}</Button>
          </>
        )}
        {extraActions}
      </div>
      {error ? <p className="v3-msg v3-msg--err" role="alert">{error}</p> : null}
    </>
  )
}

// "Revisar card, 14:32": how a control of a row says which run it acts on.
function rowName(run) {
  return [run.automation_name, formatClock(run.ended_at ?? run.started_at ?? run.queued_at)].filter(Boolean).join(', ')
}

// One run of the list. The detail is a disclosure; a run that ended "com avisos" opens by itself (never hidden), and
// so does the one a link marked (`marked`). A run that waits shows its next attempt and the three actions; a skipped one
// says why it was skipped and has no chat.
//   columnLabel(slug): the name of a Board column (the origin of an event says it by slug)
//   triageMode: 'attention' offers the two choices of the triage in place of "Marcar como vista"
//   autoAck: whether opening the detail, the chat or the Dashboard counts as seeing the notice
//   onTriage(run, outcome), onUntriage(run), triageError: see Triage; extraActions: more controls of that group
//   tabRuns: the runs of the list on screen
//   findRun(id): a run already loaded, or undefined (the parent of a chain); without it, only the newest runs are looked at
//   onChanged(): an action changed the run on the server (or found it changed), so the list is stale
export default function RunRow({
  run, marked = false, columnLabel = (slug) => slug, triageMode = null, autoAck = true, onTriage = null, onUntriage = null,
  triageError = null, extraActions = null, findRun = null, onChanged = null, tabRuns = [],
}) {
  const { automations, runs: allRuns, go, openRunNow, toast, capabilities, projectName } = useAutomationsData()
  const asking = triageMode === 'attention'
  const runs = withChangeNotice(allRuns, onChanged)
  const automation = automations.automations.find((item) => item.id === run.automation_id) ?? null
  const attempt = lastCountedAttempt(run)
  const warned = run.status === 'succeeded_with_warnings'
  const waiting = run.status === 'waiting_retry'
  const skipped = run.status === 'skipped'
  const [open, setOpen] = useState(warned || marked)
  const [confirming, setConfirming] = useState(false)
  const [cancelling, setCancelling] = useState(false)
  const rowRef = useRef(null)
  const ackedRef = useRef(false)
  const now = useNow(waiting)

  useEffect(() => {
    if (marked) {
      setOpen(true)
      rowRef.current?.scrollIntoView?.({ block: 'center' })
    }
  }, [marked])
  useEffect(() => {
    if (warned) setOpen(true)
  }, [warned])

  const agents = capabilities?.data?.agents ?? []
  const agentName = (id) => {
    const found = agents.find((item) => item.id === id)
    return found ? agentLabel(found.kind, found.name) : (id ?? 'agente')
  }
  const chainMax = capabilities?.data?.limits?.chain?.max_depth ?? CHAIN_MAX_FALLBACK
  const pending = hasPendingAttention(run)
  const lookUp = findRun ?? ((id) => runs.runs?.find((item) => item.id === id))
  const parent = run.parent_run_id ? lookUp(run.parent_run_id) ?? null : null

  const ack = () => runs.ack(run.id, failureEndOf(run)).catch(() => toast.push({ text: 'Não consegui marcar como vista.', kind: 'error' }))
  // Opening the detail (or the chat, or the Dashboard) from the row counts as seeing the notice.
  const seen = () => {
    if (autoAck && pending && !ackedRef.current) {
      ackedRef.current = true
      ack()
    }
  }
  useEffect(() => {
    if (!pending) ackedRef.current = false
  }, [pending])

  const warnings = warningLines(run, { agentName })
  const exhausted = warnings.some((line) => line.code === 'retries_exhausted')
  // The line of retries_exhausted already says the last failure: the reason of the run would repeat it.
  const reason = exhausted ? null : reasonFor(run, { attempt, automation, projectName })
  const duration = run.started_at && run.ended_at ? formatDuration(run.ended_at - run.started_at) : null
  const started = run.started_at ?? run.queued_at
  // A grouped failure (refused again and again) stands for many occurrences: its time is the last one, not the queue entry.
  const groupedFailure = run.status === 'failed' && repeatText(run) !== ''
  const chatKey = run.chat_session_key ?? null
  const canRerun = Boolean(automation) && run.card_id != null
    && (['failed', 'cancelled', 'interrupted'].includes(run.status) || (skipped && run.failure_kind !== 'card_gone'))
  const bySchedule = run.trigger_source === 'schedule'
  const origin = run.trigger_source === 'manual' ? 'Rodar agora'
    : bySchedule ? `Automático · ${scheduleOriginText(run.trigger_detail, run.trigger_config ?? null)}`
      : ['Automático', describeTrigger(run.trigger_detail, columnLabel)].filter(Boolean).join(' · ')
  const detailTime = bySchedule ? scheduleFacts(run) : []
  const finalRunning = finalStepRunning(run)
  const finishRows = onFinishRows(run, run.on_finish, columnLabel)
  const paused = run.status === 'waiting_answers'
  const otherPaused = paused && run.card_id != null
    // A pause has no deadline: the other one may be older than the newest page, and still in the list of the tab.
    ? [...new Map([...tabRuns, ...(allRuns.runs ?? [])].map((item) => [item.id, item])).values()]
      .filter((item) => item.id !== run.id && item.card_id === run.card_id && item.status === 'waiting_answers')
    : []
  const timeline = pauseTimeline(run)

  const doCancel = async () => {
    setCancelling(true)
    try {
      await runs.cancel(run.id)
      setConfirming(false)
    } catch (failure) {
      setConfirming(false)
      toast.push({
        text: failure?.code === 'run_already_finished' ? 'Esta execução já terminou.' : 'Não consegui cancelar a execução.',
        kind: failure?.code === 'run_already_finished' ? 'info' : 'error',
      })
      if (failure?.code === 'run_already_finished') runs.refetch()
    } finally {
      setCancelling(false)
    }
  }

  const askCancel = () => {
    if (run.status === 'running') setConfirming(true)
    else doCancel()
  }

  const act = (action) => {
    if (action === 'view_run') go(`/automations/runs?run=${encodeURIComponent(run.id)}`)
    else if (action === 'view_parent' && run.parent_run_id) go(`/automations/runs?run=${encodeURIComponent(run.parent_run_id)}`)
    else if (action === 'view_waiting') go(`/automations/runs?automation=${run.automation_id}&status=waiting_retry`)
    else if (action === 'edit_automation' && automation) go(`/automations/${automation.id}`)
    else if (action === 'open_chat' && chatKey) go(chatPath(chatKey))
  }
  const usable = (action) => action && REASON_ACTIONS[action] && (action !== 'edit_automation' || automation) && (action !== 'view_parent' || run.parent_run_id)
  const reasonAction = usable(reason?.action) ? reason.action : null

  return (
    <li ref={rowRef} className={`v3-auto-run${marked ? ' v3-auto-run--marked' : ''}`} data-run-id={run.id} aria-current={marked ? 'true' : undefined} {...(asking ? { tabIndex: -1, 'aria-label': rowName(run) } : {})}>
      <div className="v3-auto-run__head">
        <RunStateChip status={run.status} />
        <span className="v3-auto-run__name v3-type-body-sm">{run.automation_name}</span>
        {/* A long card title is cut with an ellipsis on a narrow screen; the whole label stays in title/aria-label. */}
        {run.card ? (
          <Chip tone="id" className="v3-auto-run__card" title={cardLabel(run)} aria-label={cardLabel(run)}>
            <span className="v3-auto-run__card-text">{cardLabel(run)}</span>
          </Chip>
        ) : null}
        <Chip tone="neutral">{agentLabel(run.agent_kind)}</Chip>
        {run.permission_mode === 'approve_all' ? (
          <Chip tone="neutral" className="v3-auto-chip--warn"><DialogIcon name="alert" size={12} />Aprovar tudo</Chip>
        ) : null}
        {pending ? <Chip tone="neutral" className="v3-auto-chip--warn"><DialogIcon name="alert" size={12} />Pede sua atenção</Chip> : null}
        {/* The slot of the chain: filled only when a run of an event has a parent. */}
        <span className="v3-auto-run__chain">
          {run.parent_run_id ? (
            <Chip tone="neutral" title={`Automação seguida da cadeia. A de número ${chainMax + 1} é pulada.`}>
              {`Cadeia ${(run.chain_depth ?? 0) + 1} de ${chainMax}`}
            </Chip>
          ) : null}
        </span>
      </div>

      <p className="v3-type-caption v3-auto-muted">
        {origin}
        {run.card_id != null && run.trigger_source !== 'manual' ? ` · card #${run.card_id}` : ''}
        {groupedFailure && typeof run.ended_at === 'number' ? ` · última ${formatAgo(run.ended_at)}` : null}
        {started && !skipped && !(groupedFailure && typeof run.ended_at === 'number') ? ` · ${run.started_at ? 'início' : 'na fila'} ${formatAgo(started)}` : ''}
        {duration ? ` · ${duration}` : ''}
        {repeatText(run)}
      </p>
      {run.parent_run_id ? (
        <p className="v3-type-caption v3-auto-muted">
          {parent ? `Disparada pela execução de ${parent.automation_name}` : 'Disparada por outra execução da cadeia'}
          {' '}
          <Button variant="text" size="sm" onClick={() => act('view_parent')}>Ver a execução</Button>
        </p>
      ) : null}

      {waiting ? (
        <div className="v3-auto-run__wait">
          <WaitingLines run={run} automation={automation} now={now} projectName={projectName} />
        </div>
      ) : null}

      {paused ? <PausedRun run={run} others={otherPaused} actions={runs} notify={(text, kind) => toast.push({ text, kind })} go={go} /> : null}
      {run.resumes_next && run.status === 'queued' ? <p className="v3-type-body-sm">{RESUMES_NEXT_TEXT}</p> : null}
      {run.resumed_at && run.status === 'running' ? <p className="v3-type-caption v3-auto-muted">{`Retomada em ${dayAndHour(run.resumed_at)}, com as respostas.`}</p> : null}

      {finalRunning ? (
        <p className="v3-type-body-sm">Trabalho principal: concluído. Ao finalizar: em andamento…</p>
      ) : null}

      {reason ? (
        <p className={`v3-auto-run__reason v3-type-body-sm${reason.tone === 'limit' ? ' v3-auto-run__limit' : ''}`}>
          {reason.tone === 'limit' ? <DialogIcon name="alert" size={14} /> : null}
          <span>
            {reason.text}
            {reason.hint ? <span className="v3-type-caption v3-auto-muted"> {reason.hint}</span> : null}
            {reasonAction ? (
              <>
                {' '}
                <Button variant="text" size="sm" onClick={() => act(reasonAction)}>{REASON_ACTIONS[reasonAction]}</Button>
              </>
            ) : null}
          </span>
        </p>
      ) : null}

      {warnings.length > 0 ? (
        <ul className="v3-auto-run__warnings" aria-label="Avisos">
          {warnings.map((line, index) => (
            <li key={`${line.code}:${index}`} className={`v3-type-body-sm${line.tone === 'limit' ? ' v3-auto-run__limit' : ''}`}>
              {line.tone === 'limit' ? <DialogIcon name="alert" size={14} /> : null}
              <span>
                {line.text}
                {line.hint ? <span className="v3-type-caption v3-auto-muted"> {line.hint}</span> : null}
                {line.action === 'edit_automation' && automation ? (
                  <>
                    {' '}
                    <Button variant="text" size="sm" onClick={() => act('edit_automation')}>Editar a automação</Button>
                  </>
                ) : null}
              </span>
            </li>
          ))}
        </ul>
      ) : null}

      <WaitingActions run={run} actions={runs} notify={(text, kind) => toast.push({ text, kind })} />

      <div className="v3-auto-run__actions">
        {canCancel(run) && !waiting ? <Button variant="secondary" size="sm" className="v3-auto-touch" onClick={askCancel} disabled={cancelling}>{finalRunning ? 'Cancelar o passo final' : 'Cancelar'}</Button> : null}
        {skipped ? null : (
          <Button variant="secondary" size="sm" className="v3-auto-touch" onClick={() => { seen(); go(dashboardRunPath(run.id)) }}>Ver no Dashboard</Button>
        )}
        {chatKey ? <Button variant="secondary" size="sm" className="v3-auto-touch" onClick={() => { seen(); go(chatPath(chatKey)) }}>Abrir chat</Button> : null}
        {canRerun ? <Button variant="secondary" size="sm" className="v3-auto-touch" onClick={() => openRunNow(automation, { cardId: run.card_id, card: run.card })}>Rodar de novo</Button> : null}
        {pending && !asking ? <Button variant="text" size="sm" className="v3-auto-touch" onClick={ack}>Marcar como vista</Button> : null}
        <Button
          variant="text"
          size="sm"
          className="v3-auto-touch"
          aria-expanded={open}
          aria-controls={`v3-auto-run-detail-${run.id}`}
          onClick={() => { if (!open) seen(); setOpen((value) => !value) }}
        >
          {open ? 'Ocultar detalhes' : 'Detalhes'}
        </Button>
      </div>

      {asking || (onUntriage && run.triage && run.triaged_at) ? (
        <Triage run={run} asking={asking} error={triageError} extraActions={extraActions} onTriage={onTriage} onUntriage={onUntriage} />
      ) : null}

      {open ? (
        <div id={`v3-auto-run-detail-${run.id}`} className="v3-auto-run__detail">
          {/* Lot 3.5 (Designer F2.3): the block depends on a denial, not on the state (a "/name" not found also warns). */}
          {warned && denialsOf(run).length > 0 ? <Denials run={run} automation={automation} go={go} /> : null}
          {waiting ? (
            <p className="v3-type-caption v3-auto-muted">
              {`Roda a versão da automação de ${dayAndHour(run.queued_at) ?? 'quando disparou'}. Editar a automação só vale para disparos novos.`}
            </p>
          ) : null}
          {finishRows.length > 0 ? (
            <dl className="v3-auto-run__facts v3-type-caption" aria-label="Ao finalizar">
              {finishRows.map((row) => <FactRow key={row.label} label={row.label} value={row.value} />)}
            </dl>
          ) : null}
          {detailTime.length > 0 ? (
            <dl className="v3-auto-run__facts v3-type-caption" aria-label="Do horário">
              {detailTime.map((row) => <FactRow key={row.label} label={row.label} value={row.value} />)}
            </dl>
          ) : null}
          {timeline.length > 0 ? (
            <dl className="v3-auto-run__facts v3-type-caption" aria-label="Linha do tempo">
              {timeline.map((row) => <FactRow key={row.label} label={row.label} value={row.value} />)}
            </dl>
          ) : null}
          <dl className="v3-auto-run__facts v3-type-caption">
            <dt>Id</dt><dd className="v3-type-mono-sm">{run.id}</dd>
            {run.project_ref ? <><dt>Pasta</dt><dd>{projectName?.(run.project_ref) || run.project_ref}</dd></> : null}
            <dt>Tentativas</dt><dd>{triesUsed(run)}</dd>
            {run.limit_waits > 0 ? <><dt>Esperas pelo limite</dt><dd>{run.limit_waits}</dd></> : null}
          </dl>
        </div>
      ) : null}

      {confirming ? <CancelDialog run={run} busy={cancelling} finalStep={finalRunning} onClose={() => setConfirming(false)} onConfirm={doCancel} /> : null}
    </li>
  )
}

// The actions of the runs, telling `onChanged` when one goes through or is refused because the run is in another state.
function withChangeNotice(runs, onChanged) {
  if (!onChanged) return runs
  const telling = (action) => (...args) => action(...args).then((answer) => {
    onChanged()
    return answer
  }, (error) => {
    if (error?.status === 409) onChanged()
    throw error
  })
  return { ...runs, cancel: telling(runs.cancel), retryNow: telling(runs.retryNow), continueRun: telling(runs.continueRun), switchAgent: telling(runs.switchAgent), ack: telling(runs.ack) }
}

// The instants of a run that paused, in order, from what the run already carries (card 465). Empty for the others.
function pauseTimeline(run) {
  const pausedAt = run.paused_at ?? run.pause?.paused_at
  if (!pausedAt && !run.resumed_at) return []
  const moments = [
    ['Na fila', run.queued_at],
    ['Início', run.started_at],
    ...(run.attempts ?? []).map((attempt, index) => [`Tentativa ${index + 1}`, attempt.started_at]),
    [run.status === 'waiting_answers' ? 'Pausada desde' : 'Pausada em', pausedAt],
    ['Retomada em', run.resumed_at],
    ['Fim', run.ended_at],
  ]
  return moments.filter(([, at]) => typeof at === 'number').sort((a, b) => a[1] - b[1])
    .map(([label, at]) => ({ label, value: dayAndHour(at) }))
}

const LATE_SHOWN_AFTER_SECONDS = 60

// The "Do horário" facts of a run a time rule fired, in the zone of the server: when it was due, how late it ran, how
// many occurrences it gathered and whether it waited for a place in the queue.
function scheduleFacts(run) {
  const detail = run.trigger_detail ?? {}
  const rows = []
  if (typeof detail.occurrence_at === 'number') rows.push({ label: 'Ocorrência', value: formatServerWhen(detail.occurrence_at) })
  if (typeof detail.late_seconds === 'number' && detail.late_seconds > LATE_SHOWN_AFTER_SECONDS && typeof run.started_at === 'number') {
    rows.push({ label: 'Atraso', value: `Rodou às ${formatClock(run.started_at)}, ${formatDuration(detail.late_seconds)} depois` })
  }
  if (detail.missed_count > 0) rows.push({ label: 'Perdidas', value: `Reuniu ${detail.missed_count} ${detail.missed_count === 1 ? 'ocorrência perdida' : 'ocorrências perdidas'} numa só execução` })
  if (detail.pending) rows.push({ label: 'Fila', value: 'Esperou vaga na fila' })
  return rows
}

function FactRow({ label, value }) {
  return (
    <>
      <dt>{label}</dt>
      <dd>{value}</dd>
    </>
  )
}
