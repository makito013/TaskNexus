import { useLayoutEffect, useRef } from 'react'
import { isPlainEscape } from '../../../../utils/plainEscape.js'
import { useFocusHandover, useNotices } from './NoticesContext.jsx'
import './NoticesButton.css'

// How the assistant finds the button: the shell draws one at a time (the rail's, or the chat header's on a phone).
export const NOTICES_BUTTON_SELECTOR = '[data-notices-button]'

// "Avisos": opens and closes the list of the assistant that was turned off. It does not exist while it is on.
//   labelled: the word under the icon (the rail); without it, the icon alone (the header of the chat)
export default function NoticesButton({ labelled = false }) {
  const notices = useNotices()
  return notices ? <Button labelled={labelled} {...notices} /> : null
}

function Button({ labelled, count, open, toggle, onGone }) {
  const buttonRef = useRef(null)
  useFocusHandover(buttonRef)
  useLayoutEffect(() => onGone, [onGone])

  // Here and not in the assistant: in the header of the chat an Escape left alone interrupts the turn.
  const handleKeyDown = (event) => {
    if (!open || !isPlainEscape(event)) return
    event.preventDefault()
    toggle(event.currentTarget)
  }

  return (
    <button
      ref={buttonRef}
      type="button"
      className={`v3-notices-button${labelled ? ' v3-notices-button--labelled' : ''}`}
      aria-label={`Avisos, ${count} novos`}
      aria-haspopup="dialog"
      aria-expanded={open}
      data-notices-button=""
      onClick={(event) => toggle(event.currentTarget)}
      onKeyDown={handleKeyDown}
    >
      <span className="v3-notices-button__icon">
        <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
          <path d="M6 9a6 6 0 0 1 12 0c0 6 2.5 7.5 2.5 7.5h-17S6 15 6 9z" />
          <path d="M10 20a2.2 2.2 0 0 0 4 0" />
        </svg>
        {count > 0 && <span className="v3-notices-button__badge" aria-hidden="true">{count}</span>}
      </span>
      {labelled && <span aria-hidden="true">Avisos</span>}
    </button>
  )
}
