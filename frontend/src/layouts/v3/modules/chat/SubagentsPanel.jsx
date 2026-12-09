import { forwardRef, useEffect, useRef, useState } from 'react'
import Button from '../../components/Button/Button.jsx'
import {
  backgroundWorkText,
  subagentDescription,
  subagentEndAnnouncement,
  subagentMetaText,
  subagentStateText,
  subagentsButtonLabel,
  subagentsSummary,
} from './chatLabels.js'

// The sub-agents of the conversation (fatia 4, read only): the entry button of the header and the folding strip
// between the notices and the thread (05-design-layout-t2 4.2-4.4, t3 2, t5 4). Nothing here talks to the server:
// everything comes from the log through the reducer (`state.subagents`).

export const SUBAGENTS_PANEL_ID = 'v3-chat-agents-panel'

// Now, ticking each second while something runs (the clock of a running row, like the turn indicator).
export function useNow(active) {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    if (!active) return undefined
    setNow(Date.now())
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [active])
  return now
}

function BranchIcon() {
  return (
    <svg viewBox="0 0 20 20" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
      <circle cx="6" cy="4.5" r="1.8" />
      <circle cx="6" cy="15.5" r="1.8" />
      <circle cx="14.5" cy="8" r="1.8" />
      <path d="M6 6.3v7.4M14.5 9.8c0 3-3.5 3.2-7 4.4" />
    </svg>
  )
}

// The header's way in: rendered only once the conversation had a sub-agent. The text (regular profile), the count
// and "{M} rodando" are always in the DOM; the stylesheet keeps the icon and a badge in the compact header.
export const SubagentsButton = forwardRef(function SubagentsButton({ entries, expanded, onToggle }, ref) {
  const running = entries.filter((entry) => entry.status === 'running').length
  return (
    <button
      ref={ref}
      type="button"
      className="v3-chat-agents-button"
      aria-label={subagentsButtonLabel(entries.length, running)}
      aria-expanded={expanded}
      aria-controls={SUBAGENTS_PANEL_ID}
      data-running={running > 0 ? 'true' : undefined}
      onClick={onToggle}
    >
      <BranchIcon />
      <span className="v3-chat-agents-button__label" aria-hidden="true">Subagentes</span>
      <span className="v3-chat-agents-button__count" aria-hidden="true">{entries.length}</span>
      {running > 0 ? <span className="v3-chat-agents-button__running" aria-hidden="true">{running} rodando</span> : null}
    </button>
  )
})

// The line over the composer while any sub-agent runs (card 334): without it a conversation whose main agent has
// finished its turn looks stopped while its sub-agents still work. The composer stays free; the line opens and
// closes the list, like the header's button. No live region: the end of each sub-agent is already announced once
// (SubagentsAnnouncer).
// Card 339: `shells` running in the background join the line; with no sub-agent there is no list to open, so the
// line is plain text.
export function SubagentsWorking({ count, shells = 0, expanded, onOpen }) {
  if (!count && !shells) return null
  const text = backgroundWorkText(count ?? 0, shells)
  return (
    <div className="v3-chat-working">
      <span className="v3-chat-working__dot" aria-hidden="true" />
      {count ? (
        <button
          type="button"
          className="v3-chat-working__open"
          aria-expanded={expanded}
          aria-controls={SUBAGENTS_PANEL_ID}
          onClick={onOpen}
        >
          {text}
        </button>
      ) : (
        <span className="v3-chat-working__text">{text}</span>
      )}
    </div>
  )
}

function SubagentRow({ entry, now, onOpen }) {
  return (
    <div role="listitem" className="v3-chat-agents__item">
      <button
        type="button"
        className="v3-chat-agents__row"
        data-agent-id={entry.id}
        data-status={entry.status}
        onClick={(event) => onOpen(entry.id, event.currentTarget)}
      >
        <span className="v3-chat-agents__line">
          <span className={`v3-chat-agents__mark v3-chat-agents__mark--${entry.status}`} aria-hidden="true" />
          <span className="v3-chat-agents__desc">{subagentDescription(entry)}</span>
          <span className={`v3-chat-agents__state v3-chat-agents__state--${entry.status}`}>{subagentStateText(entry, now)}</span>
        </span>
        <span className="v3-chat-agents__meta v3-type-caption">{subagentMetaText(entry)}</span>
      </button>
    </div>
  )
}

// The end of each sub-agent seen live is announced once (RNF-C03), whether the strip is open or not; what the
// replay brings back is history. Rendered by the screen beside the strip, never inside it (a hidden strip
// would silence it).
// The ends already there on the first live render are history too, even when the last replayed one landed in the
// same render as the end of the replay. Several ends in one render are read together, and a text equal to the one
// on screen gets a trailing no-break space so the region changes and is read again.
export function SubagentsAnnouncer({ entries, live }) {
  const seenRef = useRef(null)
  const [text, setText] = useState('')
  useEffect(() => {
    const ended = new Map(entries.filter((entry) => entry.status !== 'running').map((entry) => [entry.id, entry.status]))
    const previous = seenRef.current
    seenRef.current = live ? ended : null
    if (!live || previous === null) return
    // New ends, and a later end that changes one (a real end after "sem resposta" or after a provisional stop).
    const fresh = entries.filter((entry) => ended.has(entry.id) && previous.get(entry.id) !== entry.status)
    if (fresh.length === 0) return
    const next = fresh.map(subagentEndAnnouncement).join(' ')
    setText((current) => (current === next ? `${next} ` : next))
  }, [entries, live])
  return <div className="v3-chat-sr-only" role="status">{text}</div>
}

//   entries      ordered entries (running first, then the most recent)
//   loading      the replay is not over yet ("Carregando subagentes…")
//   queueCount   messages waiting for the next turn: the strip says so and gives the thread more room
//   hidden       the detail of one sub-agent is open: the strip stays mounted (scroll, rows) but out of view
//   onOpen(id, element)   a row opens the detail of its sub-agent
//   onCollapse()          "Recolher"
export default function SubagentsPanel({ entries, loading = false, queueCount = 0, hidden = false, onOpen, onCollapse }) {
  const running = entries.some((entry) => entry.status === 'running')
  const now = useNow(running && !hidden)

  let body
  if (loading) {
    body = <p className="v3-chat-agents__note v3-type-caption" aria-busy="true">Carregando subagentes…</p>
  } else if (entries.length === 0) {
    body = (
      <div className="v3-chat-agents__empty" role="status">
        <p className="v3-chat-agents__empty-title v3-type-body-sm">Nenhum subagente nesta conversa.</p>
        <p className="v3-chat-agents__note v3-type-caption">Quando o agente abrir um, ele aparece aqui.</p>
      </div>
    )
  } else {
    body = (
      <div className="v3-chat-agents__list" role="list" aria-label="Subagentes da conversa" tabIndex={0}>
        {entries.map((entry) => <SubagentRow key={entry.id} entry={entry} now={now} onOpen={onOpen} />)}
      </div>
    )
  }

  return (
    <section
      id={SUBAGENTS_PANEL_ID}
      className="v3-chat-agents"
      aria-label="Subagentes"
      data-queue={queueCount > 0 ? 'true' : undefined}
      hidden={hidden}
    >
      <div className="v3-chat-agents__head">
        <h2 className="v3-chat-agents__title v3-type-label">Subagentes</h2>
        {entries.length > 0 && !loading ? <span className="v3-chat-agents__summary v3-type-caption">{subagentsSummary(entries)}</span> : null}
        {queueCount > 0 ? <span className="v3-chat-agents__queue v3-type-caption">Na fila: {queueCount}</span> : null}
        {/* The control size (44 px) at every width: "44 em toque" (05-design-layout-t2 4.3), and a touch screen can be wide. */}
        <Button variant="text" className="v3-chat-agents__collapse" onClick={onCollapse}>Recolher</Button>
      </div>
      {body}
    </section>
  )
}
