import { forwardRef, useLayoutEffect, useRef, useState } from 'react'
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

// The detail of one sub-agent (05-design-layout-t3 1): it takes the place of the strip AND the thread (both stay
// mounted, hidden). Read only: the actions of that sub-agent in order, with the chip of the thread, and nothing
// else. Follows the end while the reader is near it, like the thread, and offers "Novas ações ↓" otherwise.
//   entry      the reducer entry of the sub-agent      toolsById   the tools of the chat state
//   onBack()   "‹ Subagentes" and Esc inside the detail (Esc never reaches "Esc interrupts" of the panel)
//   ref        the heading, focused when the detail opens
const SubagentDetail = forwardRef(function SubagentDetail({ entry, toolsById, onBack }, headingRef) {
  const bodyRef = useRef(null)
  const stuckRef = useRef(true)
  const [hasNew, setHasNew] = useState(false)
  const now = useNow(entry.status === 'running')
  const tools = entry.items.map((id) => toolsById[id]).filter(Boolean)

  useLayoutEffect(() => {
    const element = bodyRef.current
    if (!element) return
    if (stuckRef.current) element.scrollTop = element.scrollHeight
    else setHasNew(true)
  }, [tools.length, entry.dropped])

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
        {tools.length === 0 ? (
          <p className="v3-chat-agent-detail__empty v3-type-body-sm">Esse subagente ainda não chamou nenhuma ferramenta.</p>
        ) : (
          tools.map((tool) => <ToolChip key={tool.id} tool={tool} />)
        )}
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
