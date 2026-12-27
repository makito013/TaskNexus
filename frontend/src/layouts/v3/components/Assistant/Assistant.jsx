import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { useMediaQuery } from '../../../../hooks/useMediaQuery.js'
import { isPlainEscape } from '../../../../utils/plainEscape.js'
import { useSoftKeyboardOpen } from '../../hooks/useSoftKeyboardOpen.js'
import { PET_NAMES, petOf } from '../../modules.js'
import { PHONE_QUERY } from '../../modules/chat/viewport.js'
import { useProjectsSessions } from '../../sessions/useProjectsSessions.js'
import { useOverlayOpen, useTopModal } from '../Dialog/modalStack.js'
import Pet from '../Pet/Pet.jsx'
import { STATE_LABELS } from '../Pet/petStates.js'
import { useAnnounce } from '../StatusAnnouncer/StatusAnnouncer.jsx'
import AssistantBubble from './AssistantBubble.jsx'
import AssistantTalk from './AssistantTalk.jsx'
import {
  BUBBLE_WIDTH, DEFAULT_PLACE, PHONE_ROBOT_SIZE, ROBOT_SIZE, TALK_WIDTH, fitWindow, placeWindow, toastLift,
} from './assistantGeometry.js'
import { robotLabel, robotState } from './assistantNotices.js'
import { focusAfterNavigation } from './focusAfterNavigation.js'
import { useAssistantNotices } from './useAssistantNotices.js'
import { useDragPosition } from './useDragPosition.js'
import { useRobotMood } from './useRobotMood.js'
import './Assistant.css'

const TOAST_LIFT = '--v3-toast-lift'
const percent = (fraction) => Math.round(fraction * 100)

// The assistant of the shell: a robot the person puts anywhere, a bubble with one notice at a time and, on a click, a
// short conversation with everything that waits. It only floats over the page (a portal in <body>).
//   module:   the open module, whose pet it wears
//   report:   what the open screen reports (IslandContext.jsx), or null
//   openKey:  the chat on the screen, which is never a notice
//   location: path and query of the address
//   navigate: the guarded navigation of the shell (an editor with unsaved work asks first)
export default function Assistant({ module, report, openKey, location, navigate }) {
  const rootRef = useRef(null)
  const robotRef = useRef(null)
  const windowRef = useRef(null)
  const logRef = useRef(null)
  const hintId = useId()
  const announce = useAnnounce()
  const phone = useMediaQuery(PHONE_QUERY)
  const keyboardOpen = useSoftKeyboardOpen()
  const topModal = useTopModal()
  const overlayOpen = useOverlayOpen()
  const blocked = topModal !== null || overlayOpen

  const [open, setOpen] = useState(false)
  const [heldKey, setHeldKey] = useState(null)
  const [hovered, setHovered] = useState(false)
  const [windowHeight, setWindowHeight] = useState(0)

  const size = phone ? PHONE_ROBOT_SIZE : ROBOT_SIZE
  const { point, viewport, dragging, isDragClick, handlers } = useDragPosition({
    size,
    defaultPlace: DEFAULT_PLACE,
    locked: keyboardOpen,
    onDragStart: () => setOpen(false),
    onMoved: ({ x, y }) => announce(`Assistente a ${percent(x)}% da largura e ${percent(y)}% da altura da tela.`),
  })
  const notices = useAssistantNotices({
    report, openKey, talkOpen: open, heldKey, hovered, paused: open || dragging || keyboardOpen || blocked,
  })
  const { bubble } = notices

  const { projectsLive } = useProjectsSessions()
  const working = Object.values(projectsLive.active).some((session) => session.status === 'running')
  const { talking, alertMoving, asleep } = useRobotMood({ bubbleKey: bubble?.key ?? null, alertKey: notices.alertKey, working })
  const state = robotState({ busy: open || dragging, alert: notices.alertKey !== '', talking, working, asleep })
  const pet = petOf(module)

  // ---- place of the window: drawn at its width first, then put where its height fits
  const fit = fitWindow({ point, size, viewport, wantedWidth: open ? TALK_WIDTH : BUBBLE_WIDTH })
  const place = placeWindow({ point, size, viewport, fit, height: windowHeight })
  const showsWindow = open || bubble !== null
  // A window that goes away under the pointer sends no `pointerleave`.
  useEffect(() => {
    if (!showsWindow) setHovered(false)
  }, [showsWindow])
  useLayoutEffect(() => {
    setWindowHeight(windowRef.current?.offsetHeight ?? 0)
  })

  const boxes = [{ ...point, width: size, height: size }]
  if (showsWindow) boxes.push({ ...place, width: fit.width, height: windowHeight })
  // Inside a modal the toasts have a place of their own.
  const lift = keyboardOpen || topModal ? 0 : toastLift(boxes, viewport)
  useEffect(() => {
    // Not while dragging: a property of the root restyles the whole page, terminal included, on every move.
    if (!dragging) document.documentElement.style.setProperty(TOAST_LIFT, `${lift}px`)
  }, [lift, dragging])
  useEffect(() => () => document.documentElement.style.removeProperty(TOAST_LIFT), [])

  // ---- focus
  const insideRef = useRef(false)
  const handleFocus = () => {
    insideRef.current = true
    setHeldKey(bubble?.key ?? null)
  }
  const handleBlur = (event) => {
    if (event.currentTarget.contains(event.relatedTarget)) return
    insideRef.current = false
    setHeldKey(null)
  }
  useLayoutEffect(() => {
    if (open) logRef.current?.focus()
  }, [open])
  // What had the focus was taken off the page: React hears no blur for it, and the focus fell on the body.
  useLayoutEffect(() => {
    if (!insideRef.current || document.activeElement !== document.body) return
    insideRef.current = false
    setHeldKey(null)
    const target = logRef.current ?? robotRef.current
    target?.focus()
  })

  const navigatedRef = useRef(false)
  useEffect(() => {
    if (!navigatedRef.current) return undefined
    return focusAfterNavigation(robotRef.current, () => { navigatedRef.current = false })
  }, [location])

  // Before leaving: when an editor asks and the person stays, the focus comes back to the robot.
  const leaveTo = (action) => {
    setOpen(false)
    robotRef.current?.focus()
    navigatedRef.current = true
    action()
  }
  const goTo = (notice) => {
    notices.close([notice])
    leaveTo(() => navigate(notice.target))
  }
  const runAction = (action) => {
    notices.actOnScreen()
    leaveTo(action.onClick)
  }

  // ---- opening and closing
  const openTalk = () => {
    notices.closeAll()
    setOpen(true)
  }
  const closeTalk = () => {
    setOpen(false)
    robotRef.current?.focus()
  }
  const closeBubble = () => notices.close(bubble.members ?? [bubble])

  useEffect(() => {
    if (blocked) setOpen(false)
  }, [blocked])

  const handleKeyDownRef = useRef(null)
  handleKeyDownRef.current = (event) => {
    if (blocked || keyboardOpen || !isPlainEscape(event)) return
    // The target, not the focus: a dialog that closes gives the focus back before the key gets here.
    if (event.target !== document.body && !rootRef.current?.contains(event.target)) return
    if (open) closeTalk()
    else if (bubble) closeBubble()
    else return
    event.preventDefault()
  }
  const handleOutsideRef = useRef(null)
  handleOutsideRef.current = (event) => {
    if (blocked || rootRef.current?.contains(event.target) || event.target.closest?.('.v3-toast-region')) return
    if (open) setOpen(false)
    // The person wants the small screen back: the whole queue goes to the badge.
    else if (phone && bubble && !keyboardOpen) notices.closeAll()
  }
  useEffect(() => {
    const onKeyDown = (event) => handleKeyDownRef.current(event)
    const onPointerDown = (event) => handleOutsideRef.current(event)
    document.addEventListener('keydown', onKeyDown)
    document.addEventListener('pointerdown', onPointerDown, true)
    return () => {
      document.removeEventListener('keydown', onKeyDown)
      document.removeEventListener('pointerdown', onPointerDown, true)
    }
  }, [])

  const robotClasses = [
    'v3-assistant__robot',
    dragging ? 'v3-assistant__robot--dragging' : '',
    keyboardOpen ? 'v3-assistant__robot--hidden' : '',
  ].filter(Boolean).join(' ')

  return createPortal(
    // A modal <dialog> makes this inert by itself. The drawer does not (React 18 wants the attribute as text).
    <div ref={rootRef} className="v3-assistant" inert={overlayOpen ? '' : undefined}>
      <button
        ref={robotRef}
        type="button"
        className={robotClasses}
        style={{ left: point.left, top: point.top, width: size, height: size }}
        aria-label={robotLabel({ name: PET_NAMES[pet], stateLabel: STATE_LABELS[state], count: notices.count })}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-describedby={hintId}
        {...handlers}
        onClick={(event) => {
          if (isDragClick(event)) return
          if (open) closeTalk()
          else openTalk()
        }}
      >
        <Pet pet={pet} state={state} size={size} still={state === 'alert' && !alertMoving} decorative />
        {notices.count > 0 && <span className="v3-assistant__badge" aria-hidden="true">{notices.count}</span>}
      </button>
      <span id={hintId} hidden>Use as setas do teclado para mover o assistente pela tela.</span>
      {showsWindow && (
        <div
          ref={windowRef}
          className={`v3-assistant__window${keyboardOpen || dragging ? ' v3-assistant__window--hidden' : ''}`}
          style={{ left: place.left, top: place.top, width: fit.width, maxHeight: fit.maxHeight }}
          onFocus={handleFocus}
          onBlur={handleBlur}
          onPointerEnter={() => setHovered(true)}
          onPointerLeave={() => setHovered(false)}
        >
          {open ? (
            <AssistantTalk
              petName={PET_NAMES[pet]}
              logRef={logRef}
              screen={{ label: module.label, text: report?.message ?? module.islandMessage, actions: report?.actions ?? [] }}
              requests={notices.requests}
              others={notices.others}
              lines={notices.lines}
              onGo={goTo}
              onIgnore={notices.ignore}
              onAction={runAction}
            />
          ) : (
            <AssistantBubble
              key={bubble.key}
              bubble={bubble}
              onClose={closeBubble}
              onSee={() => goTo(bubble)}
              onIgnore={() => notices.ignore([bubble])}
              onAction={runAction}
              onSeeAll={openTalk}
            />
          )}
        </div>
      )}
    </div>,
    document.body,
  )
}
