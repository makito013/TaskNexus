import { useEffect, useId, useRef, useState } from 'react'
import Button from '../../components/Button/Button.jsx'
import Dialog from '../../components/Dialog/Dialog.jsx'
import { useToast } from '../../components/Toast/toastContext.js'
import { useDashboard } from './DashboardProvider.jsx'
import { dashboardText } from './dashboardText.js'
import { GRID_ORIGINS, NameField, OriginFields, nameProblem } from './GridFields.jsx'
import TakenOutList from './TakenOutList.jsx'

const originsOf = (layout) => GRID_ORIGINS.filter((origin) => layout.auto?.origins?.[origin] !== undefined)

// What the PATCH sends: only what changed. `auto` keeps the folders of the projects origin; null when no origin is on
// (the server keeps the date of an origin that stays on).
//   opened: the grid as the dialog showed it, so a field nobody touched never undoes an edit of another device
export function gridChanges(opened, layout, name, origins) {
  const changes = {}
  if (name.trim() !== opened.name) changes.name = name.trim()
  if (originsOf(opened).join() !== origins.join()) {
    changes.auto = origins.length > 0 ? { origins, workspace_keys: layout.auto?.workspace_keys ?? null } : null
  }
  return changes
}

// "Configurar" of a chat grid. Mounted only while open.
export default function GridConfigDialog({ layout, onClose }) {
  const { configure, limits } = useDashboard()
  const toast = useToast()
  const id = useId()
  const [opened] = useState(layout)
  const [name, setName] = useState(opened.name)
  const [origins, setOrigins] = useState(() => originsOf(opened))
  const [problem, setProblem] = useState(null)
  const [failure, setFailure] = useState(null)
  const [saving, setSaving] = useState(false)
  const openRef = useRef(false)
  const inputRef = useRef(null)

  useEffect(() => {
    openRef.current = true
    return () => { openRef.current = false }
  }, [])

  const save = async () => {
    if (saving) return
    const invalid = nameProblem(name, limits.max_name_length)
    setProblem(invalid)
    if (invalid) {
      inputRef.current?.focus()
      return
    }
    const changes = gridChanges(opened, layout, name, origins)
    if (Object.keys(changes).length === 0) {
      onClose()
      return
    }
    setSaving(true)
    setFailure(null)
    const result = await configure(layout.id, changes)
    if (result.ok) {
      if (openRef.current) onClose()
      return
    }
    if (!openRef.current) {
      toast.push({ text: dashboardText.saveFailed, kind: 'error' })
      return
    }
    setSaving(false)
    if (result.code === 'layout_name_invalid') setProblem(dashboardText.nameRefused(limits.max_name_length))
    else setFailure(dashboardText.saveFailed)
  }

  return (
    <Dialog
      open
      size="narrow"
      placement="top"
      titleId={`${id}-title`}
      title={dashboardText.configureTitle}
      onClose={onClose}
      footer={(
        <>
          <Button onClick={onClose}>{dashboardText.cancel}</Button>
          <Button variant="primary" aria-disabled={saving || undefined} aria-busy={saving || undefined} onClick={save}>
            {saving ? dashboardText.saving : dashboardText.save}
          </Button>
        </>
      )}
    >
      <div className="v3-dash-name">
        <NameField
          inputRef={inputRef}
          value={name}
          max={limits.max_name_length}
          problem={problem}
          onChange={(value) => {
            setName(value)
            setProblem(null)
            setFailure(null)
          }}
          onSubmit={save}
        />
        <OriginFields origins={origins} onChange={setOrigins} />
        <TakenOutList layout={layout} />
        {failure ? <p role="alert" className="v3-dash-problem v3-type-body-sm">{failure}</p> : null}
      </div>
    </Dialog>
  )
}
