import { useId } from 'react'
import { isComposingEvent } from '../../../../utils/imeComposition.js'
import { dashboardText } from './dashboardText.js'

export const GRID_ORIGINS = ['automations', 'projects']

// As the server counts it: code points of the trimmed name (an emoji is one).
const nameLength = (value) => [...value.trim()].length

export function nameProblem(value, max) {
  const length = nameLength(value)
  if (length === 0) return dashboardText.nameEmpty
  return length > max ? dashboardText.nameTooLong(max, length) : null
}

export function NameField({ inputRef, value, max, problem, onChange, onSubmit }) {
  const id = useId()
  const length = nameLength(value)
  const onKeyDown = (event) => {
    if (event.key !== 'Enter' || isComposingEvent(event)) return
    event.preventDefault()
    onSubmit()
  }
  return (
    <>
      <label htmlFor={`${id}-name`} className="v3-type-body-sm">{dashboardText.nameLabel}</label>
      <div className="v3-dash-name__row">
        <input
          ref={inputRef}
          id={`${id}-name`}
          type="text"
          className="v3-dash-name__input v3-type-body-sm"
          data-autofocus=""
          value={value}
          autoComplete="off"
          aria-invalid={problem ? 'true' : undefined}
          aria-describedby={[`${id}-count`, problem ? `${id}-problem` : null].filter(Boolean).join(' ')}
          onChange={(event) => onChange(event.target.value)}
          onKeyDown={onKeyDown}
        />
        <span id={`${id}-count`} className={`v3-type-caption ${length > max ? 'v3-dash-problem' : 'v3-dash-muted'}`}>{length}/{max}</span>
      </div>
      {problem ? <p id={`${id}-problem`} role="alert" className="v3-dash-problem v3-type-caption">{problem}</p> : null}
    </>
  )
}

// What enters the grid by itself. `origins`: the checked ones, in the order of GRID_ORIGINS.
export function OriginFields({ origins, onChange }) {
  const id = useId()
  const toggle = (origin) => onChange(GRID_ORIGINS.filter((item) => (item === origin) !== origins.includes(item)))
  return (
    <fieldset className="v3-dash-origins" aria-describedby={`${id}-help`}>
      <legend className="v3-type-body-sm">{dashboardText.originsLabel}</legend>
      {GRID_ORIGINS.map((origin) => (
        <label key={origin} className="v3-dash-origins__item v3-type-body-sm">
          <input type="checkbox" checked={origins.includes(origin)} onChange={() => toggle(origin)} />
          {dashboardText.originName[origin]}
        </label>
      ))}
      <p id={`${id}-help`} className="v3-dash-muted v3-type-caption">
        {origins.length > 0 ? dashboardText.originsHelp : dashboardText.originsNone}
      </p>
    </fieldset>
  )
}
