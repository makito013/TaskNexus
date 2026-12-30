import { forwardRef, useImperativeHandle, useLayoutEffect, useRef, useState } from 'react'
import { isAbandonedTool } from '../../../../utils/chatEvents.js'
import ToolChip from './bubbles/ToolChip.jsx'
import { subagentDescription, subagentStateText } from './chatLabels.js'
import { useNow } from './SubagentsPanel.jsx'

const STICK_DISTANCE_PX = 80

function BackIcon() {
  return (
    <svg viewBox="0 0 20 20" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
      <path d="M12 4.5L6.5 10l5.5 5.5" />
    </svg>
  )
}

// Only once its actions were read. An older log can count actions it does not hold under this sub-agent.
function emptyText(entry) {
  if (entry.usage?.tool_uses > 0) return 'As ações deste subagente não estão disponíveis.'
  return entry.status === 'running' ? 'Esse subagente ainda não chamou nenhuma ferramenta.' : 'Esse subagente não chamou nenhuma ferramenta.'
}

// The detail of one sub-agent (05-design-layout-t3 1): it takes the place of the strip AND the thread (both stay
// mounted, hidden). Read only: the actions of that sub-agent in order, with the chip of the thread, and nothing
// else. Follows the end while the reader is near it, like the thread, and offers "Novas ações ↓" otherwise.
//   interior   how the reading of its actions stands: undefined (not asked yet) | 'loading' | 'loaded' | 'error'. Until
//              it is 'loaded' the list may be incomplete, so nothing is said of an empty one (card 423)
//   onRetry()  "Tentar de novo" after an error
//   entry      the reducer entry of the sub-agent      toolsById   the tools of the chat state
//   onBack()   "‹ Subagentes" and Esc inside the detail (Esc never reaches "Esc interrupts" of the panel)
//   ref        the heading, focused when the detail opens
const SubagentDetail = forwardRef(function SubagentDetail({ entry, toolsById, interior, onRetry, onBack }, ref) {
  const headingRef = useRef(null)
  useImperativeHandle(ref, () => headingRef.current, [])
  const bodyRef = useRef(null)
  const stuckRef = useRef(true)
  const [hasNew, setHasNew] = useState(false)
  const now = useNow(entry.status === 'running')
  const loaded = interior === 'loaded'
  // A tool whose call was not read yet has no name to show; one left open by a sub-agent that is over never ends.
  const tools = entry.items
    .map((id) => toolsById[id])
    .filter((tool) => tool && (loaded || tool.name))
    .map((tool) => (loaded && isAbandonedTool(tool, entry.status) ? { ...tool, status: 'cancelled' } : tool))

  const shownInteriorRef = useRef(interior)
  useLayoutEffect(() => {
    const element = bodyRef.current
    if (!element) return
    const interiorArrived = shownInteriorRef.current !== interior
    shownInteriorRef.current = interior
    if (stuckRef.current) element.scrollTop = element.scrollHeight
    else if (!interiorArrived) setHasNew(true) // the past that was read is not a new action
  }, [tools.length, entry.dropped, interior])

  const onScroll = () => {
    const element = bodyRef.current
    stuckRef.current = element.scrollHeight - element.scrollTop - element.clientHeight <= STICK_DISTANCE_PX
    if (stuckRef.current) setHasNew(false)
  }

  const jumpToEnd = () => {
    const element = bodyRef.current
    stuckRef.current = true
    element.scrollTop = element.scrollHeight
    setHasNew(false)
  }

  // The button goes away with the error, and the focus would drop out of the detail (and Esc with it).
  const retry = () => {
    headingRef.current?.focus()
    onRetry()
  }

  const onKeyDown = (event) => {
    if (event.key !== 'Escape' || event.defaultPrevented) return
    event.preventDefault()
    event.stopPropagation()
    onBack()
  }

  return (
    <section className="v3-chat-agent-detail" aria-label={`Subagente ${subagentDescription(entry)}`} onKeyDown={onKeyDown}>
      <div className="v3-chat-agent-detail__head">
        <button type="button" className="v3-chat-agent-detail__back" onClick={onBack}>
          <BackIcon />
          <span>Subagentes</span>
        </button>
        <h2 ref={headingRef} className="v3-chat-agent-detail__title" tabIndex={-1} title={subagentDescription(entry)}>
          {subagentDescription(entry)}
        </h2>
        <span className={`v3-chat-agent-detail__state v3-chat-agents__state--${entry.status} v3-type-caption`}>
          {subagentStateText(entry, now)}
        </span>
      </div>
      <p className="v3-chat-agent-detail__note v3-type-caption">Somente leitura. Você não pode parar nem responder a este subagente.</p>
      <div ref={bodyRef} className="v3-chat-agent-detail__body" tabIndex={0} aria-label="Ações do subagente" onScroll={onScroll}>
        {interior === 'error' ? (
          <div className="v3-chat-agent-detail__error" role="alert">
            <p className="v3-chat-agent-detail__empty v3-type-body-sm">Não foi possível carregar as ações deste subagente.</p>
            <button type="button" className="v3-chat-link-button" onClick={retry}>Tentar de novo</button>
          </div>
        ) : null}
        {!loaded && interior !== 'error' ? (
          <p className="v3-chat-agent-detail__empty v3-type-body-sm" role="status" aria-busy="true">Carregando ações do subagente…</p>
        ) : null}
        {loaded && tools.length === 0 ? (
          <p className="v3-chat-agent-detail__empty v3-type-body-sm">{emptyText(entry)}</p>
        ) : null}
        {tools.map((tool) => <ToolChip key={tool.id} tool={tool} />)}
        {entry.dropped > 0 ? (
          <p className="v3-chat-agent-detail__more v3-type-caption">mais {entry.dropped} eventos não exibidos</p>
        ) : null}
      </div>
      {hasNew ? (
        <button type="button" className="v3-chat-jump" onClick={jumpToEnd}>Novas ações ↓</button>
      ) : null}
    </section>
  )
})

export default SubagentDetail
