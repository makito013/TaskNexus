import { useEffect, useRef, useState } from 'react'
import { MAX_TERMINAL_PANELS, agentLabel, countTerminals, originLabel, panelKey } from './activityModel.js'
import ChatPanel from './ChatPanel.jsx'
import PanelsPerRowControl from './PanelsPerRowControl.jsx'
import TerminalPanel from './TerminalPanel.jsx'

export const MIN_PANEL_WIDTH = 300

// The columns the grid really draws: the chosen amount, unless the width does not hold that many 300 px panels. An
// unmeasured width (0) keeps the choice.
export function effectiveColumns(chosen, width) {
  if (!width) return chosen
  return Math.max(1, Math.min(chosen, Math.floor(width / MIN_PANEL_WIDTH)))
}

function useWidth(ref) {
  const [width, setWidth] = useState(0)
  useEffect(() => {
    const element = ref.current
    if (!element) return undefined
    setWidth(element.clientWidth)
    if (typeof ResizeObserver === 'undefined') return undefined
    const observer = new ResizeObserver(() => setWidth(element.clientWidth))
    observer.observe(element)
    return () => observer.disconnect()
  }, [ref])
  return width
}

const domId = (key) => `v3-mon-panel-${String(key).replace(/[^A-Za-z0-9_-]/g, '_')}`

// The live grid: the pinned panels in the order they were pinned, as many per row as this device chose (and the width
// holds). A `<ul>` of `<li><article>`; no panel animates its size.
//   panels: the pinned ones; rowsByKey: the rows of the activity by rowKey (a pinned item may have left the queue)
export default function LiveGrid({ panels, rowsByKey, panelsPerRow, onPanelsPerRowChange, onUnpin, onOpenChat, onSeeDenied, waiting = null }) {
  const gridRef = useRef(null)
  const width = useWidth(gridRef)
  const columns = effectiveColumns(panelsPerRow, width)
  const terminals = countTerminals(panels)

  return (
    <section className="v3-mon-grid" aria-labelledby="v3-mon-grid-title">
      <div className="v3-mon-grid__head">
        <h2 id="v3-mon-grid-title" className="v3-type-title-sm">Grade ao vivo</h2>
        <PanelsPerRowControl value={panelsPerRow} onChange={onPanelsPerRowChange} />
      </div>
      <p className="v3-mon-grid__info v3-type-caption">
        {panels.length} {panels.length === 1 ? 'fixado' : 'fixados'} · {terminals} {terminals === 1 ? 'terminal' : 'terminais'} (máx. {MAX_TERMINAL_PANELS})
        {columns < panelsPerRow ? <span> · Cabem {columns} por linha nesta largura.</span> : null}
      </p>
      <div ref={gridRef} className="v3-mon-grid__area">
        {panels.length === 0 ? (
          <div className="v3-mon-grid__empty">
            <p className="v3-type-body-sm"><b>Nenhum painel fixado.</b></p>
            <p className="v3-type-caption v3-mon-muted">Marque linhas na fila e toque em Fixar.</p>
          </div>
        ) : (
          <ul className="v3-mon-grid__list" style={{ gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))` }} data-columns={columns}>
            {panels.map((panel) => {
              const key = panelKey(panel)
              const row = rowsByKey.get(key) ?? null
              const title = row?.title ?? 'Item fora da fila'
              const caption = row ? [originLabel(row), agentLabel(row.agent_kind)].filter(Boolean).join(' · ') : null
              const id = domId(key)
              const unpin = () => onUnpin(key)
              return (
                <li key={key} className="v3-mon-grid__item">
                  {panel.kind === 'terminal' ? (
                    <TerminalPanel
                      panelId={id}
                      row={row}
                      title={title}
                      caption={caption}
                      attemptId={row?.refs?.attempt_id ?? null}
                      waiting={waiting}
                      agentName={agentLabel(row?.agent_kind) || 'terminal'}
                      onUnpin={unpin}
                    />
                  ) : (
                    <ChatPanel
                      panelId={id}
                      row={row}
                      title={title}
                      caption={caption}
                      sessionKey={row?.refs?.chat_session_key ?? panel.ref?.chat_session_key ?? null}
                      waiting={waiting}
                      onUnpin={unpin}
                      onOpenFull={() => onOpenChat(row?.refs?.chat_session_key ?? panel.ref?.chat_session_key)}
                      onSeeDenied={row?.refs?.run_id ? () => onSeeDenied(row.refs.run_id) : null}
                    />
                  )}
                </li>
              )
            })}
          </ul>
        )}
      </div>
    </section>
  )
}
