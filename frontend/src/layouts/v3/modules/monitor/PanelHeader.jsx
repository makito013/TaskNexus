import Button from '../../components/Button/Button.jsx'
import ChainChip from './ChainChip.jsx'
import ActivityStateChip from './ActivityStateChip.jsx'

// The 44 px head of a panel of the grid: state, title (cut with an ellipsis, the whole text in `title`), the caption of
// its origin, "Abrir completo" (when there is a full screen to open) and "Soltar".
export default function PanelHeader({ id, row, title, caption, onOpenFull = null, onUnpin = null }) {
  return (
    <header className="v3-mon-panel__head">
      {row ? <ActivityStateChip row={row} /> : null}
      {row ? <ChainChip row={row} /> : null}
      <div className="v3-mon-panel__titles">
        <h3 id={id} className="v3-mon-panel__title v3-type-body-sm" title={title}>{title}</h3>
        {caption ? <p className="v3-mon-panel__caption v3-type-caption">{caption}</p> : null}
      </div>
      <div className="v3-mon-panel__actions">
        {onOpenFull ? <Button variant="text" size="sm" className="v3-mon-touch" onClick={onOpenFull}>Abrir completo</Button> : null}
        {onUnpin ? (
          <Button variant="text" size="sm" className="v3-mon-touch" aria-label={`Soltar ${title} da grade`} onClick={onUnpin}>
            Soltar
          </Button>
        ) : null}
      </div>
    </header>
  )
}
