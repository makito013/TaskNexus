import PausedActions from '../automations/PausedActions.jsx'
import WaitingActions from '../automations/WaitingActions.jsx'
import {
  ANSWER_IN_CARD_TEXT, CHAT_WAIT_TEXT, LIMIT_WAIT_TEXT, PAUSE_NOTE, RESUMES_NEXT_TEXT, continuesAt, formatClock,
  lastFailureNote, limitWaitNote, triesUsed, waitKind,
} from '../automations/runReasons.js'
import { questionsText } from '../board/CardSignals.jsx'
import { useProjectName } from './projectNameContext.js'

// The body of a panel whose run waits: no connection is open (the attempt is over), what it waits for (the next try, the
// usage limit, a busy conversation or the answers of its card) and the same actions as the row of the runs. The panel follows the next
// attempt by itself, in the same chat or in a new one.
//   row: the row of the activity; waiting: { actions, notify } or null (without it the block only informs)
export default function WaitingBlock({ row, waiting = null }) {
  const projectName = useProjectName()
  const { headline, detail, note } = waitingTexts(row, projectName)
  return (
    <div className="v3-mon-panel__block v3-mon-waiting">
      <svg viewBox="0 0 20 20" width="24" height="24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
        <circle cx="10" cy="10" r="6.5" />
        <path d="M10 6.5V10l2.5 1.5" />
      </svg>
      <p className="v3-type-body-sm">
        <b>{headline}</b>
        {detail}
      </p>
      {note ? <p className="v3-type-caption v3-mon-muted">{note}</p> : null}
      {waiting ? <WaitingActions run={row} actions={waiting.actions} notify={waiting.notify} /> : null}
      {waiting ? <PausedActions run={row} pending={row.pause?.pending_count} actions={waiting.actions} notify={waiting.notify} showCancel /> : null}
    </div>
  )
}

function waitingTexts(row, projectName) {
  const kind = waitKind(row)
  if (kind === 'answers') {
    const pending = row.pause?.pending_count
    if (pending === 0) return { headline: RESUMES_NEXT_TEXT, detail: '', note: null }
    return { headline: ANSWER_IN_CARD_TEXT, detail: pending > 0 ? ` ${questionsText(pending)}.` : '', note: PAUSE_NOTE }
  }
  if (kind === 'chat') return { headline: CHAT_WAIT_TEXT, detail: '', note: null }
  if (kind === 'limit') {
    const when = continuesAt(row)
    return { headline: LIMIT_WAIT_TEXT, detail: when ? ` ${when}.` : '', note: limitWaitNote(row) }
  }
  const clock = formatClock(row.next_attempt_at)
  const tries = triesUsed(row)
  const total = typeof row.retry_max === 'number' ? row.retry_max + 1 : null
  return {
    headline: clock ? `Esperando a próxima tentativa às ${clock}.` : 'Esperando a próxima tentativa.',
    detail: total && typeof tries === 'number' ? ` Tentativa ${tries + 1} de ${total}.` : '',
    note: lastFailureNote(row, null, { projectName }),
  }
}
