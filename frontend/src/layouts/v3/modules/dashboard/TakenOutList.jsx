import { useEffect, useId, useRef, useState } from 'react'
import Button from '../../components/Button/Button.jsx'
import { useToast } from '../../components/Toast/toastContext.js'
import { panelOf } from '../monitor/activityModel.js'
import { useOpenActivity } from '../monitor/useActivity.js'
import { useDashboard } from './DashboardProvider.jsx'
import { dashboardText } from './dashboardText.js'
import { pinOutcome, rowsByKeyOf } from './gridModel.js'

// "Tirados desta grade (n)" of "Configurar": each one comes back at once, without "Salvar". A key with no row left is not
// listed.
export default function TakenOutList({ layout }) {
  const { addPanels } = useDashboard()
  const id = useId()
  const removed = layout.removed_keys ?? []
  const { status, rows, retry } = useOpenActivity({ enabled: removed.length > 0 })
  const toast = useToast()
  const openRef = useRef(true)
  useEffect(() => {
    openRef.current = true
    return () => { openRef.current = false }
  }, [])
  const statusRef = useRef(null)
  const [done, setDone] = useState(null)
  const rowsByKey = rowsByKeyOf(rows)
  const listed = removed.map((key) => [key, rowsByKey.get(key)]).filter(([, row]) => row && panelOf(row).kind)
  const [failure, setFailure] = useState(null)

  const bringBack = async (row) => {
    setFailure(null)
    setDone(null)
    const panel = panelOf(row)
    const result = await addPanels(layout.id, [panel])
    if (!result.ok) {
      const gridGone = result.code === 'gone' || result.code === 'layout_not_found'
      const text = gridGone ? dashboardText.panelsUndoGone : dashboardText.panelsUndoFailed([row])
      // Closed, or about to with its grid: only a toast is still read.
      if (gridGone || !openRef.current) toast.push({ text, kind: 'error' })
      else setFailure(text)
      return
    }
    const outcome = pinOutcome([panel], result)
    const back = outcome.waiting || outcome.gone ? dashboardText.panelsBack([row], outcome) : dashboardText.broughtBack(row.title)
    if (!openRef.current) {
      toast.push({ text: back })
      return
    }
    setDone(back)
    // The button leaves with its row, and the last one takes the list with it.
    statusRef.current?.focus()
  }

  return (
    <>
      {removed.length > 0 && status === 'failed' ? (
        <div className="v3-dash-name">
          <p role="alert" className="v3-dash-problem v3-type-body-sm">{dashboardText.takenOutFailed}</p>
          <Button size="sm" onClick={retry}>{dashboardText.retry}</Button>
        </div>
      ) : null}
      {listed.length > 0 ? (
        <section aria-labelledby={`${id}-title`}>
          <h3 id={`${id}-title`} className="v3-dash-picker__title v3-type-body-sm">
            {dashboardText.takenOut(listed.length)}
          </h3>
          <ul className="v3-dash-picker">
            {listed.map(([key, row]) => (
              <li key={key} className="v3-dash-picker__item">
                <span className="v3-dash-picker__text v3-type-body-sm">{row.title}</span>
                <Button size="sm" aria-label={dashboardText.bringBackLabel(row.title)} onClick={() => bringBack(row)}>
                  {dashboardText.bringBack}
                </Button>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
      {/* Inside the dialog: what is behind a modal is not read. */}
      <p ref={statusRef} role="status" tabIndex={-1} className="v3-dash-muted v3-type-body-sm v3-dash-picker__status">{done}</p>
      {failure ? <p role="alert" className="v3-dash-problem v3-type-body-sm">{failure}</p> : null}
    </>
  )
}
