import { flushSync } from 'react-dom'
import { PHONE_QUERY } from './modules/chat/viewport.js'
import './chatOpenTransition.css'

// Opening a chat from Projetos: the box of the list slides and narrows into the chats column while the conversation
// shows up beside it. The browser animates pictures of the two screens (View Transitions); the real elements are born
// at their final size, so the terminal measures itself once. The geometry is all in chatOpenTransition.css: this file
// measures, swaps the screen, says which mode it is and cleans up.
//
// data-v3-chat-open on <html>, only while it lasts:
//   inline  the list becomes the chats column
//   exit    no chats column on the screen (tablet, hidden panel, docked viewer): the list leaves by the left
//   phone   the conversation comes in from the right
const MODE_ATTRIBUTE = 'data-v3-chat-open'
const VARIABLES = {
  x: '--v3-chat-open-x',
  y: '--v3-chat-open-y',
  width: '--v3-chat-open-width',
  height: '--v3-chat-open-height',
  shift: '--v3-chat-open-shift',
  edge: '--v3-chat-open-edge',
}
const DURATION_TOKEN = '--v3-dur-slow'
const FALLBACK_DURATION_MS = 360
const GRACE_MS = 200

const SOURCE_LIST = '.v3-ws-chats .v3-folders__sheet'
const TARGET_LIST = '.v3-chat-list'
const SCROLLER = '.v3-main-column'
// Its list of sessions covers the chats: they are still in the page, but not what the person is looking at.
const MANAGE_DIALOG = '.v3-manage'

let current = null

// The part of the list that can be seen inside the scrolling column, or null when there is none.
function measureSource() {
  const list = document.querySelector(SOURCE_LIST)?.getBoundingClientRect()
  const column = document.querySelector(SCROLLER)?.getBoundingClientRect()
  if (!list || !column) return null
  const top = Math.max(list.top, column.top)
  const bottom = Math.min(list.bottom, column.bottom)
  if (bottom <= top || list.width <= 0) return null
  return { x: list.left, y: top, width: list.width, height: bottom - top, shift: list.top - top, edge: column.left }
}

function hasBox(selector) {
  const box = document.querySelector(selector)?.getBoundingClientRect()
  return Boolean(box && box.width > 0 && box.height > 0)
}

function durationMs() {
  const value = getComputedStyle(document.documentElement).getPropertyValue(DURATION_TOKEN).trim()
  const amount = Number.parseFloat(value)
  if (!Number.isFinite(amount)) return FALLBACK_DURATION_MS
  return value.endsWith('ms') ? amount : amount * 1000
}

// Only what this file wrote: the assistant keeps properties of its own in the style of <html>.
function clear() {
  const root = document.documentElement
  root.removeAttribute(MODE_ATTRIBUTE)
  for (const name of Object.values(VARIABLES)) root.style.removeProperty(name)
}

// The screen changed again (browser back, another opening): the pictures of the old change must not stay on top of it.
// The browser only ends the transition by itself when an element with a picture of its own goes away.
export function endChatOpenTransition() {
  current?.skipTransition()
}

// Runs `swap` (the navigation) with the transition, or at once when there is nothing to animate.
export function openChatWithTransition(swap) {
  const animates = typeof document.startViewTransition === 'function'
    && !window.matchMedia('(prefers-reduced-motion: reduce)').matches
    && !document.querySelector(MANAGE_DIALOG)
  const source = animates ? measureSource() : null
  if (!source) {
    swap()
    return
  }

  const root = document.documentElement
  const phone = window.matchMedia(PHONE_QUERY).matches
  for (const [key, name] of Object.entries(VARIABLES)) root.style.setProperty(name, `${source[key]}px`)
  root.setAttribute(MODE_ATTRIBUTE, phone ? 'phone' : 'inline')

  let timer = null
  const transition = document.startViewTransition(() => {
    flushSync(swap)
    if (current !== transition) return
    if (!phone && !hasBox(TARGET_LIST)) root.setAttribute(MODE_ATTRIBUTE, 'exit')
    // The page takes no clicks while the pictures are up: they never stay longer than this.
    timer = setTimeout(() => transition.skipTransition(), durationMs() + GRACE_MS)
  })
  current = transition
  window.addEventListener('popstate', endChatOpenTransition)

  // A skipped transition (resize, another navigation, hidden tab) rejects `ready`; the screen is already the new one.
  transition.ready.catch(() => {})
  const finish = () => {
    clearTimeout(timer)
    if (current !== transition) return
    current = null
    window.removeEventListener('popstate', endChatOpenTransition)
    clear()
  }
  transition.finished.then(finish, finish)
}
