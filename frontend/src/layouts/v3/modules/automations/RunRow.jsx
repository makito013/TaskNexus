import { useEffect, useRef, useState } from 'react'
import Button from '../../components/Button/Button.jsx'
import Chip from '../../components/Chip/Chip.jsx'
import Dialog, { DialogIcon } from '../../components/Dialog/Dialog.jsx'
import { chatPath } from '../../sessions/ProjectsSessionsProvider.jsx'
import { useAutomationsData } from './AutomationsContext.jsx'
import RunStateChip from './RunStateChip.jsx'
import { agentLabel, cardLabel, formatAgo, formatDuration } from './automationModel.js'
import { denialsOf, reasonFor } from './runReasons.js'
import { canCancel } from './runStates.js'

const REASON_ACTIONS = { view_run: 'Ver a execução', edit_automation: 'Editar a automação', codex_setup: 'Configurar o codex' }

function CancelDialog({ run, busy, onClose, onConfirm }) {
  return (
    <Dialog
      open
      size="narrow"
      title="Cancelar esta execução?"
      titleId={`v3-auto-cancel-${run.id}`}
      onClose={onClose}
      footer={(
        <>
          <span className="v3-dialog__footer-spacer" />
          <Button data-autofocus variant="secondary" onClick={onClose} disabled={busy}>Voltar</Button>
          <Button variant="primary" className="v3-auto-danger" onClick={onConfirm} disabled={busy}>{busy ? 'Cancelando…' : 'Cancelar execução'}</Button>
        </>
      )}
    >
      <p className="v3-type-body-sm">O agente para agora. O que ele já alterou não é desfeito.</p>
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

// One run of the list. The detail is a disclosure; a run that ended "com avisos" opens by itself (never hidden), and
// so does the one a link marked (`marked`).
export default function RunRow({ run, marked = false }) {
  const { automations, runs, go, openRunNow, toast } = useAutomationsData()
  const automation = automations.automations.find((item) => item.id === run.automation_id) ?? null
  const attempt = run.attempts?.at(-1) ?? null
  const warned = run.status === 'succeeded_with_warnings'
  const [open, setOpen] = useState(warned || marked)
  const [confirming, setConfirming] = useState(false)
  const [cancelling, setCancelling] = useState(false)
  const rowRef = useRef(null)

  useEffect(() => {
    if (marked) {
      setOpen(true)
      rowRef.current?.scrollIntoView?.({ block: 'center' })
    }
  }, [marked])
  useEffect(() => {
    if (warned) setOpen(true)
  }, [warned])

  const reason = reasonFor(run, { attempt, automation })
  const duration = run.started_at && run.ended_at ? formatDuration(run.ended_at - run.started_at) : null
  const started = run.started_at ?? run.queued_at
  const chatKey = attempt?.chat_session_key ?? null
  const canRerun = Boolean(automation) && run.card_id != null && ['failed', 'cancelled', 'interrupted'].includes(run.status)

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
    else if (action === 'edit_automation' && automation) go(`/automations/${automation.id}`)
    else if (action === 'open_chat' && chatKey) go(chatPath(chatKey))
  }
  const reasonAction = reason?.action && REASON_ACTIONS[reason.action] && (reason.action !== 'edit_automation' || automation) ? reason.action : null

  return (
    <li ref={rowRef} className={`v3-auto-run${marked ? ' v3-auto-run--marked' : ''}`} data-run-id={run.id} aria-current={marked ? 'true' : undefined}>
      <div className="v3-auto-run__head">
        <RunStateChip status={run.status} />
        <span className="v3-auto-run__name v3-type-body-sm">{run.automation_name}</span>
        {run.card ? <Chip tone="id" title={cardLabel(run)}>{cardLabel(run)}</Chip> : null}
        <Chip tone="neutral">{agentLabel(run.agent_kind)}</Chip>
        {run.permission_mode === 'approve_all' ? (
          <Chip tone="neutral" className="v3-auto-chip--warn"><DialogIcon name="alert" size={12} />Aprovar tudo</Chip>
        ) : null}
        {/* Reserved for the chain of phase 2 ("Cadeia 1/3"): empty, so the layout does not move when it arrives. */}
        <span className="v3-auto-run__chain" aria-hidden="true" />
      </div>

      <p className="v3-type-caption v3-auto-muted">
        {run.trigger_source === 'manual' ? 'Rodar agora' : 'Automático'}
        {started ? ` · ${run.started_at ? 'início' : 'na fila'} ${formatAgo(started)}` : ''}
        {duration ? ` · ${duration}` : ''}
      </p>

      {reason ? (
        <p className="v3-auto-run__reason v3-type-body-sm">
          {reason.text}
          {reason.hint ? <span className="v3-type-caption v3-auto-muted"> {reason.hint}</span> : null}
          {reasonAction ? (
            <>
              {' '}
              <Button variant="text" size="sm" onClick={() => act(reasonAction)}>{REASON_ACTIONS[reasonAction]}</Button>
            </>
          ) : null}
        </p>
      ) : null}

      <div className="v3-auto-run__actions">
        {canCancel(run) ? <Button variant="secondary" size="sm" className="v3-auto-touch" onClick={askCancel} disabled={cancelling}>Cancelar</Button> : null}
        <Button variant="secondary" size="sm" className="v3-auto-touch" onClick={() => go(`/automations/activity?run=${encodeURIComponent(run.id)}`)}>Abrir no monitor</Button>
        {chatKey ? <Button variant="secondary" size="sm" className="v3-auto-touch" onClick={() => go(chatPath(chatKey))}>Abrir chat</Button> : null}
        {canRerun ? <Button variant="secondary" size="sm" className="v3-auto-touch" onClick={() => openRunNow(automation, { cardId: run.card_id, card: run.card })}>Rodar de novo</Button> : null}
        <Button
          variant="text"
          size="sm"
          className="v3-auto-touch"
          aria-expanded={open}
          aria-controls={`v3-auto-run-detail-${run.id}`}
          onClick={() => setOpen((value) => !value)}
        >
          {open ? 'Ocultar detalhes' : 'Detalhes'}
        </Button>
      </div>

      {open ? (
        <div id={`v3-auto-run-detail-${run.id}`} className="v3-auto-run__detail">
          {warned ? <Denials run={run} automation={automation} go={go} /> : null}
          <dl className="v3-auto-run__facts v3-type-caption">
            <dt>Id</dt><dd className="v3-type-mono-sm">{run.id}</dd>
            {run.project_ref ? <><dt>Projeto</dt><dd>{run.project_ref}</dd></> : null}
            <dt>Tentativas</dt><dd>{run.attempt_count}</dd>
          </dl>
        </div>
      ) : null}

      {confirming ? <CancelDialog run={run} busy={cancelling} onClose={() => setConfirming(false)} onConfirm={doCancel} /> : null}
    </li>
  )
}
