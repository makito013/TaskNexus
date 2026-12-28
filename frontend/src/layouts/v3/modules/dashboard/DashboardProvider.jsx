import { createContext, useCallback, useContext, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { topModal } from '../../components/Dialog/modalStack.js'
import { useAnnounce } from '../../components/StatusAnnouncer/StatusAnnouncer.jsx'
import { useToast } from '../../components/Toast/toastContext.js'
import { focusAwayFromToast, isFocusLost, widgetMenuId, widgetTitleId } from './dashboardFocus.js'
import { dashboardText } from './dashboardText.js'
import { pinOutcome } from './gridModel.js'
import { panelKey } from '../monitor/activityModel.js'
import { DEFAULT_DASHBOARD_LIMITS, useDashboardLayout } from './useDashboardLayout.js'

const REFUSED = Object.freeze({ ok: false, code: 'request_failed' })
const refuse = () => Promise.resolve(REFUSED)

// The grid of the write was already out of the Dashboard, usually by another device.
const isGridGone = ({ code }) => code === 'gone' || code === 'layout_not_found'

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
  savedGrids: () => Promise.resolve(null),
  importSavedGrids: refuse,
  discardSavedGrids: refuse,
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

  // The "Desfazer" toasts of panels on screen: toast id -> { gridId, items }.
  const panelUndosRef = useRef(new Map())
  const offerPanelUndoRef = useRef(null)

  // A toast offers back only what is still out: what returned by another way leaves it.
  const settlePanelUndos = useCallback((gridId, panels) => {
    const back = new Set(panels.map(panelKey))
    for (const [toastId, offer] of [...panelUndosRef.current]) {
      const left = offer.items.filter((item) => !back.has(item.key))
      if (offer.gridId !== gridId || left.length === offer.items.length) continue
      panelUndosRef.current.delete(toastId)
      toast.dismiss(toastId)
      if (left.length > 0) offerPanelUndoRef.current(gridId, left, { text: dashboardText.panelsRemoved(left), quiet: true })
    }
  }, [toast])

  // The panels come back pinned, with the {kind, ref} read before they were removed.
  const offerPanelUndo = useCallback((id, items, message) => {
    let toastId = null
    const undo = async () => {
      panelUndosRef.current.delete(toastId)
      const origin = focusAwayFromToast()
      const panels = items.map((item) => item.panel)
      const result = await writing(id, () => latestRef.current.pin(id, panels))
      if (result.ok) {
        settlePanelUndos(id, panels)
        const outcome = pinOutcome(panels, result)
        // Back on screen needs no words on it; anything else does.
        if (outcome.waiting || outcome.gone) toast.push({ text: dashboardText.panelsBack(items, outcome) })
        else announce(dashboardText.panelsRestored(items))
        setFocusRequest({ elementId: widgetTitleId(id), origin })
      } else if (isGridGone(result)) {
        toast.push({ text: dashboardText.panelsUndoGone, kind: 'error' })
      } else {
        offerPanelUndo(id, items, { text: dashboardText.panelsUndoFailed(items), kind: 'error' })
      }
    }
    const onClose = () => {
      panelUndosRef.current.delete(toastId)
      focusAwayFromToast()
    }
    toastId = toast.push({ ...message, durationMs: null, action: { label: dashboardText.undo, onSelect: undo }, onClose })
    panelUndosRef.current.set(toastId, { gridId: id, items })
  }, [toast, announce, writing, settlePanelUndos])
  offerPanelUndoRef.current = offerPanelUndo

  // `grid key` of each panel being taken out: a second press on its button changes nothing.
  const removingRef = useRef(new Set())
  const removePanels = useCallback(async (id, asked) => {
    const items = asked.filter((item) => !removingRef.current.has(`${id} ${item.key}`))
    if (items.length === 0) return
    for (const item of items) removingRef.current.add(`${id} ${item.key}`)
    const origin = document.activeElement
    const removed = []
    let gone = false
    try {
      await writing(id, async () => {
        for (let start = 0; start < items.length; start += UNPIN_BATCH) {
          const batch = items.slice(start, start + UNPIN_BATCH)
          const result = await latestRef.current.unpin(id, batch.map((item) => item.key))
          if (!result.ok) {
            gone = isGridGone(result)
            break
          }
          removed.push(...batch)
        }
      })
    } finally {
      for (const item of items) removingRef.current.delete(`${id} ${item.key}`)
    }
    if (removed.length > 0) {
      setFocusRequest({ elementId: widgetTitleId(id), origin })
      // An item that left the read has nothing to be pinned from.
      const undoable = gone ? [] : removed.filter((item) => item.panel)
      if (undoable.length > 0) offerPanelUndo(id, undoable, { text: dashboardText.panelsRemoved(removed), quiet: true })
      announce(undoable.length > 0 ? dashboardText.panelsRemovedSpeech(removed) : dashboardText.panelsRemoved(removed))
    }
    if (removed.length < items.length) {
      toast.push({ text: gone ? dashboardText.panelsUndoGone : dashboardText.panelsRemoveFailed, kind: 'error' })
    }
  }, [toast, announce, writing, offerPanelUndo])

  const configure = useCallback((id, changes) => writing(id, () => latestRef.current.update(id, changes)), [writing])

  const addPanels = useCallback(async (id, panels) => {
    const result = await writing(id, () => latestRef.current.pin(id, panels))
    if (result.ok) settlePanelUndos(id, panels)
    return result
  }, [writing, settlePanelUndos])

  const swapPanels = useCallback(async (id, incoming, outgoing) => {
    const origin = document.activeElement
    const result = await writing(id, () => latestRef.current.swap(id, incoming.key, outgoing.key))
    if (result.ok) {
      announce(dashboardText.swapped(incoming.title, outgoing.title))
      setFocusRequest({ elementId: widgetTitleId(id), origin })
    } else toast.push({ text: isGridGone(result) ? dashboardText.panelsUndoGone : dashboardText.swapFailed, kind: 'error' })
  }, [toast, announce, writing])

  const addGrid = useCallback(async (name, origins) => {
    const result = await latestRef.current.addGrid(name, origins)
    emit(null, 'end')
    return result
  }, [emit])

  const importSavedGrids = useCallback(async (ids) => {
    const result = await latestRef.current.importSavedGrids(ids)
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
    const { status, retrying, layouts, limits, watch, retry, addWaiting, refresh, savedGrids, discardSavedGrids } = dashboard
    return {
      status, retrying, layouts, limits, watch, retry, addGrid, addWaiting, move, remove, removePanels, configure, addPanels,
      swapPanels, refresh, savedGrids, importSavedGrids, discardSavedGrids, onGridWrite,
    }
  }, [dashboard, importSavedGrids, addGrid, move, remove, removePanels, configure, addPanels, swapPanels, onGridWrite])

  return <DashboardContext.Provider value={value}>{children}</DashboardContext.Provider>
}
