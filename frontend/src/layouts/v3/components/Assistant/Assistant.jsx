import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { useMediaQuery } from '../../../../hooks/useMediaQuery.js'
import { isPlainEscape } from '../../../../utils/plainEscape.js'
import { useSoftKeyboardOpen } from '../../hooks/useSoftKeyboardOpen.js'
import { PET_NAMES, moduleById, petOf } from '../../modules.js'
import { PHONE_QUERY } from '../../modules/chat/viewport.js'
import { useAttention } from '../../sessions/useAttention.js'
import { useProjectsSessions } from '../../sessions/useProjectsSessions.js'
import { useOverlayOpen, useTopModal } from '../Dialog/modalStack.js'
import { NOTICES_BUTTON_SELECTOR } from '../NoticesButton/NoticesButton.jsx'
import { usePublishNotices } from '../NoticesButton/NoticesContext.jsx'
import Pet from '../Pet/Pet.jsx'
import { STATE_LABELS } from '../Pet/petStates.js'
import { useAnnounce } from '../StatusAnnouncer/StatusAnnouncer.jsx'
import AssistantBubble from './AssistantBubble.jsx'
import AssistantTalk from './AssistantTalk.jsx'
import {
  BUBBLE_WIDTH, DEFAULT_PLACE, PHONE_ROBOT_SIZE, ROBOT_SIZE, TALK_WIDTH, fitWindow, placeWindow, robotsWidth, squareAround, toastLift, toastRoom,
} from './assistantGeometry.js'
import { AUTO_PET } from './assistantPrefs.js'
import { useAssistantPrefs } from './AssistantPrefsContext.jsx'
import { isNoticeState, robotLabel, robotState } from './assistantNotices.js'
import { focusAfterNavigation } from './focusAfterNavigation.js'
import { useAssistantNotices } from './useAssistantNotices.js'
import { useDragPosition } from './useDragPosition.js'
import { useRobotMood } from './useRobotMood.js'
import './Assistant.css'

const TOAST_LIFT = '--v3-toast-lift'
const TOAST_ROOM = '--v3-toast-room'
const NO_ANCHOR = Object.freeze({ point: Object.freeze({ left: 0, top: 0 }), size: 0 })
const percent = (fraction) => Math.round(fraction * 100)
const joinNames = (names) => (names.length > 1 ? `${names.slice(0, -1).join(', ')} e ${names.at(-1)}` : names[0])

// The assistant of the shell: a robot the person puts anywhere, a bubble with one notice at a time and, on a click, a
// short conversation with everything that waits. With notices, the robot is the pet of who they come from, side by side
// when they come from more than one module. It only floats over the page (a portal in <body>).
// Turned off on this device, there is no robot and no bubble: it goes on counting and saying the notices, and the
// "Avisos" button of the shell (NoticesButton) opens the same list.
//   module:   the open module, whose pet it wears with no notice, unless the person chose one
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
  const { enabled, pet: chosenPet, place: savedPlace, setPlace } = useAssistantPrefs()
  const publishNotices = usePublishNotices()

  const [open, setOpen] = useState(false)
  const [heldKey, setHeldKey] = useState(null)
  const [hovered, setHovered] = useState(false)
  const [windowHeight, setWindowHeight] = useState(0)
  const [buttonAnchor, setButtonAnchor] = useState(NO_ANCHOR)

  const size = phone ? PHONE_ROBOT_SIZE : ROBOT_SIZE
  // Told by the notices below, which in turn need to know whether the robot is being dragged.
  const [petCount, setPetCount] = useState(1)
  const buttonWidth = robotsWidth(size, petCount)
  const { point, viewport, dragging, isDragClick, handlers } = useDragPosition({
    size,
    width: buttonWidth,
    place: savedPlace,
    defaultPlace: DEFAULT_PLACE,
    onPlace: setPlace,
    locked: keyboardOpen,
    onDragStart: () => setOpen(false),
    onMoved: ({ x, y }) => announce(`Assistente a ${percent(x)}% da largura e ${percent(y)}% da altura da tela.`),
  })
  const notices = useAssistantNotices({
    report, openKey, talkOpen: open || !enabled, heldKey, hovered, paused: open || dragging || keyboardOpen || blocked,
  })
  const { bubble, owners } = notices
  const wantedPetCount = Math.max(1, owners.length)
  if (petCount !== wantedPetCount) setPetCount(wantedPetCount)

  const { projectsLive } = useProjectsSessions()
  const { runsActive } = useAttention()
  // The report of the open chat also covers what runs on after its turn (sub-agents, shells). While the log is replayed
  // an old turn passes for a live one: only after that does the report say `waiting: false`.
  const openChatWorks = openKey !== null && report?.scope === openKey && report.state === 'thinking' && report.waiting === false
  const working = Object.values(projectsLive.active).some((session) => session.status === 'running') || runsActive || openChatWorks
  const { talking, noticeMoving, asleep } = useRobotMood({
    bubbleKey: bubble?.key ?? null, noticeKey: notices.noticeKey, busy: working || notices.openChatWaits,
  })
  const ownPet = chosenPet === AUTO_PET ? petOf(module) : chosenPet
  const robots = (owners.length > 0
    ? owners.map(({ moduleId, kind }) => ({ pet: petOf(moduleById(moduleId)), kind }))
    : [{ pet: ownPet }]
  ).map(({ pet, kind }) => {
    // Its "working" bubble is on the screen: it talks for as long as that one stays.
    const speaks = kind === 'talking'
    return {
      pet,
      state: robotState({ busy: open || dragging, notice: speaks ? undefined : kind, talking: speaks || talking, working, asleep }),
    }
  })
  const petNames = joinNames(robots.map(({ pet }) => PET_NAMES[pet]))

  // What opens the conversation: the robot or, when it is off, the "Avisos" button. Always looked up: a navigation may
  // replace the button of the rail with the one of the chat header.
  const findOpener = () => (enabled ? robotRef.current : document.querySelector(NOTICES_BUTTON_SELECTOR))

  // ---- place of the window: drawn at its width first, then put where its height fits
  useLayoutEffect(() => {
    if (!open || enabled) return
    const button = document.querySelector(NOTICES_BUTTON_SELECTOR)
    if (button) setButtonAnchor(squareAround(button.getBoundingClientRect()))
    else setOpen(false)
  }, [open, enabled, viewport, phone, keyboardOpen])
  const anchor = enabled ? { point, size, anchorWidth: buttonWidth } : buttonAnchor
  const fit = fitWindow({ ...anchor, viewport, wantedWidth: open ? TALK_WIDTH : BUBBLE_WIDTH })
  const place = placeWindow({ ...anchor, viewport, fit, height: windowHeight })
  const showsWindow = open || bubble !== null
  // A window that goes away under the pointer sends no `pointerleave`.
  useEffect(() => {
    if (!showsWindow) setHovered(false)
  }, [showsWindow])
  useLayoutEffect(() => {
    setWindowHeight(windowRef.current?.offsetHeight ?? 0)
  })

  const boxes = enabled ? [{ ...point, width: buttonWidth, height: size }] : []
  if (showsWindow) boxes.push({ ...place, width: fit.width, height: windowHeight })
  // Inside a modal the toasts have a place of their own.
  const free = keyboardOpen || topModal
  const lift = free ? 0 : toastLift(boxes, viewport)
  const room = free ? null : toastRoom(boxes, viewport, lift)
  useEffect(() => {
    // Not while dragging: a property of the root restyles the whole page, terminal included, on every move.
    if (dragging) return
    const { style } = document.documentElement
    style.setProperty(TOAST_LIFT, `${lift}px`)
    if (room === null) style.removeProperty(TOAST_ROOM)
    else style.setProperty(TOAST_ROOM, `${room}px`)
  }, [lift, room, dragging])
  useEffect(() => () => {
    for (const name of [TOAST_LIFT, TOAST_ROOM]) document.documentElement.style.removeProperty(name)
  }, [])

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
  // The window cannot take the focus while the soft keyboard hides it.
  useLayoutEffect(() => {
    if (open && !keyboardOpen) logRef.current?.focus()
  }, [open, keyboardOpen])
  // What had the focus was taken off the page: React hears no blur for it, and the focus fell on the body.
  useLayoutEffect(() => {
    if (!insideRef.current || document.activeElement !== document.body) return
    insideRef.current = false
    setHeldKey(null)
    const target = logRef.current ?? findOpener()
    target?.focus()
  })

  const navigatedRef = useRef(false)
  useEffect(() => {
    if (!navigatedRef.current) return undefined
    return focusAfterNavigation(findOpener(), () => { navigatedRef.current = false })
  }, [location])

  // Before leaving: when an editor asks and the person stays, the focus comes back to what opened it.
  const leaveTo = (action) => {
    setOpen(false)
    findOpener()?.focus()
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
    findOpener()?.focus()
  }
  const closeBubble = () => notices.close(bubble.members ?? [bubble])

  useEffect(() => {
    if (blocked) setOpen(false)
  }, [blocked])

  // Turned off, what waited for a bubble is over: turning it on again must not tell old news.
  const wasEnabledRef = useRef(enabled)
  useEffect(() => {
    if (wasEnabledRef.current === enabled) return
    wasEnabledRef.current = enabled
    setOpen(false)
    if (!enabled) notices.closeAll()
  }, [enabled, notices])

  // ---- the "Avisos" button
  const toggleRef = useRef(null)
  toggleRef.current = (button) => {
    if (blocked) return
    if (open) {
      closeTalk()
      return
    }
    // Out of a text field: its soft keyboard would keep the window hidden.
    button.focus()
    openTalk()
  }
  const toggleFromButton = useCallback((button) => toggleRef.current(button), [])
  // The list stands next to its button: it closes when that one leaves the page, and on any other address.
  const closeList = useCallback(() => setOpen(false), [])
  useLayoutEffect(() => {
    if (!enabled) setOpen(false)
  }, [enabled, location])
  useLayoutEffect(() => {
    publishNotices(enabled ? null : { count: notices.count, open, toggle: toggleFromButton, onGone: closeList })
  }, [publishNotices, enabled, notices.count, open, toggleFromButton, closeList])
  useLayoutEffect(() => () => publishNotices(null), [publishNotices])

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
    if (blocked || rootRef.current?.contains(event.target) || event.target.closest?.(`.v3-toast-region, ${NOTICES_BUTTON_SELECTOR}`)) return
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
      {enabled && (
        <>
          <button
            ref={robotRef}
            type="button"
            className={robotClasses}
            style={{ left: point.left, top: point.top, width: buttonWidth, height: size }}
            aria-label={robotLabel({
              robots: robots.map(({ pet, state }) => ({ name: PET_NAMES[pet], stateLabel: STATE_LABELS[state] })),
              count: notices.count,
            })}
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
            {robots.map(({ pet, state }) => (
              <Pet key={pet} pet={pet} state={state} size={size} still={isNoticeState(state) && !noticeMoving} decorative />
            ))}
            {notices.count > 0 && <span className="v3-assistant__badge" aria-hidden="true">{notices.count}</span>}
          </button>
          <span id={hintId} hidden>Use as setas do teclado para mover o assistente pela tela.</span>
        </>
      )}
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
              name={enabled ? `Conversa com ${petNames}` : 'Avisos'}
              askable={enabled}
              logRef={logRef}
              screen={{ label: module.label, text: report?.message ?? module.islandMessage, actions: report?.actions ?? [] }}
              requests={notices.requests}
              cards={notices.cards}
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
              onIgnore={() => notices.ignore(bubble.members ?? [bubble])}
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
