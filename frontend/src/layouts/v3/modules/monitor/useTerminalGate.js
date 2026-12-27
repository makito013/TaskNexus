import { useCallback, useEffect, useRef, useState } from 'react'
import { panelKey } from './activityModel.js'

// A connected terminal that left the screen on the phone lets go after this long (it may only be a scroll past it).
export const RELEASE_OFF_SCREEN_MS = 3000

// The name of a panel in the gate. A grid bound to an id (LiveGrid `gridId`) names its panels after itself, so the same run
// in two grids is two slots; the grid of the monitor (one at a time on the page) uses the key of the panel alone.
export const slotOf = (gridId, key) => (gridId === null ? key : `${gridId}\n${key}`)

// The slots of one grid that hold a terminal which may connect, in the order of the panels: none while the grid is hidden,
// and not the ones that left the queue.
export function terminalSlotsOf({ gridId = null, panels, rowsByKey, queueReady, inView = true }) {
  if (!inView) return []
  return panels
    .filter((panel) => panel.kind === 'terminal' && (!queueReady || rowsByKey.has(panelKey(panel))))
    .map((panel) => slotOf(gridId, panelKey(panel)))
}

// The gate of the terminals of one SCREEN (C26.5, ADR-AUT-41): desktop and tablet connect them all; the phone connects ONE,
// by touch, and lets it go RELEASE_OFF_SCREEN_MS after it leaves the screen. A screen with one LiveGrid needs nothing (the
// grid makes its own gate); a screen with several calls this once and hands the result to every one (`gate`), with the
// slots of all of them in the order they are shown:
//   const gate = useTerminalGate({ phone, slots: shown.flatMap((grid) => terminalSlotsOf({ gridId: grid.id, ... })) })
//   phone: the same value the grids get; resetKey: when it changes, the connected terminal lets go (the active grid)
//   -> { isOpen(slot), connect(slot), onVisibleChange(slot, visible), onReadingChange(slot, reading) }
export function useTerminalGate({ phone, slots, resetKey = null }) {
  const [connectedSlot, setConnectedSlot] = useState(null)
  const visibleRef = useRef(new Map()) // slot -> on screen, as each terminal panel reports it
  const readingRef = useRef(new Map()) // slot -> its terminal is mounted and reading, as each panel reports it
  const connectedRef = useRef(null)
  const releaseTimerRef = useRef(null)
  // Decided while rendering, never in an effect: a commit with every gate closed would unmount the terminal that has to
  // stay connected across 767/768 (CA17). Falling to the phone keeps the first terminal (screen order) that is on screen
  // AND really reading (C144): a queued, waiting, blocked or gone terminal before it never takes its place.
  const [seenPhone, setSeenPhone] = useState(phone)
  const [seenResetKey, setSeenResetKey] = useState(resetKey)
  if (seenPhone !== phone) {
    setSeenPhone(phone)
    const kept = slots.find((slot) => readingRef.current.get(slot) === true && visibleRef.current.get(slot) !== false)
    setConnectedSlot(phone ? kept ?? null : null)
  } else if (connectedSlot !== null && (seenResetKey !== resetKey || !slots.includes(connectedSlot))) {
    // Another grid became active, the grid is hidden, or the connected panel left it: the slot lets go, so showing the grid
    // or pinning the same run again waits for a touch (CA16).
    setConnectedSlot(null)
  }
  if (seenResetKey !== resetKey) setSeenResetKey(resetKey)
  connectedRef.current = phone ? connectedSlot : null

  const stopReleaseTimer = useCallback(() => {
    clearTimeout(releaseTimerRef.current)
    releaseTimerRef.current = null
  }, [])
  const releaseLater = useCallback((slot) => {
    stopReleaseTimer()
    releaseTimerRef.current = setTimeout(() => {
      releaseTimerRef.current = null
      setConnectedSlot((current) => (current === slot ? null : current))
    }, RELEASE_OFF_SCREEN_MS)
  }, [stopReleaseTimer])
  const onVisibleChange = useCallback((slot, visible) => {
    visibleRef.current.set(slot, visible)
    if (slot !== connectedRef.current) return
    if (visible) stopReleaseTimer()
    else releaseLater(slot)
  }, [releaseLater, stopReleaseTimer])
  const onReadingChange = useCallback((slot, reading) => {
    readingRef.current.set(slot, reading)
  }, [])
  // A new connected terminal (or none): the timer of the previous one no longer applies.
  useEffect(() => {
    stopReleaseTimer()
    if (connectedRef.current !== null && visibleRef.current.get(connectedRef.current) === false) releaseLater(connectedRef.current)
  }, [connectedSlot, phone, releaseLater, stopReleaseTimer])
  useEffect(() => stopReleaseTimer, [stopReleaseTimer])

  return { isOpen: (slot) => !phone || connectedSlot === slot, connect: setConnectedSlot, onVisibleChange, onReadingChange }
}
