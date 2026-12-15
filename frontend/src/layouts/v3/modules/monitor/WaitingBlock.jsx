import WaitingActions from '../automations/WaitingActions.jsx'
import { lastFailureReason, formatClock } from '../automations/runReasons.js'
import { useProjectName } from './projectNameContext.js'

// The body of a panel whose run waits for its next attempt: no connection is open (the old chat or terminal is over), the
// time of the next try, the last failure and the same three actions as the row of the runs. The new attempt opens a new
// chat or terminal and the panel follows it by itself.
//   row: the row of the activity; waiting: { actions, notify } or null (without it the block only informs)
export default function WaitingBlock({ row, waiting = null }) {
  const clock = formatClock(row.next_attempt_at)
  const total = typeof row.retry_max === 'number' ? row.retry_max + 1 : null
  const projectName = useProjectName()
  const last = lastFailureReason(row, null, { projectName })
  return (
    <div className="v3-mon-panel__block v3-mon-waiting">
      <svg viewBox="0 0 20 20" width="24" height="24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
        <circle cx="10" cy="10" r="6.5" />
        <path d="M10 6.5V10l2.5 1.5" />
      </svg>
      <p className="v3-type-body-sm">
        <b>{clock ? `Esperando a próxima tentativa às ${clock}.` : 'Esperando a próxima tentativa.'}</b>
        {total && typeof row.attempt_count === 'number' ? ` Tentativa ${row.attempt_count + 1} de ${total}.` : ''}
      </p>
      {last ? <p className="v3-type-caption v3-mon-muted">{`Última falha: ${last.text}`}</p> : null}
      {waiting ? <WaitingActions run={row} actions={waiting.actions} notify={waiting.notify} /> : null}
    </div>
  )
}
