import { useCallback, useEffect, useId, useRef, useState } from 'react'
import { formatDateTime } from '../../../../utils/cardMeta.js'
import Button from '../../components/Button/Button.jsx'
import RunStateChip from '../automations/RunStateChip.jsx'
import { reasonText, rowWarningText, triesUsed } from '../automations/runReasons.js'
import { stateOf } from '../automations/runStates.js'

const TRIGGERS = { manual: 'Rodar agora', card_event: 'Evento do card', schedule: 'Horário' }
const FINAL_STEP = {
  done: 'feito',
  failed: 'falhou',
  skipped: 'não rodou',
  running: 'rodando',
  interrupted: 'interrompido pelo reinício do servidor',
}

// What the run left besides its state: the main work when the final step changed the outcome, and the final step.
function outcomeText(run) {
  const parts = []
  if (run.main_outcome && run.main_outcome !== run.status) parts.push(`Trabalho principal: ${stateOf(run.main_outcome).label.toLowerCase()}`)
  if (run.on_finish_state) parts.push(`Ao finalizar: ${FINAL_STEP[run.on_finish_state] ?? run.on_finish_state}`)
  return parts.join(' · ')
}

function warningsText(codes) {
  const texts = [...new Set((codes ?? []).map((code) => rowWarningText(code).short))]
  return texts.length ? `Avisos: ${texts.join(', ')}` : ''
}

// A skipped run is no error, and a grouped one stands for every time it was skipped.
function reasonLine(run) {
  const reason = reasonText(run.failure_kind, { attemptCount: run.attempt_count })
  return `${run.status === 'skipped' ? 'Motivo' : 'Erro'}: ${reason}`
}

function RunItem({ run }) {
  const when = formatDateTime(run.started_at ?? run.queued_at)
  const outcome = outcomeText(run)
  const warnings = warningsText(run.warnings)
  return (
    <li className="v3-card-run">
      <div className="v3-card-run__head">
        <RunStateChip status={run.status} />
        <span className="v3-card-run__name v3-type-body-sm">{run.automation_name}</span>
      </div>
      <p className="v3-card-run__meta v3-type-caption">
        <span className="v3-type-mono-sm">{when}</span> · {TRIGGERS[run.trigger_source] ?? run.trigger_source}
        {triesUsed(run) > 1 ? ` · ${triesUsed(run)} tentativas` : ''}
        {run.status === 'skipped' && run.repeat_count > 0 ? ` · ${run.repeat_count + 1} vezes` : ''}
      </p>
      {run.failure_kind ? <p className="v3-card-run__reason v3-type-body-sm">{reasonLine(run)}</p> : null}
      {warnings ? <p className="v3-card-run__reason v3-type-body-sm">{warnings}</p> : null}
      {outcome ? <p className="v3-card-run__meta v3-type-caption">{outcome}</p> : null}
    </li>
  )
}

// The "Runs" section of a card (card 415): what the automations did on it, newest first. Read only, and with no way
// to reopen a run's chat: the chats of the automations are erased after 30 days, the history stays.
//   onLoad() => Promise<{ runs, total }>
export default function CardRuns({ onLoad }) {
  const headingId = useId()
  const [state, setState] = useState({ kind: 'loading' })
  const onLoadRef = useRef(onLoad)
  onLoadRef.current = onLoad
  const alive = useRef(true)

  const load = useCallback(async () => {
    setState({ kind: 'loading' })
    try {
      const answer = await onLoadRef.current()
      if (alive.current) setState({ kind: 'ready', runs: answer?.runs ?? [], total: answer?.total ?? 0 })
    } catch {
      if (alive.current) setState({ kind: 'error' })
    }
  }, [])

  useEffect(() => {
    alive.current = true
    load()
    return () => { alive.current = false }
  }, [load])

  let body
  if (state.kind === 'loading') {
    body = <p role="status" className="v3-card-runs__note v3-type-body-sm">Carregando as execuções…</p>
  } else if (state.kind === 'error') {
    body = (
      <div className="v3-card-question__foot">
        <p className="v3-msg v3-msg--err" role="alert">Não consegui carregar as execuções.</p>
        <Button variant="secondary" onClick={load}>Tentar de novo</Button>
      </div>
    )
  } else if (state.runs.length === 0) {
    body = <p className="v3-card-runs__note v3-type-body-sm">Nenhuma automação rodou neste card.</p>
  } else {
    body = (
      <>
        <ul className="v3-card-runs__list">
          {state.runs.map((run) => <RunItem key={run.id} run={run} />)}
        </ul>
        {state.total > state.runs.length ? (
          <p className="v3-card-runs__note v3-type-caption">Mostrando as {state.runs.length} mais recentes de {state.total}.</p>
        ) : null}
      </>
    )
  }

  return (
    <section role="region" aria-labelledby={headingId} className="v3-card-runs">
      <h3 id={headingId} className="v3-card-section__title v3-type-label">Runs</h3>
      {body}
    </section>
  )
}
