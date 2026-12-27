import { useEffect, useRef } from 'react'
import { useAnnounce } from '../../components/StatusAnnouncer/StatusAnnouncer.jsx'
import ScheduleBlock from '../monitor/ScheduleBlock.jsx'
import { useFocusReturn } from '../monitor/focusReturn.js'
import { useActivity } from '../monitor/useActivity.js'
import '../monitor/Monitor.css'
import { useAutomationsData } from './AutomationsContext.jsx'

// The missed occurrences the server reports in `schedules[].last_run`, keyed by (automation, occurrence): the first ready
// read is only the base and announces nothing; several new ones in one read become one sentence with a count.
export function newMissedOccurrences(schedules, seen) {
  const fresh = []
  for (const item of schedules ?? []) {
    const last = item.last_run
    if (!last || last.failure_kind !== 'schedule_missed') continue
    const key = `${item.automation_id}:${last.occurrence_at ?? last.id}`
    if (!seen.has(key)) {
      seen.add(key)
      fresh.push(item)
    }
  }
  return fresh
}

export function missedSentence(fresh) {
  if (fresh.length === 0) return null
  if (fresh.length === 1) return `${fresh[0].name}: um horário foi perdido e não rodou.`
  return `${fresh.length} horários foram perdidos e não rodaram.`
}

// "Agendamentos", above the runs: the automations of time, when each fires next and what its last fire did. A time that
// was missed while the screen is open is said once.
export default function AutomationSchedules() {
  const { go, toast, scheduleInfo } = useAutomationsData()
  const { status, schedules, refetch } = useActivity({ source: 'automations' })
  const announce = useAnnounce()
  const seenRef = useRef(null)

  useEffect(() => {
    if (!schedules) return
    const firstRead = seenRef.current === null
    seenRef.current ??= new Set()
    const sentence = missedSentence(newMissedOccurrences(schedules, seenRef.current))
    if (sentence && !firstRead) announce(sentence)
  }, [schedules, announce])

  // The question of a failed read stays while it is asked again, so the button keeps the focus until there is an answer.
  const failedRef = useRef(false)
  if (status !== 'loading') failedRef.current = status === 'failed'
  const failed = failedRef.current
  const blockRef = useRef(null)
  useFocusReturn(blockRef, { when: failed })
  return (
    <div ref={blockRef} tabIndex={-1}>
      {failed ? (
        <div className="v3-mon-state">
          <p className="v3-type-body-sm">Não consegui carregar os agendamentos.</p>
          <button type="button" className="v3-mon-link v3-mon-touch" onClick={refetch}>Tentar de novo</button>
        </div>
      ) : (
        <ScheduleBlock
          schedules={schedules}
          onOpenAutomation={(id) => go(id == null ? '/automations' : `/automations/${id}`)}
          onCreate={() => go('/automations/new')}
          scheduleInfo={scheduleInfo}
          toast={toast}
        />
      )}
    </div>
  )
}
