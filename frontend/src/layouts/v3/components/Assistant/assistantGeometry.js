// Where the assistant and its window go. Pure: the only side effect is reading and writing the saved position.
// `viewport` is { width, height }, a `point` is the top-left corner of the robot, a `place` is { x, y } in fractions
// of the travel (0 = left/top, 1 = right/bottom), so it survives a resize and a rotation.
import { clampPosition, getPositionBounds, percentToPx, pxToPercent } from '../../../../utils/fabGeometry.js'

export const POSITION_KEY = 'tasknexus.v3.assistant.position'
const POSITION_VERSION = 1

export const ROBOT_SIZE = 60
export const PHONE_ROBOT_SIZE = 48
// Between two pets of the button (--v3-space-1 in Assistant.css).
const PET_GAP = 4
export const robotsWidth = (size, count) => size * count + PET_GAP * (count - 1)
// High enough to stay clear of "Enviar", "Ver pedido" and the floating "Arquivos" of the chat.
export const DEFAULT_PLACE = Object.freeze({ x: 1, y: 0.7 })
export const ARROW_STEP = 0.05

export const TALK_WIDTH = 360
export const BUBBLE_WIDTH = 320
const WINDOW_GAP = 12
const WINDOW_EDGE = 8
const MIN_SIDE_WIDTH = 240
const MIN_WINDOW_HEIGHT = 120

// The strip of the screen the toasts use, and how tall a full stack of them gets.
const TOAST_BAND = 440
const TOAST_STACK_HEIGHT = 200
const TOAST_OFFSET = 8 // of the region to the bottom of the screen (Toast.css)

const NO_INSETS = Object.freeze({ top: 0, right: 0, bottom: 0, left: 0 })

const clamp = (value, min, max) => Math.min(Math.max(value, min), Math.max(min, max))
const isFraction = (value) => Number.isFinite(value) && value >= 0 && value <= 1

// The robot button is `size` tall and `width` wide: wider than tall with more than one pet.
export function travelBounds(viewport, size, width = size) {
  return getPositionBounds({ viewport: { left: 0, top: 0, ...viewport }, insets: NO_INSETS, width, height: size })
}

// A screen smaller than the robot and its margins: a position measured there means nothing.
export const isDegenerate = (bounds) => bounds.maxLeft <= bounds.minLeft || bounds.maxTop <= bounds.minTop

export const clampPoint = clampPosition

export function placeToPoint({ x, y }, bounds) {
  return clampPosition(percentToPx({ xPercent: x, yPercent: y }, bounds), bounds)
}

export function pointToPlace(point, bounds) {
  const { xPercent, yPercent } = pxToPercent(clampPosition(point, bounds), bounds)
  return { x: clamp(xPercent, 0, 1), y: clamp(yPercent, 0, 1) }
}

export function movePlace({ x, y }, [dx, dy]) {
  return { x: clamp(x + dx * ARROW_STEP, 0, 1), y: clamp(y + dy * ARROW_STEP, 0, 1) }
}

export function readPlace() {
  try {
    const saved = JSON.parse(window.localStorage.getItem(POSITION_KEY))
    return saved?.v === POSITION_VERSION && isFraction(saved.x) && isFraction(saved.y) ? { x: saved.x, y: saved.y } : null
  } catch {
    // Refused storage or a broken value: the default place.
    return null
  }
}

// Both return whether the browser kept it: the place holds until the page is reloaded either way.
export function writePlace({ x, y }) {
  try {
    window.localStorage.setItem(POSITION_KEY, JSON.stringify({ v: POSITION_VERSION, x, y }))
    return true
  } catch {
    return false
  }
}

export function clearPlace() {
  try {
    window.localStorage.removeItem(POSITION_KEY)
    return true
  } catch {
    return false
  }
}

// A button of any shape as the square fitWindow and placeWindow work with, on the same centre.
export function squareAround({ left, top, width, height }) {
  const size = Math.max(width, height)
  return { point: { left: left - (size - width) / 2, top: top - (size - height) / 2 }, size }
}

// The size the window may have, on the side with room: next to the robot when a readable width fits there, above or
// below it otherwise. The height of the content is only known after drawing it at this width (see placeWindow).
export function fitWindow({ point, size, anchorWidth = size, viewport, wantedWidth }) {
  const { width: screenWidth, height: screenHeight } = viewport
  const onRight = point.left + anchorWidth / 2 > screenWidth / 2
  const onBottom = point.top + size / 2 > screenHeight / 2
  const sideRoom = (onRight ? point.left : screenWidth - point.left - anchorWidth) - WINDOW_GAP - WINDOW_EDGE
  const beside = sideRoom >= MIN_SIDE_WIDTH
  const width = Math.max(0, Math.min(wantedWidth, beside ? sideRoom : screenWidth - 2 * WINDOW_EDGE))
  const room = beside
    ? (onBottom ? point.top + size : screenHeight - point.top) - WINDOW_EDGE
    : (onBottom ? point.top : screenHeight - point.top - size) - WINDOW_GAP - WINDOW_EDGE
  const maxHeight = Math.max(0, Math.min(Math.max(MIN_WINDOW_HEIGHT, room), screenHeight - 2 * WINDOW_EDGE))
  return { width, maxHeight, onRight, onBottom, beside }
}

export function placeWindow({ point, size, anchorWidth = size, viewport, fit, height }) {
  const { width, onRight, onBottom, beside } = fit
  let left
  let top
  if (beside) {
    left = onRight ? point.left - WINDOW_GAP - width : point.left + anchorWidth + WINDOW_GAP
    top = onBottom ? point.top + size - height : point.top
  } else {
    left = onRight ? point.left + anchorWidth - width : point.left
    top = onBottom ? point.top - WINDOW_GAP - height : point.top + size + WINDOW_GAP
  }
  return {
    left: clamp(left, WINDOW_EDGE, viewport.width - width - WINDOW_EDGE),
    top: clamp(top, WINDOW_EDGE, viewport.height - height - WINDOW_EDGE),
  }
}

// One notice of two lines with its action, and the padding of the stack.
const MIN_TOAST_ROOM = 120

const inToastBand = ({ left, width }, viewport) => left + width > viewport.width - TOAST_BAND

// How far up the toasts go so that they do not cover the assistant, in px. `boxes` are { left, top, width, height }.
// Only what stands where the toasts are counts, and what they would reach once they moved up.
export function toastLift(boxes, viewport) {
  let lift = 0
  const byBottom = [...boxes].sort((a, b) => (b.top + b.height) - (a.top + a.height))
  for (const box of byBottom) {
    const { top, height } = box
    const reached = top + height > viewport.height - lift - TOAST_STACK_HEIGHT
    if (inToastBand(box, viewport) && reached) lift = Math.max(lift, viewport.height - top)
  }
  return Math.round(Math.min(lift, viewport.height / 2))
}

// How tall the stack may get before it covers the assistant above it, in px. The stack scrolls from there on. Null when
// nothing is above, or when not even one notice would fit: a notice the person can read matters more than a free robot.
export function toastRoom(boxes, viewport, lift) {
  const floor = viewport.height - lift
  const above = boxes
    .filter((box) => inToastBand(box, viewport) && box.top + box.height <= floor)
    .map((box) => floor - box.top - box.height)
  const room = Math.round(Math.min(...above) - TOAST_OFFSET)
  return above.length > 0 && room >= MIN_TOAST_ROOM ? room : null
}
