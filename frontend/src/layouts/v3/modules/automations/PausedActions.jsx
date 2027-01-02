import { useState } from 'react'
import Button from '../../components/Button/Button.jsx'
import './Automations.css'

const NOT_PAUSED = 'Esta execução já não está esperando respostas.'
const REFUSALS = { questions_pending: 'Ainda há pergunta sem resposta no card.', run_not_paused: NOT_PAUSED }

// The actions of a run paused on the questions of its card, shared by the row of the runs, the panels and the card:
// "Continuar agora" only when no question is left, and "Cancelar" where the place has no button of its own for it.
//   pending: questions without an answer (undefined while unknown); actions: { continueRun(id), cancel?(id) }
//   notify(text, kind)
export default function PausedActions({ run, pending, actions, notify, showCancel = false }) {
  const [busy, setBusy] = useState(null)
  const canContinue = pending === 0 && Boolean(actions?.continueRun)
  const canCancel = showCancel && Boolean(actions?.cancel)
  if (run.status !== 'waiting_answers' || (!canContinue && !canCancel)) return null

  const subject = `${run.automation_name ?? 'a automação'}${run.card_id != null ? ` para o card #${run.card_id}` : ''}`

  const perform = async (name, verb, call, doneText) => {
    setBusy(name)
    try {
      await call()
      notify(doneText, 'info')
    } catch (error) {
      const known = REFUSALS[error?.code] ?? (error?.status === 409 ? NOT_PAUSED : null)
      notify(known ?? `Não consegui ${verb}. Tente de novo.`, known ? 'info' : 'error')
    } finally {
      setBusy(null)
    }
  }

  return (
    <div className="v3-auto-run__actions" role="group" aria-label="Ações da pausa">
      {canContinue ? (
        <Button
          variant="secondary"
          size="sm"
          className="v3-auto-touch"
          aria-label={`Continuar agora a execução de ${subject}`}
          aria-busy={busy === 'continue' || undefined}
          disabled={busy !== null}
          onClick={() => perform('continue', 'continuar', () => actions.continueRun(run.id), 'Entrou na fila. Continua assim que houver vaga.')}
        >
          {busy === 'continue' ? 'Continuando…' : 'Continuar agora'}
        </Button>
      ) : null}
      {canCancel ? (
        <Button
          variant="secondary"
          size="sm"
          className="v3-auto-touch"
          aria-label={`Cancelar a execução pausada de ${subject}`}
          aria-busy={busy === 'cancel' || undefined}
          disabled={busy !== null}
          onClick={() => perform('cancel', 'cancelar', () => actions.cancel(run.id), 'Execução cancelada.')}
        >
          {busy === 'cancel' ? 'Cancelando…' : 'Cancelar'}
        </Button>
      ) : null}
    </div>
  )
}
