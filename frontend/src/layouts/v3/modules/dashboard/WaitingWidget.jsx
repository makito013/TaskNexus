import { useEffect, useMemo, useRef, useState } from 'react'
import Button from '../../components/Button/Button.jsx'
import { useAnnounce } from '../../components/StatusAnnouncer/StatusAnnouncer.jsx'
import { useAttention } from '../../sessions/useAttention.js'
import { useProjectsSessions } from '../../sessions/useProjectsSessions.js'
import { formatAgo } from '../automations/automationModel.js'
import { useNow } from '../automations/useNow.js'
import { useFocusReturn } from '../monitor/focusReturn.js'
import { dashboardText } from './dashboardText.js'

const ORIGIN_LABEL = { automations: 'Automações', projects: 'Projetos' }

// Who waits for an answer: the requests of the chats in the one list of the shell (useAttention), oldest first. The
// cards with questions (product `board`) are told by the assistant only.
export function useWaitingRequests() {
  const { items } = useAttention()
  return useMemo(() => items.filter((item) => item.type === 'request' && item.product !== 'board'), [items])
}

export function WaitingCount() {
  const { length } = useWaitingRequests()
  return length > 0 ? <span className="v3-dash-widget__count v3-type-caption">{length}</span> : null
}

function describe(item, now) {
  return [
    item.agentName === item.name ? null : item.agentName,
    ORIGIN_LABEL[item.product],
    item.projectName,
    formatAgo(item.since, now),
  ].filter(Boolean).join(' · ')
}

// The body of the "Esperando você" widget. It reads what the shell already polls and never writes: "Ver" opens the chat.
// The runs do not count for its state: they never give a request, only problems.
//   titleRef: the heading of the widget, where the focus goes when the control that had it leaves
export default function WaitingWidget({ titleRef }) {
  const items = useWaitingRequests()
  const { sources } = useAttention()
  const { goTo, refresh } = useProjectsSessions()
  const announce = useAnnounce()
  const now = useNow(items.length > 0)
  const [retrying, setRetrying] = useState(false)
  const bodyRef = useRef(null)

  const states = [sources.chats, sources.terminals]
  const failed = states.includes('failed')
  const loading = states.includes('loading')
  const failure = failed ? (items.length > 0 ? dashboardText.waitingPartial : dashboardText.waitingFailed) : null

  useFocusReturn(bodyRef, { targetRef: titleRef, when: JSON.stringify([failure, items.map((item) => item.id)]) })

  const retry = async () => {
    if (retrying) return
    setRetrying(true)
    await refresh()
    setRetrying(false)
  }

  // After the retry, over what is already on the page. New items are not said here: the assistant says them.
  const wasRetryingRef = useRef(false)
  useEffect(() => {
    if (wasRetryingRef.current && !retrying) announce(failure ?? dashboardText.waitingUpdated)
    wasRetryingRef.current = retrying
  }, [retrying, failure, announce])

  return (
    <div ref={bodyRef} className="v3-dash-waiting">
      {failure ? (
        <div className="v3-dash-waiting__failure">
          <p className="v3-type-body-sm">{failure}</p>
          <Button aria-disabled={retrying || undefined} aria-busy={retrying || undefined} onClick={retry}>
            {retrying ? dashboardText.retrying : dashboardText.retry}
          </Button>
        </div>
      ) : null}
      {!failure && items.length === 0 ? (
        <p className="v3-dash-muted v3-type-body-sm">{loading ? dashboardText.waitingLoading : dashboardText.waitingEmpty}</p>
      ) : null}
      {items.length > 0 ? (
        <ul className="v3-dash-waiting__list">
          {items.map((item) => (
            <li key={item.id} className="v3-dash-waiting__row">
              <div className="v3-dash-waiting__text">
                <p className="v3-dash-waiting__name v3-type-body">{item.name}</p>
                <p className="v3-dash-muted v3-type-caption">{describe(item, now)}</p>
              </div>
              <Button aria-label={dashboardText.seeLabel(item.name)} onClick={() => goTo(item.target)}>{dashboardText.see}</Button>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  )
}
