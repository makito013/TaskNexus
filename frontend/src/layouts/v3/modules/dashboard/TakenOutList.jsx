import { useId, useRef, useState } from 'react'
import Button from '../../components/Button/Button.jsx'
import { panelOf } from '../monitor/activityModel.js'
import { useOpenActivity } from '../monitor/useActivity.js'
import { useDashboard } from './DashboardProvider.jsx'
import { dashboardText } from './dashboardText.js'
import { rowsByKeyOf } from './gridModel.js'

// "Tirados desta grade (n)" of "Configurar": each one comes back at once, without "Salvar". A key with no row left is not
// listed.
export default function TakenOutList({ layout }) {
  const { addPanels } = useDashboard()
  const id = useId()
  const removed = layout.removed_keys ?? []
  const { rows } = useOpenActivity({ enabled: removed.length > 0 })
  const statusRef = useRef(null)
  const [done, setDone] = useState(null)
  const rowsByKey = rowsByKeyOf(rows)
  const listed = removed.map((key) => [key, rowsByKey.get(key)]).filter(([, row]) => row && panelOf(row).kind)
  const [failure, setFailure] = useState(null)

  const bringBack = async (row) => {
    setFailure(null)
    setDone(null)
    const result = await addPanels(layout.id, [panelOf(row)])
    if (!result.ok) {
      setFailure(dashboardText.panelsUndoFailed([row]))
      return
    }
    setDone(dashboardText.broughtBack(row.title))
    // The button leaves with its row, and the last one takes the list with it.
    statusRef.current?.focus()
  }

  return (
    <>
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
