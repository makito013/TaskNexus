import { useRef } from 'react'
import { RUN_VIEWS } from './runStates.js'

// What each tab counts: the text of the badge and how a screen reader says it. Null: nothing to signal ("Concluídas"
// never has one, and no tab says a total: the server does not count the history).
function badgeOf(id, summary, unseenErrors) {
  if (id === 'active' && summary?.active > 0) return { text: summary.active, spoken: String(summary.active) }
  if (id === 'attention' && summary?.attention > 0) {
    return summary.attention_capped
      ? { text: `${summary.attention}+`, spoken: `mais de ${summary.attention} aguardando triagem` }
      : { text: summary.attention, spoken: `${summary.attention} aguardando triagem` }
  }
  if (id === 'errors' && unseenErrors > 0) return { text: unseenErrors, spoken: `${unseenErrors} ${unseenErrors === 1 ? 'não vista' : 'não vistas'}` }
  return null
}

// Which runs the list shows: a radiogroup (the level above is already a tablist), where the arrows, Home and End move AND
// choose. Up to 760 px it is a 2x2 grid.
//   value: an id of RUN_VIEWS, or null while the address is being resolved (nothing is checked yet)
//   summary: the counts of the server (useRuns); unseenErrors: the failures this device has not seen
export default function RunsViewSwitch({ value, onChange, summary = null, unseenErrors = 0 }) {
  const groupRef = useRef(null)
  const current = Math.max(0, RUN_VIEWS.findIndex((item) => item.id === value))
  const move = (event) => {
    const last = RUN_VIEWS.length - 1
    let next = null
    if (event.key === 'ArrowRight' || event.key === 'ArrowDown') next = current === last ? 0 : current + 1
    else if (event.key === 'ArrowLeft' || event.key === 'ArrowUp') next = current === 0 ? last : current - 1
    else if (event.key === 'Home') next = 0
    else if (event.key === 'End') next = last
    if (next === null) return
    event.preventDefault()
    onChange(RUN_VIEWS[next].id)
    groupRef.current?.querySelectorAll('[role="radio"]')[next]?.focus()
  }
  return (
    <div ref={groupRef} role="radiogroup" aria-label="Mostrar execuções" className="v3-auto-seg" onKeyDown={move}>
      {RUN_VIEWS.map((item, index) => {
        const badge = badgeOf(item.id, summary, unseenErrors)
        return (
          <button
            key={item.id}
            type="button"
            role="radio"
            aria-checked={item.id === value}
            aria-label={badge ? `${item.label}, ${badge.spoken}` : undefined}
            tabIndex={index === current ? 0 : -1}
            className="v3-auto-seg__choice v3-type-body-sm"
            onClick={() => onChange(item.id)}
          >
            {item.label}
            {badge ? (
              <span className={`v3-auto-tab__count v3-type-mono-sm${item.id === 'attention' ? ' v3-auto-tab__count--warn' : ''}`} aria-hidden="true">{badge.text}</span>
            ) : null}
          </button>
        )
      })}
    </div>
  )
}
