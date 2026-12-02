import { forwardRef, useEffect, useId, useRef, useState } from 'react'
import Dialog from '../../components/Dialog/Dialog.jsx'
import {
  MODE_HINT,
  MODE_MENU_FOOTER,
  MODE_MENU_PENDING_NOTE,
  MODE_STATUS,
  PERMISSION_MODES,
  modeLabel,
} from './chatLabels.js'
import { dialogSizeFor } from './viewport.js'

const ICON_PROPS = {
  viewBox: '0 0 20 20',
  width: 16,
  height: 16,
  fill: 'none',
  stroke: 'currentColor',
  strokeWidth: 1.7,
  strokeLinecap: 'round',
  strokeLinejoin: 'round',
  'aria-hidden': 'true',
  focusable: 'false',
}

// Shape and drawing of each mode (the cue never rests on colour alone, Designer t2 2.2): a shield, a pencil
// inside a filled disc, a clipboard, and an open padlock for "Liberar tudo" (card 316).
function ModeIcon({ mode }) {
  if (mode === 'acceptEdits') {
    return (
      <span className="v3-chat-mode__disc" aria-hidden="true">
        <svg viewBox="0 0 20 20" width="12" height="12" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" focusable="false">
          <path d="M13.5 3.5l3 3L7 16H4v-3z" />
        </svg>
      </span>
    )
  }
  if (mode === 'fullAccess') {
    return (
      <svg {...ICON_PROPS}>
        <rect x="4" y="9" width="12" height="8.5" rx="2" />
        <path d="M7 9V6.5a3 3 0 0 1 5.8-1.1M10 12.25v2" />
      </svg>
    )
  }
  if (mode === 'plan') {
    return (
      <svg {...ICON_PROPS}>
        <rect x="4.5" y="4" width="11" height="13" rx="2" />
        <path d="M7.5 8.5h5M7.5 12h5M8 2.75h4" />
      </svg>
    )
  }
  return (
    <svg {...ICON_PROPS}>
      <path d="M10 2.75l6 2.25v4.5c0 3.6-2.4 6.2-6 7.75-3.6-1.55-6-4.15-6-7.75V5z" />
    </svg>
  )
}

function ModeOptions({ modes, mode, optionRef, onPick, inMenu }) {
  return modes.map((item, index) => {
    const checked = item.value === mode
    return (
      <div key={item.value} role="none" className="v3-chat-menu__entry">
        <button
          ref={(node) => optionRef(index, node)}
          type="button"
          role={inMenu ? 'menuitemradio' : 'radio'}
          aria-checked={checked}
          data-autofocus={checked ? '' : undefined}
          className={`v3-chat-menu__item v3-chat-mode__option${checked ? ' v3-chat-mode__option--current' : ''}`}
          onClick={() => onPick(item.value)}
        >
          <span className="v3-chat-mode__option-text">
            <span className="v3-chat-mode__option-name v3-type-body-sm">{item.label}</span>
            <span className="v3-chat-mode__option-support v3-type-caption">{item.support}</span>
          </span>
          {checked ? (
            <>
              <span className="v3-chat-mode__check" aria-hidden="true">✓</span>
              <span className="v3-chat-sr-only">Atual</span>
            </>
          ) : null}
        </button>
      </div>
    )
  })
}

function MenuFooter({ pendingCount }) {
  return (
    <div className="v3-chat-mode__footer">
      <hr className="v3-chat-menu__separator" />
      {MODE_MENU_FOOTER.map((line) => <p key={line} className="v3-chat-mode__footer-line v3-type-caption">{line}</p>)}
      {pendingCount > 0 ? <p className="v3-chat-mode__footer-line v3-type-caption">{MODE_MENU_PENDING_NOTE}</p> : null}
    </div>
  )
}

// The permission mode of the conversation as a button that opens a menu of one choice (Designer t2 2.1, t5 2).
// It shows what the SERVER says: choosing only asks, and the button changes when `mode` changes (`mode.changed`),
// never before. While a change is in flight (`busy`) the label stays and the button says so.
//   mode          the mode the server reported
//   modes         [{ value, label, support }] the menu offers; "Aceita edições" is simply absent when it is not offered
//   busy          a change was asked and has not been answered yet
//   disabled      the chat refused (spawn / resume / engine): the button does not open
//   pendingCount  approvals waiting: the menu says that changing the mode does not decide them
//   phone         the menu is a bottom sheet (a Dialog) instead of a popover
//   refusal       a counter the screen bumps when a change was refused: the button shakes once (the mode never moved)
//   onSelect(mode)  the user chose another mode
// The shape (icon only, icon and label) is the stylesheet's, per profile: the label is always in the DOM and the
// accessible name always carries it. The ref goes to the button, so the screen can give it back the focus.
const PermissionModeControl = forwardRef(function PermissionModeControl(
  { mode, modes = PERMISSION_MODES, busy = false, disabled = false, pendingCount = 0, phone = false, refusal = 0, onSelect },
  forwardedRef,
) {
  const [open, setOpen] = useState(false)
  const [announce, setAnnounce] = useState('')
  const [justChanged, setJustChanged] = useState(false)
  const [refused, setRefused] = useState(false)
  const wrapperRef = useRef(null)
  const buttonRef = useRef(null)
  const menuRef = useRef(null)
  const optionRefs = useRef([])
  const previousMode = useRef(mode)
  const menuId = useId()
  const sheetTitleId = useId()
  const label = modeLabel(mode)

  const setButtonRef = (node) => {
    buttonRef.current = node
    if (typeof forwardedRef === 'function') forwardedRef(node)
    else if (forwardedRef) forwardedRef.current = node
  }

  // The confirmation: the server's mode changed. Announced at once; the visual cue (a sweep, a ring) lasts a moment.
  useEffect(() => {
    if (previousMode.current === mode) return undefined
    previousMode.current = mode
    setAnnounce(MODE_STATUS.confirmed(mode))
    setJustChanged(true)
    const timer = setTimeout(() => setJustChanged(false), 400)
    return () => clearTimeout(timer)
  }, [mode])

  useEffect(() => {
    if (busy) setAnnounce(MODE_STATUS.busy)
  }, [busy])

  // A refusal: the button did not move, so it says "no" with one short shake (a keyframe; reduced motion drops it).
  useEffect(() => {
    if (!refusal) return undefined
    setRefused(true)
    const timer = setTimeout(() => setRefused(false), 480)
    return () => clearTimeout(timer)
  }, [refusal])

  useEffect(() => {
    if (!open || phone) return undefined
    const focused = optionRefs.current.find((node) => node?.getAttribute('aria-checked') === 'true') ?? optionRefs.current[0]
    focused?.focus()
    const onPress = (event) => {
      if (wrapperRef.current && !wrapperRef.current.contains(event.target)) setOpen(false)
    }
    document.addEventListener('mousedown', onPress)
    return () => document.removeEventListener('mousedown', onPress)
  }, [open, phone])

  // A popover that becomes a sheet (or the reverse) while open closes: the two are different surfaces.
  useEffect(() => {
    setOpen(false)
  }, [phone])

  const close = (restoreFocus) => {
    setOpen(false)
    if (restoreFocus) buttonRef.current?.focus()
  }

  const toggle = () => {
    if (busy || disabled) return
    setOpen((current) => !current)
  }

  const pick = (value) => {
    close(false)
    if (value !== mode) onSelect(value)
    else buttonRef.current?.focus()
  }

  const onButtonKeyDown = (event) => {
    if (event.key === 'ArrowDown' && !busy && !disabled) {
      event.preventDefault()
      setOpen(true)
    }
  }

  const onMenuKeyDown = (event) => {
    const entries = optionRefs.current.filter(Boolean)
    const index = entries.indexOf(document.activeElement)
    let target = null
    if (event.key === 'ArrowDown') target = entries[(index + 1) % entries.length]
    else if (event.key === 'ArrowUp') target = entries[(index - 1 + entries.length) % entries.length]
    else if (event.key === 'Home') target = entries[0]
    else if (event.key === 'End') target = entries[entries.length - 1]
    else if (event.key === 'Escape') {
      // The panel interrupts the turn on Esc: closing the menu must not reach it.
      event.preventDefault()
      event.stopPropagation()
      close(true)
      return
    } else if (event.key === 'Tab') {
      close(false)
      return
    }
    if (target) {
      event.preventDefault()
      target.focus()
    }
  }

  const setOptionRef = (index, node) => {
    optionRefs.current[index] = node
  }

  return (
    <div ref={wrapperRef} className="v3-chat-mode-wrap">
      <button
        ref={setButtonRef}
        type="button"
        className={`v3-chat-mode v3-chat-mode--${mode}${justChanged ? ' v3-chat-mode--changed' : ''}${refused ? ' v3-chat-mode--refused' : ''}${busy ? ' v3-chat-mode--busy' : ''}`}
        aria-label={`Modo de permissão: ${label}. Alterar`}
        title={MODE_HINT[mode] ?? modes.find((item) => item.value === mode)?.support}
        aria-haspopup={phone ? 'dialog' : 'menu'}
        aria-expanded={open}
        aria-controls={open && !phone ? menuId : undefined}
        aria-busy={busy ? 'true' : undefined}
        aria-disabled={busy || disabled ? 'true' : undefined}
        onClick={toggle}
        onKeyDown={onButtonKeyDown}
      >
        <span className="v3-chat-mode__face">
          <ModeIcon mode={mode} />
          <span className="v3-chat-mode__label">{label}</span>
          <svg className="v3-chat-mode__caret" viewBox="0 0 20 20" width="12" height="12" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
            <path d="M5 8l5 5 5-5" />
          </svg>
        </span>
        {busy ? <span className="v3-chat-mode__spinner" aria-hidden="true" /> : null}
      </button>
      <span className="v3-chat-sr-only" role="status">{announce}</span>

      {open && !phone ? (
        <div id={menuId} ref={menuRef} role="menu" aria-label="Modo de permissão" className="v3-chat-menu__popup v3-chat-mode__popup" onKeyDown={onMenuKeyDown}>
          <div role="presentation" className="v3-chat-menu__heading">
            <span className="v3-chat-menu__heading-label v3-type-eyebrow">Modo de permissão</span>
          </div>
          <ModeOptions modes={modes} mode={mode} optionRef={setOptionRef} onPick={pick} inMenu />
          <MenuFooter pendingCount={pendingCount} />
        </div>
      ) : null}

      {open && phone ? (
        <Dialog
          open
          size={dialogSizeFor(true)}
          title="Modo de permissão"
          titleId={sheetTitleId}
          onClose={() => close(true)}
          returnFocusTo={buttonRef}
        >
          <div role="radiogroup" aria-labelledby={sheetTitleId} className="v3-chat-mode__sheet-list" onKeyDown={onMenuKeyDown}>
            <ModeOptions modes={modes} mode={mode} optionRef={setOptionRef} onPick={pick} inMenu={false} />
          </div>
          <MenuFooter pendingCount={pendingCount} />
        </Dialog>
      ) : null}
    </div>
  )
})

export default PermissionModeControl
