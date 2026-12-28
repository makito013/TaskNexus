import { useRef } from 'react'
import { useScopedId } from '../../idScope.js'
import { MAX_PANELS_PER_ROW, MIN_PANELS_PER_ROW } from './monitorPrefs.js'

const CHOICES = Array.from({ length: MAX_PANELS_PER_ROW - MIN_PANELS_PER_ROW + 1 }, (_, index) => MIN_PANELS_PER_ROW + index)

// "Painéis por linha": a radiogroup of six numbered 44 px buttons (arrows move AND choose, as a radiogroup does).
// The value belongs to this device (monitorPrefs.js), never to the grid on the server.
export default function PanelsPerRowControl({ value, onChange }) {
  const groupRef = useRef(null)
  const labelId = useScopedId()('v3-mon-perrow-label')
  const move = (event) => {
    let next = null
    if (event.key === 'ArrowRight' || event.key === 'ArrowDown') next = value >= MAX_PANELS_PER_ROW ? MIN_PANELS_PER_ROW : value + 1
    else if (event.key === 'ArrowLeft' || event.key === 'ArrowUp') next = value <= MIN_PANELS_PER_ROW ? MAX_PANELS_PER_ROW : value - 1
    else if (event.key === 'Home') next = MIN_PANELS_PER_ROW
    else if (event.key === 'End') next = MAX_PANELS_PER_ROW
    if (next === null) return
    event.preventDefault()
    onChange(next)
    groupRef.current?.querySelector(`[data-value="${next}"]`)?.focus()
  }
  return (
    <div className="v3-mon-perrow">
      <span id={labelId} className="v3-type-label">Painéis por linha</span>
      <div ref={groupRef} role="radiogroup" aria-labelledby={labelId} className="v3-mon-perrow__group" onKeyDown={move}>
        {CHOICES.map((choice) => (
          <button
            key={choice}
            type="button"
            role="radio"
            data-value={choice}
            aria-checked={choice === value}
            tabIndex={choice === value ? 0 : -1}
            className={`v3-mon-perrow__choice v3-type-mono-sm${choice === value ? ' v3-mon-perrow__choice--on' : ''}`}
            onClick={() => onChange(choice)}
          >
            {choice}
          </button>
        ))}
      </div>
    </div>
  )
}
