import { useEffect, useId, useRef, useState } from 'react'
import Chip from '../../components/Chip/Chip.jsx'
import { IdScopeProvider, idToken, scopedId } from '../../idScope.js'
import { agentLabel, panelKey, rowCaption } from './activityModel.js'
import ChatPanel from './ChatPanel.jsx'
import PanelHeader from './PanelHeader.jsx'
import TerminalPanel from './TerminalPanel.jsx'
import { slotOf } from './useTerminalGate.js'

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

const domId = (key) => `v3-mon-panel-${idToken(key)}`

// A pinned item the queue no longer lists (it left the 48 h window): nothing connects, nothing is deleted on its own, the
// person decides with "Tirar".
export function DeadPanel({ panelId, title, onUnpin, hint }) {
  return (
    <article className="v3-mon-panel v3-mon-panel--dead" aria-labelledby={`${panelId}-title`}>
      <PanelHeader id={`${panelId}-title`} row={null} title={title} caption={null} chip={<Chip tone="neutral">Sem atividade</Chip>} onUnpin={onUnpin} />
      <div className="v3-mon-panel__body">
        <p className="v3-mon-panel__empty v3-type-body-sm">Este item não tem atividade nas últimas 48 horas. {hint}</p>
      </div>
    </article>
  )
}

// The live panels of one grid of the Dashboard, as many per row as this device chose (and the width holds). A `<ul>` of
// `<li><article>`; no panel animates its size. The frame around it names the grid and holds its actions.
//   gridId, name: the grid; panels: what it shows, in order; rowsByKey: the rows of the activity by rowKey
//   gate: the useTerminalGate of the screen, the same for every grid: desktop and tablet connect every terminal, the phone
//   connects ONE on the whole page, by touch
//   renderPanel(panel, row, { panelId, title, caption, onUnpin }): the host's own panel, or null for the default one. A
//   panel without a row is always the host's
//
// The ids carry a scope of this copy: two grids may show the same conversation.
// The chain down to each panel is the same element at every width, so crossing 767/768 never remounts a terminal (C142).
export default function LiveGrid({
  gridId, name, panels, rowsByKey, panelsPerRow, phone = false, gate, waiting = null, onUnpin, onOpenChat, onSeeDenied, renderPanel,
}) {
  const scope = idToken(useId())
  const gridRef = useRef(null)
  const width = useWidth(gridRef)
  const columns = effectiveColumns(phone ? 1 : panelsPerRow, width)
  return (
    <IdScopeProvider value={scope}>
      <section className={`v3-mon-grid${phone ? ' v3-mon-grid--phone' : ''}`} aria-label={name}>
        <div ref={gridRef} className="v3-mon-grid__area">
          {panels.length === 0 ? null : (
            <ul className="v3-mon-grid__list" style={{ gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))` }} data-columns={columns}>
              {panels.map((panel) => {
                const key = panelKey(panel)
                const row = rowsByKey.get(key) ?? null
                const title = row?.title ?? 'Item sem atividade recente'
                const caption = row ? rowCaption(row) : null
                const id = scopedId(scope, domId(key))
                const slot = slotOf(gridId, key)
                const unpin = () => onUnpin(key)
                let content = renderPanel?.(panel, row, { panelId: id, title, caption, onUnpin: unpin }) ?? null
                if (content) {
                  // the host's own panel
                } else if (panel.kind === 'terminal') {
                  content = (
                    <TerminalPanel
                      panelId={id}
                      row={row}
                      title={title}
                      caption={caption}
                      attemptId={row?.refs?.attempt_id ?? null}
                      waiting={waiting}
                      agentName={agentLabel(row?.agent_kind) || 'terminal'}
                      onUnpin={unpin}
                      connect={gate.isOpen(slot)}
                      onConnect={() => gate.connect(slot)}
                      onVisibleChange={(visible) => gate.onVisibleChange(slot, visible)}
                      onReadingChange={(reading) => gate.onReadingChange(slot, reading)}
                    />
                  )
                } else {
                  content = (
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
                  )
                }
                return <li key={slot} className="v3-mon-grid__item" data-panel-key={key}>{content}</li>
              })}
            </ul>
          )}
        </div>
      </section>
    </IdScopeProvider>
  )
}
