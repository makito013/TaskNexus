import { useEffect, useRef, useState } from 'react'
import Button from '../../components/Button/Button.jsx'
import { useProjectsSessions } from '../../sessions/useProjectsSessions.js'
import { panelOf, rowKey } from '../monitor/activityModel.js'
import { useOpenActivity } from '../monitor/useActivity.js'
import { useDashboard } from './DashboardProvider.jsx'
import { dashboardText } from './dashboardText.js'
import { nextGridName } from './AddWidgetDialog.jsx'
import { isChatGrid } from './gridModel.js'

// The run of the address is in no grid: it can go to one while it is open, or be seen in "Execuções".
//   onAdded(): the run is in a grid now; onClose()
export default function MissingRunNotice({ runId, onAdded, onClose }) {
  const { layouts, addGrid, addPanels } = useDashboard()
  const { goTo } = useProjectsSessions()
  const { status, rows, openKeys, retry } = useOpenActivity()
  const [saving, setSaving] = useState(false)
  const [failed, setFailed] = useState(false)
  const textRef = useRef(null)
  useEffect(() => textRef.current?.focus(), [])

  const row = openKeys.includes(runId) ? rows.find((item) => rowKey(item) === runId) : null
  const grids = layouts.filter(isChatGrid)
  // gridId null: a new grid, for who has none.
  const add = async (gridId) => {
    if (saving) return
    setSaving(true)
    setFailed(false)
    const target = gridId ?? await addGrid(nextGridName(layouts), []).then((made) => (made.ok ? made.layout.id : null))
    const result = target ? await addPanels(target, [panelOf(row)]) : { ok: false }
    if (result.ok) onAdded()
    else {
      setSaving(false)
      setFailed(true)
    }
  }
  return (
    <section className="v3-dash-notice" aria-label={dashboardText.missingRunLabel}>
      <p ref={textRef} tabIndex={-1} className="v3-type-body-sm">{dashboardText.missingRun(row?.title)}</p>
      {status === 'failed' ? <p className="v3-dash-muted v3-type-caption">{dashboardText.missingRunFailed}</p> : null}
      {failed ? <p role="alert" className="v3-dash-problem v3-type-body-sm">{dashboardText.addFailed}</p> : null}
      <div className="v3-dash-notice__actions">
        {status === 'failed' ? <Button size="sm" onClick={() => { textRef.current?.focus(); retry() }}>{dashboardText.retry}</Button> : null}
        {row && grids.length === 0 ? (
          <Button size="sm" aria-disabled={saving || undefined} onClick={() => add(null)}>{dashboardText.addToNewGrid}</Button>
        ) : null}
        {row ? grids.map((layout) => (
          <Button key={layout.id} size="sm" aria-disabled={saving || undefined} onClick={() => add(layout.id)}>
            {dashboardText.addToGrid(layout.name)}
          </Button>
        )) : null}
        <Button size="sm" onClick={() => goTo(`/automations/runs?run=${encodeURIComponent(runId)}`)}>{dashboardText.seeInRuns}</Button>
        <Button size="sm" variant="text" onClick={onClose}>{dashboardText.close}</Button>
      </div>
    </section>
  )
}
