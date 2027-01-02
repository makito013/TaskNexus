import Button from '../../components/Button/Button.jsx'
import { boardCardPath } from '../../modules.js'
import PausedActions from './PausedActions.jsx'
import { PAUSE_NOTE, dayAndHour, pauseHeadline } from './runReasons.js'
import { useHeldQuestions } from './useHeldQuestions.js'

// What the row of a paused run says (card 465): why it waits, since when, the questions that hold it, the other
// automations paused on the same card and the way to the card. "Cancelar" and "Abrir chat" are the row's own buttons.
//   others: the other paused runs of the same card
export default function PausedRun({ run, others, actions, notify, go }) {
  const held = useHeldQuestions(run.card_id, `${run.pause?.pending_count}:${run.resumes_next}`)
  const pending = held.open ? held.open.length : run.pause?.pending_count
  const since = dayAndHour(run.pause?.paused_at)

  return (
    <div className="v3-auto-run__wait">
      <p className="v3-type-body-sm">{pauseHeadline(pending, run.pause?.resume_at)}</p>
      {pending > 0 ? <p className="v3-type-caption v3-auto-muted">{PAUSE_NOTE}</p> : null}
      {since ? <p className="v3-type-caption v3-auto-muted">{`Pausada desde ${since}.`}</p> : null}
      {held.open?.length ? (
        <ul className="v3-type-body-sm" aria-label="Perguntas que seguram esta execução">
          {held.open.map((question) => <li key={question.id}>{question.question}</li>)}
        </ul>
      ) : null}
      {held.status === 'failed' ? <p className="v3-type-caption v3-auto-muted">Não consegui carregar as perguntas. Abra o card para vê-las.</p> : null}
      {others.map((other) => (
        <p key={other.id} className="v3-type-caption v3-auto-muted">
          {`A automação ${other.automation_name} também está pausada neste card.`}
          {' '}
          <Button variant="text" size="sm" onClick={() => go(`/automations/runs?run=${encodeURIComponent(other.id)}`)}>Ver a execução</Button>
        </p>
      ))}
      <PausedActions run={run} pending={pending} actions={actions} notify={notify} />
      {run.card_id != null ? (
        <div className="v3-auto-run__actions">
          <Button variant="secondary" size="sm" className="v3-auto-touch" onClick={() => go(boardCardPath(run.card_id))}>Abrir card</Button>
        </div>
      ) : null}
    </div>
  )
}
