import { useEffect, useRef, useState } from 'react'
import Button from '../../components/Button/Button.jsx'
import Dialog from '../../components/Dialog/Dialog.jsx'
import { gridText } from './useMonitorLayout.js'

const SAVE_FAILED = 'Não consegui renomear agora. Tente de novo.'

// Length as a person counts it: code points of the trimmed name, the same rule as the server (an emoji is one).
const nameLength = (value) => [...value.trim()].length

function localProblem(value, max) {
  const length = nameLength(value)
  if (length === 0) return gridText.nameEmpty
  if (length > max) return gridText.nameTooLong(length)
  return null
}

function RenameForm({ grid, max, onSubmit, onClose, returnFocusTo }) {
  const [value, setValue] = useState(grid.name)
  const [problem, setProblem] = useState(null)
  const [checked, setChecked] = useState(false)
  const [saving, setSaving] = useState(false)
  const [failed, setFailed] = useState(false)
  const inputRef = useRef(null)
  const length = nameLength(value)

  // The Dialog focuses the field; the name comes selected so typing replaces it.
  useEffect(() => {
    inputRef.current?.select()
  }, [])

  const change = (event) => {
    const next = event.target.value
    setValue(next)
    setFailed(false)
    if (checked) setProblem(localProblem(next, max))
  }

  const save = async () => {
    if (saving) return
    const found = localProblem(value, max)
    setChecked(true)
    setProblem(found)
    if (found) {
      inputRef.current?.focus()
      return
    }
    setSaving(true)
    setFailed(false)
    const result = await onSubmit(value.trim())
    if (result.ok || result.code === 'layout_not_found') {
      onClose()
      return
    }
    setSaving(false)
    if (result.code === 'layout_name_invalid') {
      setProblem(gridText.nameRefused)
      inputRef.current?.focus()
    } else setFailed(true)
  }

  const onKeyDown = (event) => {
    if (event.key === 'Enter') {
      event.preventDefault()
      save()
    }
  }

  const describedBy = problem ? 'v3-mon-gname-problem' : undefined
  return (
    <Dialog
      open
      size="narrow"
      placement="top"
      title="Renomear grade"
      titleId="v3-mon-gname-title"
      onClose={onClose}
      returnFocusTo={returnFocusTo}
      footer={(
        <>
          <Button variant="secondary" onClick={onClose}>Cancelar</Button>
          <Button variant="primary" disabled={saving} onClick={save}>{saving ? 'Salvando…' : 'Salvar'}</Button>
        </>
      )}
    >
      <div className="v3-mon-gname">
        <label htmlFor="v3-mon-gname-input" className="v3-type-body-sm">Nome da grade</label>
        <div className="v3-mon-gname__row">
          <input
            ref={inputRef}
            id="v3-mon-gname-input"
            type="text"
            className="v3-mon-gname__input v3-type-body-sm"
            value={value}
            aria-invalid={problem ? 'true' : undefined}
            aria-describedby={describedBy}
            autoComplete="off"
            onChange={change}
            onKeyDown={onKeyDown}
          />
          <span className={`v3-mon-gname__count v3-type-caption${length > max ? ' v3-mon-gname__count--over' : ''}`}>{length}/{max}</span>
        </div>
        {problem ? <p id="v3-mon-gname-problem" className="v3-mon-gname__problem v3-type-caption">{problem}</p> : null}
        {failed ? <p className="v3-mon-gname__problem v3-type-caption" role="alert">{SAVE_FAILED}</p> : null}
      </div>
    </Dialog>
  )
}

// The rename dialog (top-anchored so a tablet keyboard does not cover it). Mounted only while open, so every opening
// starts from the grid's current name. The name travels as text; the dialog never builds markup from it.
//   grid: the grid being renamed; onSubmit(name) -> Promise<{ ok, code? }>; returnFocusTo: what the dialog gives the focus back to
export default function GridNameDialog({ open, grid, maxLength = 24, onSubmit, onClose, returnFocusTo = null }) {
  if (!open || !grid) return null
  return <RenameForm key={grid.id} grid={grid} max={maxLength} onSubmit={onSubmit} onClose={onClose} returnFocusTo={returnFocusTo} />
}
