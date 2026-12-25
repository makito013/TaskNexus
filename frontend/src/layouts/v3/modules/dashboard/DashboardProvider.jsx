import { createContext, useCallback, useContext, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { topModal } from '../../components/Dialog/modalStack.js'
import { useAnnounce } from '../../components/StatusAnnouncer/StatusAnnouncer.jsx'
import { useToast } from '../../components/Toast/toastContext.js'
import { focusAwayFromToast, isFocusLost, widgetMenuId, widgetTitleId } from './dashboardFocus.js'
import { dashboardText } from './dashboardText.js'
import { DEFAULT_DASHBOARD_LIMITS, useDashboardLayout } from './useDashboardLayout.js'

const REFUSED = Object.freeze({ ok: false, code: 'request_failed' })
const refuse = () => Promise.resolve(REFUSED)

// Without the provider: nothing loaded, no network, and every write fails.
const INERT = Object.freeze({
  status: 'loading',
  retrying: false,
  layouts: Object.freeze([]),
  limits: DEFAULT_DASHBOARD_LIMITS,
  watch: () => () => {},
  retry: () => Promise.resolve(),
  addGrid: refuse,
  addWaiting: refuse,
  move: () => Promise.resolve(),
  remove: () => Promise.resolve(),
  removePanels: () => Promise.resolve(),
  configure: refuse,
  addPanels: refuse,
  swapPanels: () => Promise.resolve(),
  refresh: refuse,
  onGridWrite: () => () => {},
})

// The most keys one "unpin" takes.
const UNPIN_BATCH = 12

const DashboardContext = createContext(INERT)

// The value of useDashboardLayout, where move(id, direction), remove(id) and removePanels(id, items) also tell the person
// how it went (a toast, an announcement, the focus) and a removal offers its "Desfazer".
//   removePanels(id, [{ key, title, panel }]); configure(id, changes)
//   addPanels(id, panels) -> the result (the dialog that asked says how it went)
//   swapPanels(id, { key, title } in, { key, title } out)
//   onGridWrite(listener) -> unsubscribe: listener(id, 'start' | 'end') around a write that changes what a grid shows
//   (id null: a new grid, 'end' only)
export const useDashboard = () => useContext(DashboardContext)

// Lives in the shell, above the screens: the "Desfazer" never expires and has to work after leaving the Dashboard.
export default function DashboardProvider({ children }) {
  const toast = useToast()
  const announce = useAnnounce()
  const tellRemovedRef = useRef(null)
  const dashboard = useDashboardLayout({ onLateRemoval: (layout) => tellRemovedRef.current(layout) })
  const latestRef = useRef(dashboard)
  latestRef.current = dashboard

  // { elementId, origin }: asked for after a write, once its list is on the page. Only a focus that is lost, or still on
  // `origin`, moves, and never to the page behind a modal: the dialog gives the focus back when it closes.
  const [focusRequest, setFocusRequest] = useState(null)
  useLayoutEffect(() => {
    if (!focusRequest || topModal()) return
    if (isFocusLost() || document.activeElement === focusRequest.origin) document.getElementById(focusRequest.elementId)?.focus()
  }, [focusRequest])

  const listenersRef = useRef(new Set())
  const onGridWrite = useCallback((listener) => {
    listenersRef.current.add(listener)
    return () => listenersRef.current.delete(listener)
  }, [])
  const emit = useCallback((id, phase) => {
    for (const listener of listenersRef.current) listener(id, phase)
  }, [])
  const writing = useCallback(async (id, write) => {
    emit(id, 'start')
    try {
      return await write()
    } finally {
      emit(id, 'end')
    }
  }, [emit])

  // The panels come back pinned, with the {kind, ref} read before they were removed.
  const offerPanelUndo = useCallback((id, items, message) => {
    const undo = async () => {
      const origin = focusAwayFromToast()
      const result = await writing(id, () => latestRef.current.pin(id, items.map((item) => item.panel)))
      if (result.ok) {
        announce(dashboardText.panelsRestored(items))
        setFocusRequest({ elementId: widgetTitleId(id), origin })
      } else if (result.code === 'gone' || result.code === 'layout_not_found') {
        toast.push({ text: dashboardText.panelsUndoGone, kind: 'error' })
      } else {
        offerPanelUndo(id, items, { text: dashboardText.panelsUndoFailed(items), kind: 'error' })
      }
    }
    toast.push({
      ...message, durationMs: null, action: { label: dashboardText.undo, onSelect: undo }, onClose: focusAwayFromToast,
    })
  }, [toast, announce, writing])

  const removePanels = useCallback(async (id, items) => {
    const origin = document.activeElement
    const removed = []
    await writing(id, async () => {
      for (let start = 0; start < items.length; start += UNPIN_BATCH) {
        const batch = items.slice(start, start + UNPIN_BATCH)
        const result = await latestRef.current.unpin(id, batch.map((item) => item.key))
        if (!result.ok) break
        removed.push(...batch)
      }
    })
    if (removed.length > 0) {
      setFocusRequest({ elementId: widgetTitleId(id), origin })
      // An item that left the read has nothing to be pinned from.
      const undoable = removed.filter((item) => item.panel)
      if (undoable.length > 0) offerPanelUndo(id, undoable, { text: dashboardText.panelsRemoved(removed), quiet: true })
      announce(undoable.length > 0 ? dashboardText.panelsRemovedSpeech(removed) : dashboardText.panelsRemoved(removed))
    }
    if (removed.length < items.length) toast.push({ text: dashboardText.panelsRemoveFailed, kind: 'error' })
  }, [toast, announce, writing, offerPanelUndo])

  const configure = useCallback((id, changes) => writing(id, () => latestRef.current.update(id, changes)), [writing])

  const addPanels = useCallback((id, panels) => writing(id, () => latestRef.current.pin(id, panels)), [writing])

  const swapPanels = useCallback(async (id, incoming, outgoing) => {
    const origin = document.activeElement
    const result = await writing(id, () => latestRef.current.swap(id, incoming.key, outgoing.key))
    if (result.ok) {
      announce(dashboardText.swapped(incoming.title, outgoing.title))
      setFocusRequest({ elementId: widgetTitleId(id), origin })
    } else toast.push({ text: dashboardText.swapFailed, kind: 'error' })
  }, [toast, announce, writing])

  const addGrid = useCallback(async (name, origins) => {
    const result = await latestRef.current.addGrid(name, origins)
    emit(null, 'end')
    return result
  }, [emit])

  // Each toast keeps the copy of its own widget, the only one left once the server deleted it: an undo that fails has to
  // offer the button again.
  const undoRef = useRef(null)
  const offerUndo = useCallback((layout, message) => {
    toast.push({
      ...message,
      durationMs: null,
      action: { label: dashboardText.undo, onSelect: () => undoRef.current(layout) },
      onClose: focusAwayFromToast,
    })
  }, [toast])

  undoRef.current = async (layout) => {
    const origin = focusAwayFromToast() // the pressed button leaves with its toast
    const result = await latestRef.current.restore(layout)
    emit(null, 'end')
    if (result.ok) {
      announce(result.existing ? dashboardText.alreadyThere : dashboardText.restored(result.layout.name))
      setFocusRequest({ elementId: widgetTitleId(result.layout.id), origin })
      return
    }
    const text = result.code === 'too_many_layouts'
      ? dashboardText.undoFull(layout.name, latestRef.current.limits.max_layouts)
      : dashboardText.undoFailed(layout.name)
    offerUndo(layout, { text, kind: 'error' })
  }

  const tellRemoved = useCallback((layout) => {
    offerUndo(layout, { text: dashboardText.removed(layout), quiet: true })
    announce(dashboardText.removedSpeech(layout))
  }, [announce, offerUndo])
  tellRemovedRef.current = tellRemoved

  const nameOf = (id) => latestRef.current.layouts.find((layout) => layout.id === id)?.name ?? ''

  const remove = useCallback(async (id) => {
    const name = nameOf(id)
    const result = await latestRef.current.remove(id)
    if (result.ok) tellRemoved(result.layout)
    else if (result.code === 'layout_not_found') toast.push({ text: dashboardText.goneElsewhere(name) })
    else if (result.code === 'layout_conflict') toast.push({ text: dashboardText.changedElsewhere(name), kind: 'error' })
    else if (result.code !== 'gone') toast.push({ text: dashboardText.removeFailed, kind: 'error' })
  }, [toast, tellRemoved])

  const move = useCallback(async (id, direction) => {
    const name = nameOf(id)
    const result = await latestRef.current.move(id, direction)
    if (result.ok) {
      announce(dashboardText.moved(result.layout.name, result.position, result.total))
      setFocusRequest({ elementId: widgetMenuId(id), origin: null })
    } else if (result.code === 'layout_not_found') toast.push({ text: dashboardText.goneElsewhere(name) })
    else if (result.code !== 'gone') toast.push({ text: dashboardText.moveFailed, kind: 'error' })
  }, [toast, announce])

  const value = useMemo(() => {
    const { status, retrying, layouts, limits, watch, retry, addWaiting, refresh } = dashboard
    return {
      status, retrying, layouts, limits, watch, retry, addGrid, addWaiting, move, remove, removePanels, configure, addPanels,
      swapPanels, refresh, onGridWrite,
    }
  }, [dashboard, addGrid, move, remove, removePanels, configure, addPanels, swapPanels, onGridWrite])

  return <DashboardContext.Provider value={value}>{children}</DashboardContext.Provider>
}
