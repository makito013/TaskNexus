import Button from '../../components/Button/Button.jsx'
import { DialogIcon } from '../../components/Dialog/Dialog.jsx'

const WARN_KINDS = new Set(['deleted_elsewhere', 'other_deleted_elsewhere', 'delete_conflict'])

// What the grids say that is not a sentence for the status region: the notice of the hook and the undo strip of a
// deleted grid. Both stay until dismissed (no timer: a keyboard or screen-reader user must not lose the window), neither
// animates. The words come from useMonitorLayout (GRID_NOTICE, gridText); the spoken form goes through `announce` in
// the screen, so nothing here is a live region except the alert of a failed write.
//   notice: null | { id, kind, text }; undo: null | { layout, refusal }
function Notice({ notice, onDismiss, onRetry }) {
  if (notice.kind === 'write_failed') {
    return (
      <div className="v3-mon-gnotice v3-mon-gnotice--warn" role="alert">
        <DialogIcon name="alert" />
        <p className="v3-mon-gnotice__text v3-type-body-sm">{notice.text}</p>
        <Button variant="text" size="sm" className="v3-mon-touch" onClick={onRetry}>Tentar de novo</Button>
        <Button variant="text" size="sm" className="v3-mon-touch" onClick={onDismiss}>Dispensar</Button>
      </div>
    )
  }
  const warn = WARN_KINDS.has(notice.kind)
  return (
    <div className={`v3-mon-gnotice${warn ? ' v3-mon-gnotice--warn' : ''}`} role="note">
      {warn ? <DialogIcon name="alert" /> : null}
      <p className="v3-mon-gnotice__text v3-type-body-sm">{notice.text}</p>
      <Button variant="text" size="sm" className="v3-mon-touch" onClick={onDismiss}>Dispensar</Button>
    </div>
  )
}

function UndoStrip({ undo, onUndo, onDismiss }) {
  return (
    <div className="v3-mon-gnotice v3-mon-gundo" role="group" aria-label="Grade excluída">
      <p className="v3-mon-gnotice__text v3-type-body-sm">Grade “{undo.layout.name}” excluída.</p>
      <Button variant="text" size="sm" className="v3-mon-touch" onClick={onUndo}>Desfazer</Button>
      <Button variant="text" size="sm" className="v3-mon-touch" onClick={onDismiss}>Dispensar</Button>
      {undo.refusal ? <p className="v3-mon-gnotice__refusal v3-type-caption">{undo.refusal.text}</p> : null}
    </div>
  )
}

export default function GridNotice({ notice, undo, onDismissNotice, onRetry, onUndo, onDismissUndo }) {
  if (!notice && !undo) return null
  return (
    <div className="v3-mon-gnotices">
      {notice ? <Notice notice={notice} onDismiss={onDismissNotice} onRetry={onRetry} /> : null}
      {undo ? <UndoStrip undo={undo} onUndo={onUndo} onDismiss={onDismissUndo} /> : null}
    </div>
  )
}
