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
})

const DashboardContext = createContext(INERT)

// The value of useDashboardLayout, where move(id, direction) and remove(id) also tell the person how it went (a toast,
// an announcement, the focus) and a removal offers its "Desfazer".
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
    const { status, retrying, layouts, limits, watch, retry, addGrid, addWaiting } = dashboard
    return { status, retrying, layouts, limits, watch, retry, addGrid, addWaiting, move, remove }
  }, [dashboard, move, remove])

  return <DashboardContext.Provider value={value}>{children}</DashboardContext.Provider>
}
