import { reasonFor } from '../automations/runReasons.js'
import { rowState } from './activityModel.js'

const TONES = { navi: 'navi', fin: 'fin', danger: 'danger' }

// The strip of an ended run at the foot of a panel: its state and, when there is one, the reason in Portuguese (the one
// table of reasons of the module Automações). `exitCode` is the code the terminal told the panel, when it did.
export default function ResultStrip({ row, exitCode = null, onSeeDenied = null }) {
  const { label, accent } = rowState(row)
  const attempt = { exit_code: exitCode ?? row.exit_code ?? null }
  const reason = reasonFor(row, { attempt })
  const code = attempt.exit_code
  let text = reason?.text ?? null
  if (!text && row.panel === 'terminal' && typeof code === 'number') text = `Terminou com código ${code}.`
  const tone = TONES[accent] ?? 'neutral'
  return (
    <div className={`v3-mon-result v3-mon-result--${tone} v3-type-body-sm`}>
      <b>{label}</b>
      {text ? <span> · {text}</span> : null}
      {row.status === 'succeeded_with_warnings' && onSeeDenied
        ? <button type="button" className="v3-mon-link" onClick={onSeeDenied}>Ver o que foi negado</button>
        : null}
    </div>
  )
}
