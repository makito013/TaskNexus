import Dialog from '../../components/Dialog/Dialog.jsx'

const TITLE_ID = 'dlg-board-summary-title'

// "Board · resumo": read-only count of top-level cards per column, in the scope of the workspace filter. It opens
// from a quiet button of the Board tab (it used to sit on top of the tab and left no room for the board itself).
// `summary` is null when the board has no columns; `unavailable` is set when the cards could not be read.
// Mount it only while it is open.
export default function BoardSummary({ summary, scopeLabel, unavailable = false, onClose, returnFocusTo = null }) {
  const max = summary ? Math.max(1, ...summary.columns.map((column) => column.count), summary.other) : 1
  return (
    <Dialog open size="narrow" title="Board · resumo" titleId={TITLE_ID} onClose={onClose} returnFocusTo={returnFocusTo}>
      <div className="v3-board-summary">
        <span className="v3-type-caption v3-board-summary__scope">{scopeLabel}</span>

        {unavailable && <p className="v3-type-body-sm v3-board-summary__empty">Não consegui ler os cards agora.</p>}
        {!unavailable && !summary && <p className="v3-type-body-sm v3-board-summary__empty">O board ainda não tem colunas.</p>}
        {summary && (
          <div className="v3-board-summary__rows">
            {summary.columns.map((column) => (
              <BoardRow key={column.slug} label={column.label} count={column.count} max={max} />
            ))}
            {summary.other > 0 && <BoardRow label="Outras" count={summary.other} max={max} />}
          </div>
        )}
      </div>
    </Dialog>
  )
}

function BoardRow({ label, count, max }) {
  return (
    <div className="v3-board-summary__row">
      <span className="v3-board-summary__label v3-type-body-sm">{label}</span>
      <div className="v3-board-summary__bar" aria-hidden="true">
        <i style={{ width: `${Math.round((count / max) * 100)}%` }} />
      </div>
      <span className="v3-board-summary__value v3-type-mono">{count}</span>
    </div>
  )
}
