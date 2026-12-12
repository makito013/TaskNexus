import { hasPendingAttention } from '../automations/runStates.js'
import { reasonFor, warningLines } from '../automations/runReasons.js'
import { rowState } from './activityModel.js'

const TONES = { navi: 'navi', fin: 'fin', danger: 'danger' }

// The strip of an ended run at the foot of a panel: its state and, when there is one, the reason in Portuguese (the one
// table of reasons of the module Automações). `exitCode` is the code the terminal told the panel, when it did.
//   actions.ack(runId) and notify(text, kind): "Marcar como vista" of a run that asks for attention (both optional)
export default function ResultStrip({ row, exitCode = null, onSeeDenied = null, actions = null, notify = null }) {
  const { label, accent } = rowState(row)
  const attempt = { exit_code: exitCode ?? row.exit_code ?? null }
  const reason = reasonFor(row, { attempt })
  const code = attempt.exit_code
  let text = reason?.text ?? null
  if (!text && row.panel === 'terminal' && typeof code === 'number') text = `Terminou com código ${code}.`
  const tone = TONES[accent] ?? 'neutral'
  // The retries ran out: that line says it all, the failure reason would only repeat it.
  const lines = warningLines(row)
  if (lines.some((line) => line.code === 'retries_exhausted')) text = null
  const pending = hasPendingAttention(row)
  const ack = () => actions?.ack?.(row.id)?.catch?.(() => notify?.('Não consegui marcar como vista.', 'error'))
  return (
    <div className={`v3-mon-result v3-mon-result--${tone} v3-type-body-sm`}>
      <b>{label}</b>
      {text ? <span> · {text}</span> : null}
      {row.status === 'succeeded_with_warnings' && onSeeDenied
        ? <button type="button" className="v3-mon-link" onClick={onSeeDenied}>Ver o que foi negado</button>
        : null}
      {lines.map((line) => (
        <p key={line.code} className="v3-mon-result__line v3-type-caption">{line.text}{line.hint ? ` ${line.hint}` : ''}</p>
      ))}
      {pending ? (
        <p className="v3-mon-result__line v3-type-caption">
          <span className="v3-mon-badge">Pede sua atenção</span>
          {actions?.ack ? <button type="button" className="v3-mon-link v3-mon-touch" onClick={ack}>Marcar como vista</button> : null}
        </p>
      ) : null}
    </div>
  )
}
