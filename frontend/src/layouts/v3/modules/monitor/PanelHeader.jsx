import Button from '../../components/Button/Button.jsx'
import ChainChip from './ChainChip.jsx'
import ActivityStateChip from './ActivityStateChip.jsx'

// The 44 px head of a panel of the grid: state, title (cut with an ellipsis, the whole text in `title`), the caption of
// its origin (`chip` stands in for the state of a panel without a row), "Abrir completo" (when there is a full screen to open) and "Soltar".
// The title takes the focus by script only (`titleRef`): it is where the focus goes when the waiting block leaves.
export default function PanelHeader({ id, titleRef = null, row, title, caption, chip = null, onOpenFull = null, onUnpin = null }) {
  return (
    <header className="v3-mon-panel__head">
      {row ? <ActivityStateChip row={row} /> : chip}
      {row ? <ChainChip row={row} /> : null}
      <div className="v3-mon-panel__titles">
        <h3 ref={titleRef} id={id} tabIndex={-1} className="v3-mon-panel__title v3-type-body-sm" title={title}>{title}</h3>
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
