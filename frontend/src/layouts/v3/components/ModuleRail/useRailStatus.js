import { useEffect, useMemo, useRef, useState } from 'react'
import { useArtifacts } from '../../../../hooks/useArtifacts.js'
import { useViewer } from '../../../../hooks/viewerState.jsx'
import { useTabHidden } from '../../hooks/useTabHidden.js'
import { INERT_ATTENTION, useAttention } from '../../sessions/useAttention.js'
import { markArtifactsSeenAt, markErrorsSeen, readArtifactsSeenAt, readErrorsSeen, subscribeRailSeen } from './railSeen.js'
import { newestArtifactAt, railStatusOf, unseenArtifacts, unseenErrors } from './railStatus.js'

const readMarks = () => ({ errors: readErrorsSeen(), artifactsAt: readArtifactsSeenAt() })

// The marks of the rail, redrawn when they change. The same object comes back while nothing did.
function useRailSeen() {
  const [marks, setMarks] = useState(readMarks)

  useEffect(() => {
    const update = () => setMarks((current) => {
      const next = readMarks()
      return JSON.stringify(next) === JSON.stringify(current) ? current : next
    })
    const stop = subscribeRailSeen(update)
    // Another reader may have written before this subscription.
    update()
    return stop
  }, [])

  return marks
}

// What each item of the module rail shows, as { [moduleId]: railStatusOf(...) }.
//   activeId: the module on the screen. While the tab is visible it is being looked at, and what it shows becomes seen.
export function useRailStatus(activeId) {
  const { pending = INERT_ATTENTION.pending } = useAttention()
  const viewer = useViewer()
  const { artifacts, reload } = useArtifacts({ clienteId: null, signal: viewer?.artifactsSignal ?? 0 })
  const marks = useRailSeen()
  const hidden = useTabHidden()
  const lookingAt = hidden ? null : activeId

  // The gallery reads its list when it opens: without this one, the rail would be older than what was just seen there.
  const previousIdRef = useRef(activeId)
  // The list held on entering. A failed read keeps it, so only a different one comes from a read made since then.
  const listAtEntryRef = useRef(null)
  useEffect(() => {
    const entered = previousIdRef.current !== activeId && activeId === 'artifacts'
    previousIdRef.current = activeId
    if (!entered) return
    listAtEntryRef.current = artifacts
    reload()
  }, [activeId, artifacts, reload])

  useEffect(() => {
    if (lookingAt === 'automations') markErrorsSeen(pending.problems)
  }, [lookingAt, pending, marks])

  // The first list that could be read is the baseline: what was there before is not news.
  useEffect(() => {
    if (artifacts === null) return
    const seenOnScreen = lookingAt === 'artifacts' && artifacts !== listAtEntryRef.current
    if (marks.artifactsAt === null || seenOnScreen) markArtifactsSeenAt(newestArtifactAt(artifacts))
  }, [artifacts, lookingAt, marks])

  // Zeroed while rendering, not by the effects above: the badge must not blink on the screen that shows it.
  const errors = lookingAt === 'automations' ? 0 : unseenErrors(pending.problems, marks.errors).length
  const news = lookingAt === 'artifacts' ? 0 : unseenArtifacts(artifacts ?? [], marks.artifactsAt).length
  const { projects, automations } = pending.requests

  return useMemo(
    () => ({
      projects: railStatusOf({ requests: projects }),
      automations: railStatusOf({ errors, requests: automations }),
      artifacts: railStatusOf({ news }),
    }),
    [projects, automations, errors, news],
  )
}
