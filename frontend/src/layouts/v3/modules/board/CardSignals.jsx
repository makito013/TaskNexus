import Chip from '../../components/Chip/Chip.jsx'
import RunStateChip from '../automations/RunStateChip.jsx'
import { hasPendingAttention, isActive, viewOf } from '../automations/runStates.js'

const RUN_TEXTS = {
  queued: 'Na fila',
  running: 'Rodando',
  waiting_retry: 'Em espera',
  waiting_answers: 'Esperando respostas',
  succeeded: 'Run concluída',
  succeeded_with_warnings: 'Run concluída com avisos',
  failed: 'Run falhou',
  interrupted: 'Run interrompida',
  cancelled: 'Run cancelada',
}
// Only these two can hide what needs a look behind a calm label, so only they take a suffix.
const SUFFIXED_STATUSES = ['succeeded', 'cancelled']

export function runText(run) {
  const text = RUN_TEXTS[run.status] ?? 'Estado desconhecido'
  if (!SUFFIXED_STATUSES.includes(run.status)) return text
  if (run.triage === 'error') return `${text} · marcada como erro`
  return hasPendingAttention(run) ? `${text} · pede atenção` : text
}

// An active run always stands out; an ended one only while something is left to do and the card is not delivered.
export function isLoudRun(run, cardStatus, doneSlug) {
  return isActive(run) || (viewOf(run) !== 'done' && cardStatus !== doneSlug)
}

export function questionsText(count) {
  return count === 1 ? '1 pergunta sem resposta' : `${count} perguntas sem resposta`
}

// The first line of a card face: unanswered questions, then the card's own run. Hidden from screen readers, which get
// the same words in the summary of the card.
export default function CardSignals({ pending, run, cardStatus, doneSlug }) {
  if (pending === 0 && !run) return null
  return (
    <div className="v3-board-card__signals" aria-hidden="true">
      {pending > 0 && (
        <Chip tone="state" accent="fin" className="v3-board-card__questions">
          <span className="v3-board-card__questions-mark" aria-hidden="true">?</span>
          {questionsText(pending)}
        </Chip>
      )}
      {run && (
        <span className={`v3-board-card__run${isLoudRun(run, cardStatus, doneSlug) ? '' : ' v3-board-card__run--quiet'}`}>
          <RunStateChip status={run.status} text={runText(run)} />
        </span>
      )}
    </div>
  )
}
