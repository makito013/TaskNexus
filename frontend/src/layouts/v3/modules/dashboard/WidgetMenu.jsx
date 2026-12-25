import { useEffect, useId, useRef, useState } from 'react'
import { widgetMenuId } from './dashboardFocus.js'
import { dashboardText } from './dashboardText.js'

const ITEM_SELECTOR = '[role="menuitem"]'

// The "⋯" menu of a widget. The popup is absolute, over the head of the widget. "Mover" at the edge of the list stays
// reachable and does nothing.
export default function WidgetMenu({ layout, isFirst, isLast, onMove, onRemove, onConfigure = null, onAddChats = null }) {
  const [open, setOpen] = useState(false)
  const wrapperRef = useRef(null)
  const buttonRef = useRef(null)
  const menuRef = useRef(null)
  const popupId = useId()
  const label = dashboardText.menuLabel(layout.name)

  useEffect(() => {
    if (!open) return undefined
    menuRef.current?.querySelector(ITEM_SELECTOR)?.focus()
    // Capture phase: another control may stop the press from bubbling up to the document.
    const onPress = (event) => {
      if (!wrapperRef.current?.contains(event.target)) setOpen(false)
    }
    document.addEventListener('mousedown', onPress, true)
    document.addEventListener('touchstart', onPress, true)
    return () => {
      document.removeEventListener('mousedown', onPress, true)
      document.removeEventListener('touchstart', onPress, true)
    }
  }, [open])

  const close = () => {
    setOpen(false)
    buttonRef.current?.focus()
  }

  const onMenuKeyDown = (event) => {
    const entries = [...menuRef.current.querySelectorAll(ITEM_SELECTOR)]
    const index = entries.indexOf(document.activeElement)
    let target = null
    if (event.key === 'ArrowDown') target = entries[(index + 1) % entries.length]
    else if (event.key === 'ArrowUp') target = entries[(index - 1 + entries.length) % entries.length]
    else if (event.key === 'Home') target = entries[0]
    else if (event.key === 'End') target = entries[entries.length - 1]
    else if (event.key === 'Escape') {
      event.preventDefault()
      event.stopPropagation()
      close()
      return
    } else if (event.key === 'Tab') {
      setOpen(false)
      return
    }
    if (target) {
      event.preventDefault()
      target.focus()
    }
  }

  const item = (text, action, unavailable = false) => (
    <button
      type="button"
      role="menuitem"
      className="v3-dash-menu__item"
      aria-disabled={unavailable || undefined}
      onClick={unavailable ? undefined : () => {
        close()
        action()
      }}
    >
      {text}
    </button>
  )

  return (
    <div ref={wrapperRef} className="v3-dash-menu">
      <button
        ref={buttonRef}
        id={widgetMenuId(layout.id)}
        type="button"
        className="v3-dash-menu__button"
        aria-label={label}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? popupId : undefined}
        onClick={() => setOpen((current) => !current)}
      >
        <svg viewBox="0 0 20 20" width="20" height="20" aria-hidden="true" focusable="false">
          <circle cx="4.5" cy="10" r="1.5" fill="currentColor" />
          <circle cx="10" cy="10" r="1.5" fill="currentColor" />
          <circle cx="15.5" cy="10" r="1.5" fill="currentColor" />
        </svg>
      </button>
      {open && (
        <div id={popupId} ref={menuRef} role="menu" aria-label={label} className="v3-dash-menu__popup" onKeyDown={onMenuKeyDown}>
          {onAddChats ? item(dashboardText.addChats, onAddChats) : null}
          {onConfigure ? item(dashboardText.configure, onConfigure) : null}
          {item(dashboardText.moveUp, () => onMove(layout.id, 'earlier'), isFirst)}
          {item(dashboardText.moveDown, () => onMove(layout.id, 'later'), isLast)}
          {item(dashboardText.take, () => onRemove(layout.id))}
        </div>
      )}
    </div>
  )
}
