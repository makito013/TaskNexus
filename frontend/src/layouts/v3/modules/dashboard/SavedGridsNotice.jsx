import { useEffect, useId, useRef, useState } from 'react'
import Button from '../../components/Button/Button.jsx'
import { useAnnounce } from '../../components/StatusAnnouncer/StatusAnnouncer.jsx'
import { useDashboard } from './DashboardProvider.jsx'
import { dashboardText } from './dashboardText.js'

// The grids saved in the monitors the Dashboard replaced: brought here or thrown away, once the person says so. Absent
// when there is none. What does not fit stays offered.
//   onDone(): the notice leaves by an action of the person, and with it the button that had the focus
export default function SavedGridsNotice({ onDone }) {
  const { layouts, limits, savedGrids, importSavedGrids, discardSavedGrids } = useDashboard()
  const announce = useAnnounce()
  const [grids, setGrids] = useState([])
  const [asking, setAsking] = useState(false)
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState(null)
  const questionRef = useRef(null)
  const discardId = useId()

  useEffect(() => {
    let current = true
    void savedGrids().then((found) => {
      if (current && found) setGrids(found)
    })
    return () => { current = false }
  }, [savedGrids])
  // The buttons change places with the question: the focus follows.
  const askedRef = useRef(false)
  useEffect(() => {
    if (asking) questionRef.current?.focus()
    else if (askedRef.current) document.getElementById(discardId)?.focus()
    askedRef.current = asking
  }, [asking, discardId])

  if (grids.length === 0) return null
  const room = Math.max(0, limits.max_layouts - layouts.length)

  const run = async (write, failure, said) => {
    if (busy) return
    setBusy(true)
    setProblem(null)
    const result = await write(grids)
    // Without an answer the write may have arrived: what is still saved is read again.
    const left = result.ok ? result.grids : await savedGrids()
    setBusy(false)
    if (left) setGrids(left)
    const gone = grids.length - (left ?? grids).length
    if (!result.ok && gone === 0) {
      setProblem(failure)
      return
    }
    setAsking(false)
    announce(said(gone, left ?? []))
    if (left?.length === 0) onDone()
  }
  const bring = () => run((seen) => importSavedGrids(seen.map((grid) => grid.id)), dashboardText.savedBringFailed, (gone, left) => dashboardText.savedBrought(gone, left.length))
  const discard = () => run(discardSavedGrids, dashboardText.savedDiscardFailed, (_gone, left) => dashboardText.savedDiscarded(left.length))

  return (
    <section className="v3-dash-notice" aria-label={dashboardText.savedLabel}>
      <p className="v3-type-body-sm">{dashboardText.savedFound(grids.length)}</p>
      <ul className="v3-dash-notice__names v3-type-caption">
        {grids.map((grid) => (
          <li key={grid.id}>{dashboardText.savedName(grid)}</li>
        ))}
      </ul>
      {room < grids.length ? <p className="v3-dash-muted v3-type-caption">{dashboardText.savedRoom(room, limits.max_layouts)}</p> : null}
      {problem ? <p role="alert" className="v3-dash-problem v3-type-body-sm">{problem}</p> : null}
      {asking ? <p ref={questionRef} tabIndex={-1} className="v3-type-body-sm">{dashboardText.savedDiscardQuestion(grids.length)}</p> : null}
      <div className="v3-dash-notice__actions">
        {asking ? (
          <>
            <Button size="sm" aria-disabled={busy || undefined} onClick={discard}>{dashboardText.savedDiscard}</Button>
            <Button size="sm" aria-disabled={busy || undefined} onClick={() => (busy ? null : setAsking(false))}>{dashboardText.cancel}</Button>
          </>
        ) : (
          <Button size="sm" variant="primary" aria-disabled={busy || room === 0 || undefined} aria-busy={busy || undefined} onClick={() => (room > 0 ? bring() : null)}>
            {dashboardText.savedBring}
          </Button>
        )}
        {asking ? null : <Button id={discardId} size="sm" onClick={() => setAsking(true)}>{dashboardText.savedDiscard}</Button>}
      </div>
    </section>
  )
}
