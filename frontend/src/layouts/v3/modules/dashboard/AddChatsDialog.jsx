import { useEffect, useId, useRef, useState } from 'react'
import Button from '../../components/Button/Button.jsx'
import Dialog from '../../components/Dialog/Dialog.jsx'
import { useAnnounce } from '../../components/StatusAnnouncer/StatusAnnouncer.jsx'
import { useToast } from '../../components/Toast/toastContext.js'
import { resolveProjectName } from '../chat/useProjectName.js'
import { filterRows, originLabel, panelKey, panelOf, rowKey } from '../monitor/activityModel.js'
import { useOpenActivity } from '../monitor/useActivity.js'
import { useWorkspaceRegistry } from '../projects/useWorkspaceRegistry.js'
import { widgetMenuId } from './dashboardFocus.js'
import { useDashboard } from './DashboardProvider.jsx'
import { dashboardText } from './dashboardText.js'
import { overflowCount, pinOutcome, rowsByKeyOf } from './gridModel.js'

// "Adicionar chats": every open run, chat and terminal, searched by title or project, several at a time. Mounted only while open.
//   view: what the grid shows ({ panels, tray }), or null while it is not known
export default function AddChatsDialog({ layout, view, onClose }) {
  const { addPanels } = useDashboard()
  const announce = useAnnounce()
  const toast = useToast()
  const id = useId()
  const open = useOpenActivity()
  const registry = useWorkspaceRegistry()
  const [query, setQuery] = useState('')
  const [selected, setSelected] = useState(() => new Set())
  const [saving, setSaving] = useState(false)
  const [failed, setFailed] = useState(false)
  const openRef = useRef(true)

  // The grid may leave under the dialog, which then goes without close().
  useEffect(() => {
    openRef.current = true
    return () => { openRef.current = false }
  }, [])

  const rowsByKey = rowsByKeyOf(open.rows)
  const candidates = open.openKeys.map((key) => rowsByKey.get(key)).filter((row) => row && panelOf(row).kind)
  const folderOf = (row) => (row.project_ref ? resolveProjectName(row.project_ref, registry.index) : null)
  // By the title or by the project: "Pessoal" lists what the old monitor of that project did.
  const needle = query.trim().toLocaleLowerCase('pt-BR')
  const byTitle = new Set(filterRows(candidates, { query }))
  const shown = candidates.filter((row) => byTitle.has(row) || folderOf(row)?.toLocaleLowerCase('pt-BR').includes(needle))
  const present = new Set([...[...(layout.panels ?? []), ...(view?.panels ?? [])].map(panelKey), ...(view?.tray ?? [])])
  // A chat of a run that is in the grid is there already, as that run.
  const isThere = (row) => present.has(rowKey(row)) || present.has(row.refs?.run_id)
  const added = candidates.filter((row) => selected.has(rowKey(row)) && !isThere(row)).map(panelOf)
  const overflow = overflowCount(view?.panels ?? [], added, rowsByKey)

  const close = () => {
    openRef.current = false
    onClose()
  }
  const toggle = (key) => {
    setFailed(false)
    setSelected((current) => {
      const next = new Set(current)
      if (!next.delete(key)) next.add(key)
      return next
    })
  }
  const save = async () => {
    if (saving || added.length === 0) return
    setSaving(true)
    setFailed(false)
    const result = await addPanels(layout.id, added)
    if (result.ok) {
      const outcome = pinOutcome(added, result)
      const message = dashboardText.panelsAdded(added.length, outcome)
      // What was left out has to stay on screen; the rest is only said.
      if (outcome.gone) toast.push({ text: message })
      else announce(message)
      if (openRef.current) close()
    } else if (result.code === 'gone' || result.code === 'layout_not_found') {
      toast.push({ text: dashboardText.panelsUndoGone, kind: 'error' })
    } else if (!openRef.current) toast.push({ text: dashboardText.addFailed, kind: 'error' })
    else {
      setSaving(false)
      setFailed(true)
    }
  }

  // What the list says instead of rows. It lives in a region that is always there, so it is read out.
  let status = null
  if (open.status === 'loading') status = dashboardText.candidatesLoading
  else if (open.status === 'failed') status = dashboardText.candidatesFailed
  else if (candidates.length === 0) status = dashboardText.candidatesEmpty
  else if (shown.length === 0) status = dashboardText.candidatesNoMatch

  return (
    <Dialog
      open
      size="narrow"
      placement="top"
      titleId={`${id}-title`}
      title={dashboardText.addChats}
      onClose={close}
      returnFocusTo={() => document.getElementById(widgetMenuId(layout.id))}
      footer={(
        <>
          <Button onClick={close}>{dashboardText.cancel}</Button>
          <Button variant="primary" aria-disabled={saving || added.length === 0 || undefined} aria-busy={saving || undefined} onClick={save}>
            {saving ? dashboardText.adding : dashboardText.addSelected(added.length)}
          </Button>
        </>
      )}
    >
      <div className="v3-dash-name">
        <label htmlFor={`${id}-search`} className="v3-type-body-sm">{dashboardText.searchChats}</label>
        <input
          id={`${id}-search`}
          type="search"
          className="v3-dash-name__input v3-type-body-sm"
          data-autofocus=""
          value={query}
          autoComplete="off"
          onChange={(event) => setQuery(event.target.value)}
        />
        <p role="status" className="v3-dash-muted v3-type-body-sm v3-dash-picker__status">{status}</p>
        {open.status === 'failed' ? <Button onClick={open.retry}>{dashboardText.retry}</Button> : null}
        <ul className="v3-dash-picker">
          {shown.map((row) => {
            const key = rowKey(row)
            const there = isThere(row)
            return (
              <li key={key}>
                <label className="v3-dash-picker__item">
                  <input type="checkbox" checked={there || selected.has(key)} disabled={there} onChange={() => toggle(key)} />
                  <span className="v3-dash-picker__text">
                    <span className="v3-type-body-sm">{row.title}</span>
                    <span className="v3-dash-muted v3-type-caption">
                      {[originLabel(row), folderOf(row), there ? dashboardText.alreadyInGrid : null].filter(Boolean).join(' · ')}
                    </span>
                  </span>
                </label>
              </li>
            )
          })}
        </ul>
        <p role="status" className="v3-dash-muted v3-type-body-sm v3-dash-picker__status">
          {overflow > 0 ? dashboardText.goToTray(overflow) : null}
        </p>
        {failed ? <p role="alert" className="v3-dash-problem v3-type-body-sm">{dashboardText.addFailed}</p> : null}
      </div>
    </Dialog>
  )
}
