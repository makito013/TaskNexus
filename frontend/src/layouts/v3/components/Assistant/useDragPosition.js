import { useCallback, useEffect, useRef, useState } from 'react'
import {
  clampPoint, isDegenerate, movePlace, placeToPoint, pointToPlace, readPlace, travelBounds, writePlace,
} from './assistantGeometry.js'

export const DRAG_THRESHOLD_PX = 8
// After a long touch the browser may send no click at all: the swallowing must not wait for the next one.
export const SWALLOW_CLICK_MS = 400
export const MOVED_DELAY_MS = 400

const ARROWS = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }

const windowSize = () => ({ width: window.innerWidth, height: window.innerHeight })

function useWindowSize() {
  const [viewport, setViewport] = useState(windowSize)

  useEffect(() => {
    const update = () => setViewport(windowSize())
    update()
    window.addEventListener('resize', update)
    return () => window.removeEventListener('resize', update)
  }, [])

  return viewport
}

// Where the robot is and how the person moves it: the pointer (from 8px on, below that it is a click) and the arrows.
//   locked:      the soft keyboard is open: nothing moves and nothing is saved
//   onDragStart: a press became a drag
//   onMoved:     the arrows stopped; receives the place, in fractions
// -> { point, viewport, dragging, isDragClick(event), handlers }
export function useDragPosition({ size, defaultPlace, locked, onDragStart, onMoved }) {
  const viewport = useWindowSize()
  // Null until the person moves the robot: the default changes with the width of the screen.
  const [place, setPlace] = useState(readPlace)
  const [dragPoint, setDragPoint] = useState(null)
  const pressRef = useRef(null)
  const swallowRef = useRef(false)
  const swallowTimerRef = useRef(null)
  const movedTimerRef = useRef(null)
  const onMovedRef = useRef(onMoved)
  onMovedRef.current = onMoved

  useEffect(() => () => {
    clearTimeout(swallowTimerRef.current)
    clearTimeout(movedTimerRef.current)
  }, [])

  const bounds = travelBounds(viewport, size)
  const current = place ?? defaultPlace
  const point = dragPoint ? clampPoint(dragPoint, bounds) : placeToPoint(current, bounds)

  const save = (next) => {
    setPlace(next)
    writePlace(next)
  }

  const onPointerDown = (event) => {
    swallowRef.current = false
    if (event.button !== 0 || event.isPrimary === false || locked) return
    pressRef.current = { id: event.pointerId, x: event.clientX, y: event.clientY, origin: point, point: null }
    if (typeof event.currentTarget.setPointerCapture === 'function') event.currentTarget.setPointerCapture(event.pointerId)
  }

  const onPointerMove = (event) => {
    const press = pressRef.current
    if (!press || event.pointerId !== press.id) return
    const dx = event.clientX - press.x
    const dy = event.clientY - press.y
    if (!press.point) {
      if (Math.hypot(dx, dy) < DRAG_THRESHOLD_PX) return
      onDragStart()
    }
    press.point = clampPoint({ left: press.origin.left + dx, top: press.origin.top + dy }, bounds)
    setDragPoint(press.point)
  }

  // The browser also releases the capture after every normal `pointerup`: by then the press is over and there is
  // nothing to undo. Only a press still on (a gesture the system took) goes back to where it was.
  const finish = (event, dropped) => {
    const press = pressRef.current
    if (!press || event.pointerId !== press.id) return
    pressRef.current = null
    if (!press.point) return
    if (dropped && !locked && !isDegenerate(bounds)) save(pointToPlace(press.point, bounds))
    setDragPoint(null)
    swallowRef.current = true
    clearTimeout(swallowTimerRef.current)
    swallowTimerRef.current = setTimeout(() => { swallowRef.current = false }, SWALLOW_CLICK_MS)
  }

  const onKeyDown = (event) => {
    const step = ARROWS[event.key]
    // Alt and the left arrow is "back" in the browser.
    if (!step || event.ctrlKey || event.altKey || event.metaKey || locked || isDegenerate(bounds)) return
    event.preventDefault()
    const next = movePlace(current, step)
    save(next)
    clearTimeout(movedTimerRef.current)
    movedTimerRef.current = setTimeout(() => onMovedRef.current(next), MOVED_DELAY_MS)
  }

  // The click a drag ends with. One that comes from Enter or Space has no detail and always counts.
  const isDragClick = useCallback((event) => {
    const swallowed = swallowRef.current && event.detail !== 0
    swallowRef.current = false
    return swallowed
  }, [])

  return {
    point,
    viewport,
    dragging: dragPoint !== null,
    isDragClick,
    handlers: {
      onPointerDown,
      onPointerMove,
      onPointerUp: (event) => finish(event, true),
      onPointerCancel: (event) => finish(event, false),
      onLostPointerCapture: (event) => finish(event, false),
      onKeyDown,
    },
  }
}
