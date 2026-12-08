import { useEffect, useId, useRef, useState } from 'react'
import { useMediaQuery } from '../../../../hooks/useMediaQuery.js'
import Dialog from '../Dialog/Dialog.jsx'
import './ScopeCombobox.css'

// Select-only combobox (WAI-ARIA APG), with option groups and "action" options. No domain, no network, no
// storage and no announcements (they belong to the host).
//   groups   [{ id, label, kind: 'choice' | 'action', options: [{ value, text, accessibleName?, badge? }] }]
//   value    the selected choice, or null
//   onChange(value) for a choice, onAction(value) for an action
//   status   'ready' | 'loading' | 'unavailable' (the last two show `statusText` and do not open)
//   accent   'kan' | 'navi' | 'arti'
//   initialFocus marks the trigger as the element a dialog focuses first (data-autofocus)
//   inDialog the field of a form inside a dialog whose body scrolls: label above, full width, and the list opens in
//            the flow (it pushes the content down) instead of floating over it (C34; never fixed, never a portal)
// Arrows, Home, End and typing only move the active option; Enter, Space and a click confirm; Escape, Tab and
// losing the focus close without choosing. An action is never "selected" and never runs by moving over it.
// Below 768 px the list is a bottom sheet with a roving tabindex.
const SHEET_QUERY = '(max-width: 767px)'
const TYPEAHEAD_MS = 600

const fold = (text) => text.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase()

export default function ScopeCombobox({
  label,
  value,
  groups,
  onChange,
  onAction,
  status = 'ready',
  statusText = '',
  accent = 'kan',
  sheetTitle = label,
  triggerRef = null,
  describedBy,
  inDialog = false,
  initialFocus = false,
}) {
  const ids = useId()
  const labelId = `${ids}-label`
  const valueId = `${ids}-value`
  const listId = `${ids}-list`
  const ownRef = useRef(null)
  const trigger = triggerRef ?? ownRef
  const listRef = useRef(null)
  const typed = useRef({ text: '', at: 0 })
  const sheet = useMediaQuery(SHEET_QUERY)
  const [open, setOpen] = useState(false)
  const [activeIndex, setActiveIndex] = useState(0)

  const options = groups.flatMap((group) => group.options.map((option) => ({ ...option, kind: group.kind })))
  const ready = status === 'ready'
  const expanded = open && ready
  const selectedIndex = options.findIndex((option) => option.kind === 'choice' && option.value === value)
  const selected = options[selectedIndex] ?? null
  const active = Math.min(activeIndex, options.length - 1)
  const optionId = (index) => `${ids}-option-${index}`
  const shown = ready ? selected?.text ?? '' : statusText

  // The active option stays visible in a list that scrolls; in the sheet it also holds the focus.
  useEffect(() => {
    if (!expanded) return
    const node = listRef.current?.querySelector(`[data-index="${active}"]`)
    if (!node) return
    node.scrollIntoView?.({ block: 'nearest' })
    if (sheet) node.focus()
  }, [expanded, active, sheet])

  const openList = (index = Math.max(0, selectedIndex)) => {
    if (!ready) return
    setActiveIndex(index)
    setOpen(true)
  }
  const close = () => setOpen(false)
  const confirm = (index) => {
    const option = options[index]
    close()
    if (!option) return
    if (option.kind === 'action') onAction?.(option.value)
    else onChange?.(option.value)
  }

  // The option the typed letters point to, searched from the active one on. The same letter typed again and
  // again (APG) cycles through the options that start with it; different letters build a prefix.
  const matchTyped = (key, from) => {
    const now = Date.now()
    const text = now - typed.current.at > TYPEAHEAD_MS ? fold(key) : typed.current.text + fold(key)
    typed.current = { text, at: now }
    const cycling = [...text].every((char) => char === text[0])
    const prefix = cycling ? text[0] : text
    const start = cycling ? from + 1 : from
    for (let step = 0; step < options.length; step += 1) {
      const index = (start + step + options.length) % options.length
      if (fold(options[index].text).startsWith(prefix)) return index
    }
    return -1
  }
  const isTyping = (event) => event.key.length === 1 && event.key !== ' ' && !event.ctrlKey && !event.metaKey && !event.altKey

  const moveTarget = (key) => ({
    ArrowDown: Math.min(options.length - 1, active + 1),
    ArrowUp: Math.max(0, active - 1),
    Home: 0,
    End: options.length - 1,
  }[key])

  const handleTriggerKeyDown = (event) => {
    if (!ready) return
    if (!expanded) {
      if (['ArrowDown', 'ArrowUp', 'Enter', ' '].includes(event.key)) {
        event.preventDefault()
        openList()
      } else if (event.key === 'Home' || event.key === 'End') {
        event.preventDefault()
        openList(event.key === 'Home' ? 0 : options.length - 1)
      } else if (isTyping(event)) {
        const index = matchTyped(event.key, Math.max(0, selectedIndex))
        openList(index === -1 ? undefined : index)
      }
      return
    }
    if (event.key === 'Tab') {
      close()
    } else if (event.key === 'Escape') {
      // Inside a dialog, Escape closes only the list.
      event.preventDefault()
      event.stopPropagation()
      close()
    } else if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault()
      confirm(active)
    } else if (moveTarget(event.key) !== undefined) {
      event.preventDefault()
      setActiveIndex(moveTarget(event.key))
    } else if (isTyping(event)) {
      const index = matchTyped(event.key, active)
      if (index !== -1) setActiveIndex(index)
    }
  }

  const handleSheetKeyDown = (event) => {
    if (!event.target.matches('[role="option"]')) return
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault()
      confirm(active)
    } else if (moveTarget(event.key) !== undefined) {
      event.preventDefault()
      setActiveIndex(moveTarget(event.key))
    } else if (isTyping(event)) {
      const index = matchTyped(event.key, active)
      if (index !== -1) setActiveIndex(index)
    }
  }

  let position = -1
  const list = (
    <div
      ref={listRef}
      id={listId}
      role="listbox"
      aria-labelledby={labelId}
      className={sheet
        ? 'v3-scope-combobox__list'
        : `v3-scope-combobox__list v3-scope-combobox__list--${inDialog ? 'inflow' : 'popup'}`}
      // The trigger keeps the focus while the popup is being clicked.
      onMouseDown={sheet ? undefined : (event) => event.preventDefault()}
      onKeyDown={sheet ? handleSheetKeyDown : undefined}
    >
      {groups.map((group) => (
        <div key={group.id} role="group" aria-label={group.label} className="v3-scope-combobox__group">
          {group.options.map((option) => {
            position += 1
            const index = position
            const action = group.kind === 'action'
            const isSelected = !action && option.value === value
            return (
              <div
                key={option.value}
                id={optionId(index)}
                data-index={index}
                role="option"
                aria-selected={action ? undefined : isSelected}
                aria-label={option.accessibleName}
                tabIndex={sheet ? (index === active ? 0 : -1) : undefined}
                data-autofocus={sheet && index === active ? true : undefined}
                className={`v3-scope-combobox__option v3-type-body-sm${index === active ? ' v3-scope-combobox__option--active' : ''}`}
                onClick={() => confirm(index)}
              >
                {action && <span aria-hidden="true">+</span>}
                <span className="v3-scope-combobox__text">{option.text}</span>
                {option.badge && (
                  <span className="v3-scope-combobox__badge v3-type-caption">
                    <i className="v3-scope-combobox__dot" aria-hidden="true" />
                    {option.badge}
                  </span>
                )}
                {isSelected && <span className="v3-scope-combobox__check" aria-hidden="true">✓</span>}
              </div>
            )
          })}
        </div>
      ))}
    </div>
  )

  return (
    <div className={`v3-scope-combobox v3-scope-combobox--accent-${accent}${inDialog ? ' v3-scope-combobox--field' : ''}`}>
      <span id={labelId} className="v3-scope-combobox__label v3-type-label">{label}</span>
      <div className="v3-scope-combobox__anchor">
        <div
          ref={trigger}
          role="combobox"
          tabIndex={0}
          className="v3-scope-combobox__trigger v3-type-body-sm"
          aria-labelledby={`${labelId} ${valueId}`}
          aria-describedby={describedBy}
          aria-haspopup={sheet ? 'dialog' : 'listbox'}
          aria-expanded={expanded}
          aria-controls={expanded ? listId : undefined}
          aria-activedescendant={expanded && !sheet ? optionId(active) : undefined}
          aria-disabled={ready ? undefined : 'true'}
          data-autofocus={initialFocus ? '' : undefined}
          title={shown}
          onClick={() => (expanded ? close() : openList())}
          onKeyDown={handleTriggerKeyDown}
          onBlur={sheet ? undefined : close}
        >
          <span id={valueId} className="v3-scope-combobox__value">{shown}</span>
          <span aria-hidden="true">▾</span>
        </div>
        {expanded && !sheet && list}
      </div>
      {expanded && sheet && (
        <Dialog open size="sheet" title={sheetTitle} titleId={`${ids}-sheet-title`} onClose={close} returnFocusTo={trigger}>
          {list}
        </Dialog>
      )}
    </div>
  )
}
