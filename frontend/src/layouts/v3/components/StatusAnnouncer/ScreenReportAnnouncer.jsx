import { useEffect, useRef } from 'react'
import { useAnnounce } from './StatusAnnouncer.jsx'

// A report counts only after this long without changing: switching chats shows the state of the previous one for a
// render, and a turn taken from the queue starts twice in a row.
export const REPORT_SETTLE_MS = 150

// What a report says, by value: screens hand in a new object on every change of an action.
export function reportKey(report) {
  if (!report) return null
  return JSON.stringify([report.moduleId, report.scope ?? null, report.message, report.turnKey ?? null])
}

// Says the reports that ask for it (`announce: true`, see IslandContext.jsx). A text is said again only after the
// screen reported something else; the start of a turn, once per turn.
export default function ScreenReportAnnouncer({ report }) {
  const announce = useAnnounce()
  const announcedKeyRef = useRef(null)
  const announcedTurnsRef = useRef(new Set())
  const key = reportKey(report)
  const speaks = Boolean(report?.announce)
  const message = report?.message
  const isTurn = report?.turnKey != null
  const loading = Boolean(report?.loading)

  // "Tentar de novo" that fails again is news, even when the read was too short to settle.
  useEffect(() => {
    if (loading) announcedKeyRef.current = null
  }, [loading])

  useEffect(() => {
    const timer = setTimeout(() => {
      if (key === announcedKeyRef.current) return
      announcedKeyRef.current = speaks ? key : null
      if (!speaks || (isTurn && announcedTurnsRef.current.has(key))) return
      if (isTurn) announcedTurnsRef.current.add(key)
      announce(message)
    }, REPORT_SETTLE_MS)
    return () => clearTimeout(timer)
  }, [key, speaks, isTurn, message, announce])

  return null
}
