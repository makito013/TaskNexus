import Chip from '../../components/Chip/Chip.jsx'
import { stateOf } from './runStates.js'

const GLYPHS = {
  alert: <path d="M10 3.5l7 12.5H3z M10 8.5v3.5 M10 14v.01" />,
  pause: <path d="M7 5v10 M13 5v10" />,
  clock: <><circle cx="10" cy="10" r="6.5" /><path d="M10 6.5V10l2.5 1.5" /></>,
}

export function Glyph({ name }) {
  return (
    <svg viewBox="0 0 20 20" width="12" height="12" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
      {GLYPHS[name]}
    </svg>
  )
}

// The state of a run, always as text (colour and glyph only help). `status` is the server's status; `text` replaces the
// state's own label when the chip already says it in other words ("2 em espera").
export default function RunStateChip({ status, text = null }) {
  const { label, accent, glyph } = stateOf(status)
  return (
    <Chip tone="state" accent={accent ?? 'soon'} data-status={status}>
      {glyph ? <Glyph name={glyph} /> : null}
      {text ?? label}
    </Chip>
  )
}
