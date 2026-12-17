import { useEffect, useMemo, useRef, useState } from 'react'
import Button from '../../components/Button/Button.jsx'
import WaitingActions from '../automations/WaitingActions.jsx'
import { formatAgo } from '../automations/automationModel.js'
import { ROW_FILTERS, agentLabel, filterRows, isWaitingRow, originLabel, phoneOccurrence, rowKey, showsAutomationBadge } from './activityModel.js'
import { formatClock } from '../automations/runReasons.js'
import { serverNow } from '../automations/serverClock.js'
import ChainChip from './ChainChip.jsx'
import ActivityStateChip from './ActivityStateChip.jsx'
import { RowWarning } from './ActivityList.jsx'
import { useFocusRescue, useFocusReturn } from './focusReturn.js'
import ChatPanel from './ChatPanel.jsx'
import TerminalPanel from './TerminalPanel.jsx'

// One row of the phone queue: the whole-row button opens the item; a waiting run also gets its own "Ações" button
// (Design 5) right below it, a sibling and never nested in the row button, that folds the waiting actions open in the
// list. Esc inside the row closes them and gives the focus back to "Ações", as in the desktop queue.
function PhoneRow({ row, now, waiting, onOpen }) {
  const itemRef = useRef(null)
  const rowRef = useRef(null)
  const [open, setOpen] = useState(false)
  const waitingRow = isWaitingRow(row)
  const withActions = waitingRow && Boolean(waiting)
  const panelId = `v3-mon-phone-waiting-${String(rowKey(row)).replace(/[^A-Za-z0-9_-]/g, '_')}`
  // The run stopped waiting (a new attempt began, or it was cancelled): its actions go away with it, and the focus
  // that was on one of them goes back to the row button.
  useFocusReturn(itemRef, { targetRef: rowRef, when: waitingRow })
  useEffect(() => {
    if (!isWaitingRow(row)) setOpen(false)
  }, [row])
  const onKeyDown = (event) => {
    if (event.key === 'Escape' && open) {
      event.stopPropagation()
      setOpen(false)
      itemRef.current?.querySelector('[data-waiting-toggle]')?.focus()
    }
  }
  const when = formatAgo(row.started_at ?? row.ended_at, now)
  return (
    <li ref={itemRef} className="v3-mon-phone-item" data-focus-unit="" onKeyDown={onKeyDown}>
      <button ref={rowRef} type="button" className="v3-mon-phone-row" onClick={onOpen}>
        {row.warning ? (
          <span className="v3-mon-phone-row__state">
            <ActivityStateChip row={row} />
            <RowWarning code={row.warning} />
          </span>
        ) : <ActivityStateChip row={row} />}
        <span className="v3-mon-row__title v3-type-body-sm" title={row.title}>{row.title}</span>
        <span className="v3-type-caption v3-mon-muted">
          {showsAutomationBadge(row) ? 'Automação · ' : ''}{originLabel(row)}{phoneOccurrence(row) ? ` · ${phoneOccurrence(row)}` : ''}
          {waitingRow ? ` · Em espera${formatClock(row.next_attempt_at) ? ` · às ${formatClock(row.next_attempt_at)}` : ''}` : (when ? ` · ${when}` : '')}
        </span>
        <ChainChip row={row} />
      </button>
      {withActions ? (
        <Button variant="text" size="sm" className="v3-mon-touch" data-waiting-toggle aria-expanded={open} aria-controls={panelId} onClick={() => setOpen(!open)}>Ações</Button>
      ) : null}
      {withActions && open ? (
        <div id={panelId} className="v3-mon-row__actions">
          <WaitingActions run={row} actions={waiting.actions} notify={waiting.notify} stacked />
        </div>
      ) : null}
    </li>
  )
}

// The phone (<= 767 px): no grid, no checkboxes, no "Fixar". The queue is a list of whole-row buttons, and a row opens
// ONE item at a time with "Anterior" / "Próximo" over the filtered list. A manual terminal opens on its own screen.
export default function MobileMonitor({ status, rows, onRetry, onOpenChat, onOpenProcess, onSeeDenied, markedKey = null, waiting = null }) {
  const [filter, setFilter] = useState('all')
  const [query, setQuery] = useState('')
  const [openKey, setOpenKey] = useState(markedKey)
  const visible = useMemo(() => filterRows(rows, { filter, query }), [rows, filter, query])
  const index = openKey ? visible.findIndex((row) => rowKey(row) === openKey) : -1
  const now = serverNow()
  // The row or the open item that held the focus left (it no longer passes the filter): the focus goes to the title of
  // the queue. The queue and the open item are two different nodes (their keys), so leaving the item removes it.
  const viewRef = useRef(null)
  const titleRef = useRef(null)
  const release = useFocusRescue(viewRef, titleRef, [status, visible.map(rowKey).join('\n')])
  const openItem = (key) => {
    release()
    setOpenKey(key)
  }

  if (index >= 0) {
    const row = visible[index]
    const previous = visible[index - 1]
    const next = visible[index + 1]
    const id = `v3-mon-one-${index}`
    const caption = [originLabel(row), phoneOccurrence(row), agentLabel(row.agent_kind)].filter(Boolean).join(' · ')
    let panel
    if (row.panel === 'terminal') {
      panel = <TerminalPanel key={rowKey(row)} panelId={id} row={row} title={row.title} caption={caption} attemptId={row.refs?.attempt_id ?? null} agentName={agentLabel(row.agent_kind)} waiting={waiting} />
    } else if (row.panel === 'chat') {
      panel = (
        <ChatPanel
          key={rowKey(row)}
          panelId={id}
          row={row}
          title={row.title}
          caption={caption}
          sessionKey={row.refs?.chat_session_key ?? null}
          waiting={waiting}
          onOpenFull={() => onOpenChat(row.refs?.chat_session_key)}
          onSeeDenied={row.refs?.run_id ? () => onSeeDenied(row.refs.run_id) : null}
        />
      )
    } else {
      panel = (
        <div className="v3-mon-state">
          <p className="v3-type-body-sm">Este terminal abre na tela dele.</p>
          <Button variant="secondary" size="sm" className="v3-mon-touch" onClick={() => onOpenProcess(row)}>Abrir</Button>
        </div>
      )
    }
    return (
      <section key="item" ref={viewRef} className="v3-mon-one" data-focus-unit="" aria-label={`Item ${index + 1} de ${visible.length}`}>
        <Button variant="text" className="v3-mon-touch" onClick={() => openItem(null)}>← Fila</Button>
        {panel}
        <nav className="v3-mon-one__nav" aria-label="Trocar de item">
          <Button variant="secondary" className="v3-mon-touch" disabled={!previous} aria-label={previous ? `Anterior: ${previous.title}` : 'Anterior'} onClick={() => setOpenKey(rowKey(previous))}>Anterior</Button>
          <span className="v3-type-mono-sm">{index + 1} de {visible.length}</span>
          <Button variant="secondary" className="v3-mon-touch" disabled={!next} aria-label={next ? `Próximo: ${next.title}` : 'Próximo'} onClick={() => setOpenKey(rowKey(next))}>Próximo</Button>
        </nav>
      </section>
    )
  }

  let list
  if (status === 'loading') list = <p className="v3-type-body-sm" aria-busy="true">Carregando a fila…</p>
  else if (status === 'failed') {
    list = (
      <div className="v3-mon-state" role="alert">
        <p className="v3-type-body-sm"><b>Não consegui carregar a fila.</b></p>
        <Button variant="secondary" size="sm" className="v3-mon-touch" onClick={onRetry}>Tentar de novo</Button>
      </div>
    )
  } else if (visible.length === 0) {
    list = <p className="v3-type-body-sm">{rows.length === 0 ? 'Nada rodando agora.' : 'Nada nesta busca.'}</p>
  } else {
    list = (
      <ul className="v3-mon-rows v3-mon-rows--phone" aria-label="Itens da fila">
        {visible.map((row) => (
          <PhoneRow key={rowKey(row)} row={row} now={now} waiting={waiting} onOpen={() => openItem(rowKey(row))} />
        ))}
      </ul>
    )
  }

  return (
    <section key="queue" ref={viewRef} className="v3-mon-queue v3-mon-queue--phone" aria-labelledby="v3-mon-queue-title">
      <h2 ref={titleRef} id="v3-mon-queue-title" tabIndex={-1} className="v3-type-title-sm">Fila de atividade</h2>
      <p className="v3-type-caption v3-mon-muted">No celular você acompanha um de cada vez. A grade fica no tablet e no computador.</p>
      <div className="v3-mon-filters v3-mon-filters--scroll" role="group" aria-label="Filtrar a fila">
        {ROW_FILTERS.map((item) => (
          <button key={item.id} type="button" aria-pressed={filter === item.id} className={`v3-mon-filter v3-type-body-sm${filter === item.id ? ' v3-mon-filter--on' : ''}`} onClick={() => setFilter(item.id)}>
            {item.label}
          </button>
        ))}
      </div>
      <label className="v3-mon-search">
        <span className="v3-mon-sr-only">Buscar na fila</span>
        <input type="search" className="v3-type-body-sm" placeholder="Buscar na fila" value={query} onChange={(event) => setQuery(event.target.value)} />
      </label>
      {list}
    </section>
  )
}
