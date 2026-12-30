import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import AgentBubble from './bubbles/AgentBubble.jsx'
import SystemRow from './bubbles/SystemRow.jsx'
import UserBubble from './bubbles/UserBubble.jsx'
import OlderMessages from './OlderMessages.jsx'
import { flip } from '../../../../utils/flipAnimation.js'
import { elapsedLabel, turnMeta } from './chatLabels.js'
import { pageStart, placeCards, windowStart } from './threadWindow.js'

const STICK_DISTANCE_PX = 80
const FLIP_RECENT = 3
// How long the log stays quiet for a screen reader after older messages enter it: they are not news.
const QUIET_MS = 500

// "Respondendo · turno 0:42" / "Usando Bash · turno 0:42": a ticking clock, so it is NOT a live
// region (the end of the answer is announced once, by MessageList).
function TurnIndicator({ turn }) {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [])
  const what = turn.tool ? `Usando ${turn.tool}` : 'Respondendo'
  return (
    <div className="v3-chat-turn v3-type-caption">
      <span className="v3-chat-dots" aria-hidden="true"><i /><i /><i /></span>
      <span>{what} · turno {elapsedLabel(turn.startedAt, now)}</span>
    </div>
  )
}

// The thread: a scrolling area with a role="log" region that follows the end while the reader is near it and offers
// "Novas mensagens ↓" when they are reading above. A long conversation is drawn from an anchor on (`threadWindow.js`), with
// the button that loads the messages before it at the top, outside the log. Agent bubbles and rows are not animated on arrival; the
// user's own recent bubbles slide when they appear or change place (the queue, `utils/flipAnimation.js`).
//   renderCard(card) -> node: the screen decides how a permission card looks
//   messages: the whole conversation, whatever part of it is drawn
//   live: the replay is over (only then is a finished turn announced, and the start of what is drawn fixed)
//   onResend(text) / onResendDiscarded(text): "Enviar de novo" of a refused message / of a discarded one (a chat that
//          closed with messages waiting offers none until it is open again)
//   hidden: the detail of a sub-agent took the place of the thread; it stays mounted (scroll, stick-to-end) out of view
//   queue: the messages waiting for the next turn. They are NOT part of the flow (the running turn keeps
//          adding its bubbles at the end): they sit in a group at the very end of the log
export default function MessageList({
  messages,
  queue = [],
  toolsById,
  cards,
  turn,
  lastTurn,
  agentName,
  renderCard,
  onResend,
  onResendDiscarded,
  logRef,
  live = true,
  hidden = false,
}) {
  const ownRef = useRef(null)
  const scrollRef = logRef ?? ownRef
  const stuckRef = useRef(true)
  const [hasNew, setHasNew] = useState(false)
  const [announcement, setAnnouncement] = useState('')
  const [queueAnnouncement, setQueueAnnouncement] = useState('')
  const lastTurnRef = useRef(lastTurn)
  // The thread can be on screen before the replay ended (an opening cut short), and then the rest of the history lands
  // in the very render that turns `live` on: that render brings no news.
  const wasLiveRef = useRef(false)
  const queueCountRef = useRef(queue.length)
  const flipTopsRef = useRef(new Map())
  // What is drawn: `anchor` is where it starts and `opened` where it started when the conversation opened.
  const [view, setView] = useState({ anchor: undefined, opened: undefined })
  const start = windowStart(messages, view.anchor)
  const startId = start > 0 ? messages[start].id : null
  // Fixed once the opening is over, and again if the anchor is gone. Before that it would be a place in a conversation
  // still arriving, and all the rest would be drawn below it.
  if (live && view.anchor !== null && view.anchor !== startId) setView({ anchor: startId, opened: startId })
  const openedAt = view.opened ? Math.max(start, messages.findIndex((item) => item.id === view.opened)) : start
  const { byMessage, trailing } = useMemo(() => placeCards(messages, cards, openedAt), [messages, cards, openedAt])
  const listRef = useRef(null)
  const heldRef = useRef(null)
  const focusAfterLoadRef = useRef(null)
  const flipAnchorRef = useRef(undefined)
  const [loads, setLoads] = useState(0)
  const [quiet, setQuiet] = useState(false)
  // Only the bubbles that can still move are measured: the waiting ones and the last few of the thread (the one that
  // just left the queue is among them). A long conversation is not measured bubble by bubble at every delta.
  const flipIds = useMemo(() => {
    const recent = messages.filter((item) => item.kind === 'user').slice(-FLIP_RECENT).map((item) => item.id)
    return new Set([...recent, ...queue.map((item) => item.id)])
  }, [messages, queue])

  // What the reader is looking at stays where it is when messages enter above it: a row and its distance to the top of
  // the area are held from the click on. The code of the new messages is coloured later and may change their height, so the
  // place is kept until the reader scrolls. The browser's own anchoring is off meanwhile (Safari has none, and the two
  // would add up).
  const releasePlace = () => {
    if (!heldRef.current) return
    heldRef.current.observer?.disconnect()
    heldRef.current = null
    if (scrollRef.current) scrollRef.current.style.overflowAnchor = ''
  }
  // Whoever moved it (the reader, "Novas mensagens ↓", the end being followed), the place held is no longer the one.
  const hasScrolled = () => Math.abs(scrollRef.current.scrollTop - heldRef.current.scrollTop) > 1
  const keepPlace = () => {
    const held = heldRef.current
    const element = scrollRef.current
    if (!held || !element) return
    if (!held.row.isConnected || hasScrolled()) {
      releasePlace()
      return
    }
    const moved = held.row.getBoundingClientRect().top - element.getBoundingClientRect().top - held.offset
    if (Math.abs(moved) < 1) return
    element.scrollTop += moved
    held.scrollTop = element.scrollTop
    // The bubbles below moved as much: the next message must not slide them from where they were.
    flipTopsRef.current = new Map([...flipTopsRef.current].map(([id, top]) => [id, top + moved]))
  }
  const holdPlace = () => {
    releasePlace()
    const element = scrollRef.current
    const top = element.getBoundingClientRect().top
    const rows = [...listRef.current.querySelectorAll('[data-item-id]')]
    const row = rows.find((node) => node.getBoundingClientRect().bottom > top) ?? rows[rows.length - 1]
    if (!row) return
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(keepPlace)
    heldRef.current = { row, offset: row.getBoundingClientRect().top - top, scrollTop: element.scrollTop, observer }
    element.style.overflowAnchor = 'none'
    observer?.observe(listRef.current)
  }
  useEffect(() => releasePlace, []) // eslint-disable-line react-hooks/exhaustive-deps

  const loadOlder = (event) => {
    holdPlace()
    // The button may be gone after this: whoever used it with the focus on it goes to the message that was the first.
    if (document.activeElement === event.currentTarget) focusAfterLoadRef.current = startId
    const from = pageStart(messages, start)
    setView({ anchor: from > 0 ? messages[from].id : null, opened: view.opened ?? startId })
    setLoads((count) => count + 1)
    setQuiet(true)
  }

  // Before the two effects below, which read the scroll and the positions it corrects.
  useLayoutEffect(keepPlace, [messages, view.anchor]) // eslint-disable-line react-hooks/exhaustive-deps

  useLayoutEffect(() => {
    const id = focusAfterLoadRef.current
    if (id === null) return
    focusAfterLoadRef.current = null
    const row = [...listRef.current.querySelectorAll('[data-item-id]')].find((node) => node.getAttribute('data-item-id') === id)
    const message = row?.querySelector('article') ?? row
    if (!message) return
    message.tabIndex = -1
    message.focus({ preventScroll: true })
  }, [view.anchor])

  useEffect(() => {
    if (!quiet) return undefined
    const timer = setTimeout(() => setQuiet(false), QUIET_MS)
    return () => clearTimeout(timer)
  }, [quiet, loads])

  useLayoutEffect(() => {
    const element = scrollRef.current
    if (!element) return
    if (stuckRef.current) element.scrollTop = element.scrollHeight
    else setHasNew(true)
  }, [messages, cards, turn.running, scrollRef])

  // A message that changes place (it enters, climbs the queue, leaves it for the thread) slides there instead of
  // teleporting. Positions are in the coordinates of the content, so scrolling is not mistaken for a move. Older
  // messages entering above move every bubble: the positions are read again and nothing slides.
  useLayoutEffect(() => {
    const element = scrollRef.current
    if (!element) return
    const origin = element.getBoundingClientRect().top - element.scrollTop
    const previous = flipTopsRef.current
    const sameStart = flipAnchorRef.current === view.anchor
    flipAnchorRef.current = view.anchor
    const next = new Map()
    element.querySelectorAll('[data-flip-id]').forEach((node) => {
      const id = node.getAttribute('data-flip-id')
      const top = node.getBoundingClientRect().top - origin
      next.set(id, top)
      if (live && wasLiveRef.current && sameStart && previous.size > 0) flip(node, previous.get(id), top)
    })
    flipTopsRef.current = next
  }, [messages, queue, live, view.anchor, scrollRef])

  // The size of the queue is announced when the user's own send grows it, never when a turn consumes it. Any
  // other change of the size (a turn takes one, a discard or a close empties it) clears the region, so it
  // never keeps saying "N na fila" about a queue that is no longer that long.
  useEffect(() => {
    const count = queue.length
    const previous = queueCountRef.current
    if (live && count > previous && queue[count - 1]?.pending) setQueueAnnouncement(`${count} na fila`)
    else if (count !== previous) setQueueAnnouncement('')
    queueCountRef.current = count
  }, [queue, live])

  // The end of a reply is announced once: a NEW finished turn seen after the replay (a turn read back
  // from the log while the conversation opens is history, not news).
  useEffect(() => {
    if (live && wasLiveRef.current && lastTurn && lastTurn !== lastTurnRef.current) {
      if (!lastTurn.isError) setAnnouncement(`Resposta de ${agentName} concluída.`)
      else if (!lastTurn.interrupted) setAnnouncement(`A resposta de ${agentName} terminou com erro.`)
    }
    lastTurnRef.current = lastTurn
  }, [lastTurn, live, agentName])

  useEffect(() => {
    if (turn.running) setAnnouncement('')
  }, [turn.running])

  // After every effect that reads it.
  useEffect(() => {
    wasLiveRef.current = live
  }, [live])

  const onScroll = () => {
    const element = scrollRef.current
    stuckRef.current = element.scrollHeight - element.scrollTop - element.clientHeight <= STICK_DISTANCE_PX
    if (stuckRef.current) setHasNew(false)
    if (heldRef.current && hasScrolled()) releasePlace()
    // Reading a part of the conversation while the rest has not arrived: the rest must not take that part away.
    if (!stuckRef.current && view.anchor === undefined) setView({ anchor: startId, opened: startId })
  }

  const jumpToEnd = () => {
    const element = scrollRef.current
    stuckRef.current = true
    element.scrollTop = element.scrollHeight
    setHasNew(false)
  }

  const complete = view.anchor === null && Boolean(view.opened)
  const last = messages[messages.length - 1]
  const showIndicator = turn.running && !(last?.kind === 'agent' && last.streaming)
  const meta = !turn.running && last?.kind === 'agent' ? turnMeta(lastTurn) : ''

  const cardNode = (card) => (
    <div
      key={`card-${card.id}`}
      className="v3-chat-card"
      data-card-id={card.id}
      data-pending={card.status === 'pending' ? 'true' : undefined}
      tabIndex={-1}
    >
      {renderCard(card)}
    </div>
  )

  return (
    <div className="v3-chat-thread-wrap" hidden={hidden}>
      <div
        ref={scrollRef}
        className="v3-chat-thread"
        role="group"
        aria-label="Conversa"
        tabIndex={0}
        onScroll={onScroll}
      >
        <OlderMessages more={start > 0} complete={complete} onLoad={loadOlder} />
        <div
          ref={listRef}
          className="v3-chat-log"
          role="log"
          aria-live={quiet ? 'off' : 'polite'}
          aria-relevant="additions"
          aria-label="Mensagens do chat"
        >
          {messages.slice(start).map((item) => {
            if (item.kind === 'user') {
              return (
                <UserBubble
                  key={item.id}
                  message={item}
                  itemId={item.id}
                  flip={flipIds.has(item.id)}
                  onResend={item.status === 'discarded' ? onResendDiscarded : onResend}
                />
              )
            }
            if (item.kind === 'agent') {
              return (
                <div key={item.id} className="v3-chat-turnblock" data-item-id={item.id}>
                  <AgentBubble message={item} agentName={agentName} toolsById={toolsById} />
                  {(byMessage.get(item.id) ?? []).map(cardNode)}
                </div>
              )
            }
            return <SystemRow key={item.id} item={item} />
          })}
          {trailing.map(cardNode)}
          {showIndicator ? <TurnIndicator turn={turn} /> : null}
          {meta ? <p className="v3-chat-turnmeta v3-type-mono-sm">{meta}</p> : null}
          {queue.length > 0 ? (
            <section className="v3-chat-queue" aria-label="Mensagens na fila">
              <p className="v3-chat-queue__eyebrow v3-type-eyebrow">Na fila · {queue.length}</p>
              {queue.map((item, index) => <UserBubble key={item.id} message={item} queuePosition={index + 1} flip />)}
            </section>
          ) : null}
        </div>
      </div>
      <div className="v3-chat-sr-only" role="status">{announcement}</div>
      <div className="v3-chat-sr-only" role="status">{queueAnnouncement}</div>
      <div className="v3-chat-sr-only" role="status">
        {/* A new node per load: the same sentence twice in a row would not be announced again. */}
        {loads > 0 ? <span key={loads}>{complete ? 'Início da conversa.' : 'Mensagens anteriores carregadas.'}</span> : null}
      </div>
      {hasNew ? (
        <button type="button" className="v3-chat-jump" onClick={jumpToEnd}>Novas mensagens ↓</button>
      ) : null}
    </div>
  )
}
