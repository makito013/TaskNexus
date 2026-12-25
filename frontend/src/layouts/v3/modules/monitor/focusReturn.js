// Keeps the keyboard focus when a control leaves the page under it (a run that stops waiting takes "Retentar agora"
// with it). The browser moves the focus to <body> before any effect runs, so `contains(document.activeElement)` cannot
// tell where it was: the container remembers it from its own focusin / focusout. Native listeners, because an event
// raised on a node that is being removed may not reach a React handler.
import { useCallback, useLayoutEffect, useRef } from 'react'
import { usePersonLeft } from '../../usePersonLeft.js'

// The marked unit is the element the focus is inside of, or null. `unitSelector` narrows it to a part of the container
// (a row of a list); without it the unit is the container itself.
function listen(container, markRef, unitSelector) {
  const onFocusIn = (event) => {
    markRef.current = unitSelector ? event.target.closest(unitSelector) : container
  }
  const onFocusOut = (event) => {
    const { target, relatedTarget } = event
    if (relatedTarget) {
      if (!container.contains(relatedTarget)) markRef.current = null
      return
    }
    // No destination: a real blur, or the node being removed or disabled. Only the first one lets go of the mark, and
    // that is known once the current task is over.
    queueMicrotask(() => {
      if (!target.isConnected || target.matches(':disabled')) return
      if (container.contains(document.activeElement)) return
      markRef.current = null
    })
  }
  container.addEventListener('focusin', onFocusIn)
  container.addEventListener('focusout', onFocusOut)
  return () => {
    container.removeEventListener('focusin', onFocusIn)
    container.removeEventListener('focusout', onFocusOut)
  }
}

function useFocusMark(containerRef, unitSelector = null) {
  const markRef = useRef(null)
  const attachedRef = useRef(null)
  // Every commit: the node behind the ref may have been replaced.
  useLayoutEffect(() => {
    const node = containerRef.current
    if (attachedRef.current?.node === node) return
    attachedRef.current?.detach()
    attachedRef.current = node ? { node, detach: listen(node, markRef, unitSelector) } : null
  })
  useLayoutEffect(() => () => {
    attachedRef.current?.detach()
    attachedRef.current = null
  }, [])
  // Several grids on one page: a control that left (or got disabled) keeps its mark, so a focus the person then takes to
  // another grid has to clear it, or this container would claim the focus the other grid loses later.
  usePersonLeft(containerRef, () => {
    markRef.current = null
  })
  return markRef
}

const isFocusLost = () => !document.activeElement || document.activeElement === document.body

// When `when` changes and took the focused control away, focuses `targetRef` (the container by default). A focus the
// person already moved elsewhere is never touched.
export function useFocusReturn(containerRef, { targetRef = containerRef, when }) {
  const markRef = useFocusMark(containerRef)
  const previousRef = useRef(when)
  useLayoutEffect(() => {
    if (previousRef.current === when) return
    previousRef.current = when
    if (markRef.current && isFocusLost()) targetRef.current?.focus()
  }, [when, targetRef, markRef])
}

// For what leaves the list as a whole: when `deps` change and the `[data-focus-unit]` that held the focus is gone,
// focuses `fallbackRef`. Returns `release()`, for a removal the person asked for, which must not move the focus later.
export function useFocusRescue(listRef, fallbackRef, deps) {
  const markRef = useFocusMark(listRef, '[data-focus-unit]')
  useLayoutEffect(() => {
    const unit = markRef.current
    if (!unit || unit.isConnected) return
    markRef.current = null
    if (isFocusLost()) fallbackRef.current?.focus()
  }, deps)
  return useCallback(() => {
    markRef.current = null
  }, [markRef])
}
