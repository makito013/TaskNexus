import { useEffect, useId, useRef, useState } from 'react'
import Button from '../../components/Button/Button.jsx'
import Dialog from '../../components/Dialog/Dialog.jsx'
import { useAnnounce } from '../../components/StatusAnnouncer/StatusAnnouncer.jsx'
import { useToast } from '../../components/Toast/toastContext.js'
import { useDashboard } from './DashboardProvider.jsx'
import { WAITING_WIDGET_NAME, dashboardText, isWaitingWidget } from './dashboardText.js'

// "Grade N" with the smallest N no widget is named after.
export function nextGridName(layouts) {
  const names = new Set(layouts.map((layout) => layout.name))
  let number = 1
  while (names.has(`Grade ${number}`)) number += 1
  return `Grade ${number}`
}

// As the server counts it: code points of the trimmed name (an emoji is one).
const nameLength = (value) => [...value.trim()].length

function nameProblem(value, max) {
  const length = nameLength(value)
  if (length === 0) return dashboardText.nameEmpty
  return length > max ? dashboardText.nameTooLong(max, length) : null
}

// An option that cannot be chosen stays reachable and says why (`reasonId`, or its own help).
function Option({ label, help, unavailable, reasonId, busy, autoFocus, onSelect }) {
  const id = useId()
  return (
    <button
      type="button"
      className="v3-dash-option"
      data-autofocus={autoFocus || undefined}
      aria-labelledby={`${id}-label`}
      aria-describedby={[`${id}-help`, reasonId].filter(Boolean).join(' ')}
      aria-disabled={unavailable || busy || undefined}
      aria-busy={busy || undefined}
      onClick={unavailable || busy ? undefined : onSelect}
    >
      <strong id={`${id}-label`}>{label}</strong>
      <span id={`${id}-help`} className="v3-dash-muted v3-type-body-sm">{help}</span>
    </button>
  )
}

// "Adicionar": the catalog and, for a grid, its name, as two steps of one dialog. Mounted only while open. A failure
// keeps it open and is said inside it (what is behind a modal is not read), or by a toast if the person already left.
//   onAdded(layout): the widget is on the page; onClose(): the person gave up; returnFocusTo: see Dialog
export default function AddWidgetDialog({ onAdded, onClose, returnFocusTo }) {
  const { layouts, limits, addGrid, addWaiting } = useDashboard()
  const announce = useAnnounce()
  const toast = useToast()
  const id = useId()
  const [step, setStep] = useState('catalog')
  const [name, setName] = useState('')
  const [checked, setChecked] = useState(false) // the name was sent once: from then on its problem follows the typing
  const [refusedName, setRefusedName] = useState(null)
  const [failure, setFailure] = useState(null)
  const [saving, setSaving] = useState(false)
  const savingRef = useRef(false)
  const openRef = useRef(false)
  const inputRef = useRef(null)

  const maxName = limits.max_name_length
  const limitText = dashboardText.limit(limits.max_layouts)
  const full = layouts.length >= limits.max_layouts
  const hasWaiting = layouts.some(isWaitingWidget)
  const problem = (checked ? nameProblem(name, maxName) : null) ?? (refusedName === name ? dashboardText.nameRefused(maxName) : null)

  useEffect(() => {
    openRef.current = true
    return () => { openRef.current = false }
  }, [])

  // The Dialog only places the focus when it opens. The suggested name comes selected, so typing replaces it.
  useEffect(() => {
    if (step !== 'name') return
    inputRef.current.focus()
    inputRef.current.select()
  }, [step])

  const save = async (write, failedText) => {
    if (savingRef.current) return
    savingRef.current = true
    setSaving(true)
    setFailure(null)
    const result = await write()
    savingRef.current = false
    setSaving(false)
    if (result.ok) {
      announce(result.existing ? dashboardText.alreadyThere : dashboardText.added(result.layout.name))
      if (openRef.current) onAdded(result.layout)
      return
    }
    const text = result.code === 'too_many_layouts' ? limitText : failedText
    if (!openRef.current) toast.push({ text, kind: 'error' })
    else if (result.code === 'layout_name_invalid') {
      setRefusedName(name)
      inputRef.current?.focus()
    } else setFailure(text)
  }

  const chooseGrid = () => {
    setFailure(null)
    setName(nextGridName(layouts))
    setStep('name')
  }

  const createGrid = () => {
    setChecked(true)
    if (nameProblem(name, maxName)) inputRef.current?.focus()
    else save(() => addGrid(name), dashboardText.saveFailed)
  }

  const onNameKeyDown = (event) => {
    if (event.key !== 'Enter' || event.nativeEvent.isComposing) return
    event.preventDefault()
    createGrid()
  }

  const alert = failure ? <p role="alert" className="v3-dash-problem v3-type-body-sm">{failure}</p> : null
  const dialog = { open: true, size: 'narrow', placement: 'top', titleId: `${id}-title`, onClose, returnFocusTo }

  if (step === 'catalog') {
    return (
      <Dialog {...dialog} title={dashboardText.catalogTitle}>
        <div className="v3-dash-catalog">
          <Option
            label={dashboardText.gridOption}
            help={dashboardText.gridOptionHelp}
            unavailable={full}
            reasonId={full ? `${id}-limit` : null}
            busy={saving}
            autoFocus
            onSelect={chooseGrid}
          />
          <Option
            label={WAITING_WIDGET_NAME}
            help={hasWaiting ? dashboardText.waitingOptionTaken : dashboardText.waitingOptionHelp}
            unavailable={hasWaiting || full}
            reasonId={full && !hasWaiting ? `${id}-limit` : null}
            busy={saving}
            onSelect={() => save(addWaiting, dashboardText.addFailed)}
          />
          {full && failure !== limitText ? <p id={`${id}-limit`} className="v3-dash-muted v3-type-body-sm">{limitText}</p> : null}
          {alert}
        </div>
      </Dialog>
    )
  }

  const length = nameLength(name)
  return (
    <Dialog
      {...dialog}
      title={dashboardText.nameTitle}
      footer={(
        <>
          <Button onClick={onClose}>{dashboardText.cancel}</Button>
          <Button variant="primary" aria-disabled={saving || undefined} aria-busy={saving || undefined} onClick={createGrid}>
            {saving ? dashboardText.creating : dashboardText.create}
          </Button>
        </>
      )}
    >
      <div className="v3-dash-name">
        <label htmlFor={`${id}-name`} className="v3-type-body-sm">{dashboardText.nameLabel}</label>
        <div className="v3-dash-name__row">
          <input
            ref={inputRef}
            id={`${id}-name`}
            type="text"
            className="v3-dash-name__input v3-type-body-sm"
            value={name}
            autoComplete="off"
            aria-invalid={problem ? 'true' : undefined}
            aria-describedby={[`${id}-count`, problem ? `${id}-problem` : null].filter(Boolean).join(' ')}
            onChange={(event) => {
              setName(event.target.value)
              setFailure(null)
            }}
            onKeyDown={onNameKeyDown}
          />
          <span id={`${id}-count`} className={`v3-type-caption ${length > maxName ? 'v3-dash-problem' : 'v3-dash-muted'}`}>{length}/{maxName}</span>
        </div>
        {problem ? <p id={`${id}-problem`} role="alert" className="v3-dash-problem v3-type-caption">{problem}</p> : null}
        {alert}
      </div>
    </Dialog>
  )
}
