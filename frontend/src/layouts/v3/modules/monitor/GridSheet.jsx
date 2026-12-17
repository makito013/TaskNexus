import { useEffect, useRef, useState } from 'react'
import Button from '../../components/Button/Button.jsx'
import Dialog from '../../components/Dialog/Dialog.jsx'
import GridNotice from './GridNotice.jsx'
import { gridText } from './useMonitorLayout.js'

const RENAME_FAILED = 'Não consegui renomear agora. Tente de novo.'

const panelWord = (count) => `${count} ${count === 1 ? 'painel' : 'painéis'}`
const nameLength = (value) => [...value.trim()].length

function localProblem(value, max) {
  const length = nameLength(value)
  if (length === 0) return gridText.nameEmpty
  if (length > max) return gridText.nameTooLong(length)
  return null
}

// The rename field of one line of "Organizar", in place of its name (no dialog over the sheet: a text dialog inside a
// sheet suffers with the keyboard). Enter saves, Esc cancels only the field.
function InlineRename({ grid, max, onSave, onCancel }) {
  const [value, setValue] = useState(grid.name)
  const [problem, setProblem] = useState(null)
  const [failed, setFailed] = useState(false)
  const [saving, setSaving] = useState(false)
  const inputRef = useRef(null)
  const inputId = `v3-mon-sheet-name-${grid.id}`.replace(/[^A-Za-z0-9_-]/g, '_')
  const problemId = `${inputId}-problem`

  useEffect(() => {
    inputRef.current?.focus()
    inputRef.current?.select()
  }, [])

  const save = async () => {
    if (saving) return
    const found = localProblem(value, max)
    setProblem(found)
    if (found) {
      inputRef.current?.focus()
      return
    }
    setSaving(true)
    setFailed(false)
    const result = await onSave(value.trim())
    if (result.ok || result.code === 'layout_not_found') return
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
    } else if (event.key === 'Escape') {
      // Only the field: the native dialog must not see this Escape (it would close the whole sheet).
      event.preventDefault()
      event.stopPropagation()
      onCancel()
    }
  }

  const length = nameLength(value)
  return (
    <div className="v3-mon-gname v3-mon-sheet__rename">
      <label htmlFor={inputId} className="v3-type-body-sm">Nome da grade</label>
      <div className="v3-mon-gname__row">
        <input
          ref={inputRef}
          id={inputId}
          type="text"
          className="v3-mon-gname__input v3-type-body-sm"
          value={value}
          aria-invalid={problem ? 'true' : undefined}
          aria-describedby={problem ? problemId : undefined}
          autoComplete="off"
          onChange={(event) => {
            setValue(event.target.value)
            setFailed(false)
            if (problem) setProblem(localProblem(event.target.value, max))
          }}
          onKeyDown={onKeyDown}
        />
        <span className={`v3-mon-gname__count v3-type-caption${length > max ? ' v3-mon-gname__count--over' : ''}`}>{length}/{max}</span>
      </div>
      {problem ? <p id={problemId} className="v3-mon-gname__problem v3-type-caption">{problem}</p> : null}
      {failed ? <p className="v3-mon-gname__problem v3-type-caption" role="alert">{RENAME_FAILED}</p> : null}
      <div className="v3-mon-sheet__actions">
        <Button variant="secondary" size="sm" className="v3-mon-touch" onClick={onCancel}>Cancelar</Button>
        <Button variant="primary" size="sm" className="v3-mon-touch" disabled={saving} onClick={save}>{saving ? 'Salvando…' : 'Salvar'}</Button>
      </div>
    </div>
  )
}

// The sheet of grids of the phone (Dialog size="sheet"; the bottom sheet only exists below 768 px, the screen closes it
// when the device stops being a phone, C145). Two modes in the same sheet, never a dialog on a dialog:
//   choose    a radiogroup of the grids: a tap makes one active and closes; "Nova grade"; "Organizar"
//   organize  each line gets Renomear (in place) · Subir · Descer · Excluir; the undo strip and the notices on top
// It only calls functions of the hook (useMonitorLayout, the one writer); the focus comes back to what opened it.
//   grids: what useMonitorLayout returns; announce(sentence): the status region of the screen; onClose()
//   returnFocusTo: where the focus goes when it closes (Dialog), by default what opened it
export default function GridSheet({ open, grids, announce, onClose, returnFocusTo = null }) {
  const [mode, setMode] = useState('choose')
  const [renamingId, setRenamingId] = useState(null)
  const bodyRef = useRef(null)
  // What takes the focus after the next render: { selector, fallback } — fallback (a line index) when the target may be
  // gone (its grid deleted elsewhere): then the line at that place, or "Concluir" when no line is left.
  const focusAfterRef = useRef(null)
  const renamingIndexRef = useRef(0)
  const { layouts, limits, activeId, busy, notice, undo } = grids
  const atCap = layouts.length >= limits.max_layouts
  const only = layouts.length <= 1

  useEffect(() => {
    if (open) return
    setMode('choose')
    setRenamingId(null)
  }, [open])
  // A grid being renamed that is gone (deleted elsewhere) loses its field.
  useEffect(() => {
    if (renamingId !== null && !layouts.some((grid) => grid.id === renamingId)) {
      setRenamingId(null)
      // Its field went with the line: the focus that was in it goes to the line at its place (never one moved elsewhere).
      if (!document.activeElement || document.activeElement === document.body) focusNext(null, renamingIndexRef.current)
    }
  }, [renamingId, layouts])
  useEffect(() => {
    const request = focusAfterRef.current
    if (!request) return
    focusAfterRef.current = null
    const dialog = bodyRef.current?.closest('dialog')
    if (!dialog) return
    let target = request.selector ? dialog.querySelector(request.selector) : null
    if (!target && request.fallback !== null) {
      const lines = dialog.querySelectorAll('[data-sheet-line]')
      target = lines[Math.min(request.fallback, lines.length - 1)] ?? dialog.querySelector('[data-sheet-done]')
    }
    target?.focus()
  })

  // Asks for a render, so the effect above runs even when nothing else changed.
  const [, setFocusRequest] = useState(0)
  function focusNext(selector, fallback = null) {
    focusAfterRef.current = { selector, fallback }
    setFocusRequest((count) => count + 1)
  }
  const indexOf = (grid) => Math.max(0, layouts.findIndex((item) => item.id === grid.id))
  const lineSelector = (id) => `[data-sheet-line="${escapeAttribute(id)}"]`
  const actionSelector = (id, action) => `[data-sheet-action="${escapeAttribute(`${action}:${id}`)}"]`

  const choose = (grid) => {
    if (grid.id !== activeId) {
      grids.select(grid.id)
      announce(gridText.opened(grid.name, grid.panels.length))
    }
    onClose()
  }
  const create = async () => {
    if (atCap) {
      announce(gridText.tooManyLayouts(limits.max_layouts))
      return
    }
    const result = await grids.create()
    if (result.ok) {
      announce(gridText.created(result.layout.name))
      onClose()
    } else if (result.code === 'too_many_layouts') announce(gridText.tooManyLayouts(limits.max_layouts))
  }
  const organize = () => {
    setMode('organize')
    focusNext('[data-sheet-done]')
  }
  const done = () => {
    setMode('choose')
    setRenamingId(null)
    focusNext('[data-sheet-organize]')
  }
  const move = async (grid, direction) => {
    const index = indexOf(grid)
    const result = await grids.move(grid.id, direction)
    // React moves the line in the DOM, which can drop the focus: it goes back to the same button (or, when the grid was
    // deleted elsewhere meanwhile, to the line that took its place).
    focusNext(actionSelector(grid.id, direction), index)
    if (!result.ok || !result.layouts) return
    const position = result.layouts.findIndex((item) => item.id === grid.id) + 1
    announce(gridText.moved(result.layout.name, position, result.layouts.length))
  }
  const remove = async (grid) => {
    const index = indexOf(grid)
    const result = await grids.remove(grid.id)
    if (!result.ok) {
      focusNext(actionSelector(grid.id, 'delete'), index)
      return
    }
    announce(gridText.deleted(result.layout.name))
    const left = result.layouts ?? []
    const neighbour = left[Math.min(index, left.length - 1)]
    if (neighbour) focusNext(lineSelector(neighbour.id))
  }
  const saveName = async (grid, name) => {
    const index = indexOf(grid)
    const result = await grids.rename(grid.id, name)
    if (result.ok || result.code === 'layout_not_found') {
      setRenamingId(null)
      focusNext(actionSelector(grid.id, 'rename'), index)
    }
    return result
  }
  const startRename = (grid, index) => {
    renamingIndexRef.current = index
    setRenamingId(grid.id)
  }
  const cancelName = (grid) => {
    setRenamingId(null)
    focusNext(actionSelector(grid.id, 'rename'))
  }
  const undoRemove = async () => {
    const result = await grids.undoRemove()
    if (result.ok) {
      announce(gridText.restored(result.layout.name))
      focusNext(lineSelector(result.layout.id))
    }
  }

  // Arrows move the focus between the grids of "Escolher" (a tap or Enter chooses, and closes the sheet).
  const moveFocus = (event) => {
    const radios = [...event.currentTarget.querySelectorAll('[role="radio"]')]
    const index = radios.indexOf(document.activeElement)
    if (index < 0) return
    let next = null
    if (event.key === 'ArrowDown' || event.key === 'ArrowRight') next = (index + 1) % radios.length
    else if (event.key === 'ArrowUp' || event.key === 'ArrowLeft') next = (index - 1 + radios.length) % radios.length
    if (next === null) return
    event.preventDefault()
    radios[next].focus()
  }

  // Esc while a name is being edited cancels the field, not the sheet.
  const close = () => {
    if (renamingId !== null) {
      const grid = layouts.find((item) => item.id === renamingId)
      setRenamingId(null)
      if (grid) focusNext(actionSelector(grid.id, 'rename'))
      return
    }
    onClose()
  }

  const flag = (blocked) => (blocked ? 'true' : undefined)
  const act = (blocked, action) => () => {
    if (!blocked) action()
  }

  let content
  if (mode === 'choose') {
    content = (
      <>
        <div className="v3-mon-sheet__list" role="radiogroup" aria-label="Grade ativa" onKeyDown={moveFocus}>
          {layouts.map((grid) => {
            const active = grid.id === activeId
            return (
              <button
                key={grid.id}
                type="button"
                role="radio"
                aria-checked={active}
                tabIndex={active ? 0 : -1}
                data-autofocus={active ? '' : undefined}
                className={`v3-mon-sheet__choice${active ? ' v3-mon-sheet__choice--on' : ''}`}
                onClick={() => choose(grid)}
              >
                <span className="v3-mon-sheet__name v3-type-body-sm">{grid.name}</span>
                <span className="v3-type-caption v3-mon-muted">{panelWord(grid.panels.length)}</span>
                {active ? <span className="v3-mon-sheet__mark v3-type-caption">✓ Ativa</span> : null}
              </button>
            )
          })}
        </div>
        <div className="v3-mon-sheet__actions">
          <Button
            variant="secondary"
            className="v3-mon-sheet__wide"
            aria-disabled={flag(atCap)}
            aria-describedby={atCap ? 'v3-mon-sheet-cap' : undefined}
            onClick={create}
          >
            Nova grade
          </Button>
          <Button variant="text" className="v3-mon-sheet__wide" data-sheet-organize="" onClick={organize}>Organizar</Button>
        </div>
        {atCap ? <p id="v3-mon-sheet-cap" className="v3-type-caption">{gridText.tooManyLayouts(limits.max_layouts)}</p> : null}
      </>
    )
  } else {
    content = (
      <>
        <ul className="v3-mon-sheet__list v3-mon-sheet__list--organize" aria-label="Grades salvas">
          {layouts.map((grid, index) => {
            const first = index === 0
            const last = index === layouts.length - 1
            return (
              <li key={grid.id} className="v3-mon-sheet__line" tabIndex={-1} data-sheet-line={grid.id}>
                {renamingId === grid.id ? (
                  <InlineRename grid={grid} max={limits.max_name_length} onSave={(name) => saveName(grid, name)} onCancel={() => cancelName(grid)} />
                ) : (
                  <p className="v3-mon-sheet__name v3-type-body-sm">
                    {grid.name} <span className="v3-type-caption v3-mon-muted">· {panelWord(grid.panels.length)}</span>
                  </p>
                )}
                <div className="v3-mon-sheet__line-actions" role="group" aria-label={`Organizar “${grid.name}”`}>
                  <Button variant="text" size="sm" className="v3-mon-touch" data-sheet-action={`rename:${grid.id}`} aria-label={`Renomear “${grid.name}”`} onClick={() => startRename(grid, index)}>Renomear</Button>
                  <Button variant="text" size="sm" className="v3-mon-touch" data-sheet-action={`earlier:${grid.id}`} aria-label={`Subir “${grid.name}”`} aria-disabled={flag(first || busy)} onClick={act(first || busy, () => move(grid, 'earlier'))}>Subir</Button>
                  <Button variant="text" size="sm" className="v3-mon-touch" data-sheet-action={`later:${grid.id}`} aria-label={`Descer “${grid.name}”`} aria-disabled={flag(last || busy)} onClick={act(last || busy, () => move(grid, 'later'))}>Descer</Button>
                  <Button variant="text" size="sm" className="v3-mon-touch" data-sheet-action={`delete:${grid.id}`} aria-label={`Excluir “${grid.name}”`} aria-disabled={flag(only || busy)} aria-describedby={only ? 'v3-mon-sheet-last' : undefined} onClick={act(only || busy, () => remove(grid))}>Excluir</Button>
                </div>
              </li>
            )
          })}
        </ul>
        {only ? <p id="v3-mon-sheet-last" className="v3-type-caption">A última grade não pode ser excluída.</p> : null}
      </>
    )
  }

  return (
    <Dialog
      open={open}
      size="sheet"
      title={mode === 'choose' ? 'Grades' : 'Organizar grades'}
      titleId="v3-mon-sheet-title"
      onClose={close}
      returnFocusTo={returnFocusTo}
      footer={mode === 'organize' ? <Button variant="primary" data-sheet-done="" onClick={done}>Concluir</Button> : null}
    >
      <div ref={bodyRef} className="v3-mon-sheet">
        <GridNotice
          notice={notice}
          undo={undo}
          onDismissNotice={grids.dismissNotice}
          onRetry={grids.retry}
          onUndo={undoRemove}
          onDismissUndo={grids.dismissUndo}
        />
        {content}
      </div>
    </Dialog>
  )
}

// An attribute value inside a quoted selector: only the quote and the backslash need escaping.
function escapeAttribute(value) {
  return String(value).replace(/["\\]/g, '\\$&')
}
