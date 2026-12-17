import Button from '../../components/Button/Button.jsx'

// The actions on the active grid, always in view (never in a menu): rename, move one place, delete. A button that cannot
// act now is aria-disabled, not disabled, so the keyboard focus does not vanish when a grid reaches an end of the row.
//   active: the active grid; layouts: the whole list; busy: a write of this device is in flight
//   onRename(), onMove('earlier' | 'later'), onDelete(); "Renomear" carries data-grid-rename: where the dialog hands the focus back
export default function GridManageBar({ active, layouts, busy, onRename, onMove, onDelete }) {
  const index = layouts.findIndex((grid) => grid.id === active.id)
  const first = index <= 0
  const last = index < 0 || index === layouts.length - 1
  const only = layouts.length <= 1

  const act = (blocked, action) => () => {
    if (!blocked) action()
  }
  const flag = (blocked) => (blocked ? 'true' : undefined)

  return (
    <div className="v3-mon-gmanage" role="group" aria-label="Gerenciar a grade ativa">
      <span className="v3-mon-gmanage__label v3-type-caption v3-mon-muted">Grade ativa:</span>
      <Button variant="text" size="sm" className="v3-mon-touch" data-grid-rename="" aria-label={`Renomear a grade “${active.name}”`} onClick={onRename}>
        Renomear
      </Button>
      <Button
        variant="text"
        size="sm"
        className="v3-mon-touch"
        aria-label={`Mover “${active.name}” para a esquerda`}
        aria-disabled={flag(first || busy)}
        onClick={act(first || busy, () => onMove('earlier'))}
      >
        ◀ Mover
      </Button>
      <Button
        variant="text"
        size="sm"
        className="v3-mon-touch"
        aria-label={`Mover “${active.name}” para a direita`}
        aria-disabled={flag(last || busy)}
        onClick={act(last || busy, () => onMove('later'))}
      >
        Mover ▶
      </Button>
      <Button
        variant="text"
        size="sm"
        className="v3-mon-touch"
        aria-label={`Excluir a grade “${active.name}”`}
        aria-disabled={flag(only || busy)}
        aria-describedby={only ? 'v3-mon-glast' : undefined}
        onClick={act(only || busy, onDelete)}
      >
        Excluir
      </Button>
    </div>
  )
}
