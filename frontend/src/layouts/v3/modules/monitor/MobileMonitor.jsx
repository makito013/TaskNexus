import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import Button from '../../components/Button/Button.jsx'
import WaitingActions from '../automations/WaitingActions.jsx'
import { formatAgo } from '../automations/automationModel.js'
import { MAX_PANELS, MAX_TERMINAL_PANELS, ROW_FILTERS, agentLabel, filterRows, isPinnable, isWaitingRow, originLabel, phoneOccurrence, rowKey, showsAutomationBadge } from './activityModel.js'
import { formatClock } from '../automations/runReasons.js'
import { serverNow } from '../automations/serverClock.js'
import ChainChip from './ChainChip.jsx'
import ActivityStateChip from './ActivityStateChip.jsx'
import { AllChatsToggle, OnlyOlderChats, RowWarning } from './ActivityList.jsx'
import { useFocusRescue, useFocusReturn } from './focusReturn.js'
import ChatPanel from './ChatPanel.jsx'
import TerminalPanel from './TerminalPanel.jsx'

// What the phone says when a row does not fit the active grid (nothing is pinned partially).
export function phonePinRefusal(code, gridName) {
  const grid = gridName ? `A grade “${gridName}”` : 'A grade'
  if (code === 'too_many_terminal_panels') return `${grid} já tem ${MAX_TERMINAL_PANELS} terminais. Solte algum antes de fixar outro.`
  if (code === 'too_many_panels') return `${grid} já tem ${MAX_PANELS} painéis. Solte algum antes de fixar outro.`
  if (code === 'layout_not_ready') return 'A grade ainda não foi carregada. Tente de novo quando ela aparecer.'
  return 'Não consegui mudar a grade agora. Tente de novo.'
}

// "Fixar na grade" ⇄ "Soltar": ONE button that changes its words, so the focus stays on it. A refusal shows below in a
// role="alert" block with "Abrir a grade".
//   pin: null (not pinnable) | { pinned, gridName, onPin(), onUnpin(), onOpenGrid() }
function PinToggle({ title, pin }) {
  const [refusal, setRefusal] = useState(null)
  const [busy, setBusy] = useState(false)
  const act = async () => {
    if (busy) return
    setBusy(true)
    const result = await (pin.pinned ? pin.onUnpin() : pin.onPin())
    setBusy(false)
    setRefusal(result?.ok ? null : phonePinRefusal(result?.code, pin.gridName))
  }
  const label = pin.pinned ? `Soltar “${title}” da grade “${pin.gridName}”` : `Fixar “${title}” na grade “${pin.gridName}”`
  return (
    <>
      <div className="v3-mon-phone-pin">
        {pin.pinned ? <span className="v3-mon-badge v3-type-caption">Na grade</span> : null}
        <Button variant="text" size="sm" className="v3-mon-touch" aria-label={label} aria-disabled={busy ? 'true' : undefined} onClick={act}>
          {pin.pinned ? 'Soltar' : 'Fixar na grade'}
        </Button>
      </div>
      {refusal ? (
        <div className="v3-mon-selbar__alert v3-mon-phone-refusal v3-type-body-sm" role="alert">
          <span>{refusal}</span>
          <button type="button" className="v3-mon-link v3-mon-touch" onClick={pin.onOpenGrid}>Abrir a grade</button>
        </div>
      ) : null}
    </>
  )
}

// One row of the phone queue: the whole-row button opens the item; a waiting run also gets its own "Ações" button
// (Design 5) right below it, a sibling and never nested in the row button, that folds the waiting actions open in the
// list. Esc inside the row closes them and gives the focus back to "Ações", as in the desktop queue. A row the grid takes
// has its own "Fixar na grade" / "Soltar", also a sibling of the row button.
function PhoneRow({ row, now, waiting, onOpen, pin = null }) {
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
    <li ref={itemRef} className="v3-mon-phone-item" data-focus-unit="" data-key={rowKey(row)} onKeyDown={onKeyDown}>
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
      {pin ? <PinToggle title={row.title} pin={pin} /> : null}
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

// The phone (<= 767 px): the "Fila" view. The queue is a list of whole-row buttons, each pinnable row with its own
// "Fixar na grade" / "Soltar"; a row opens ONE item at a time with "Anterior" / "Próximo" over the filtered list. A
// manual terminal opens on its own screen. The grid is the other view (MonitorScreen); its terminals connect by touch.
//   gridName: the active grid; pinnedKeys: Set of rowKey on it; onPin(row) / onUnpin(key) -> Promise<{ ok, code? }>
//   onOpenSheet(): the sheet of grids ("Trocar"); onOpenGrid(): the "Grade" view (from a refusal)
//   inView: this view is shown; the terminal of the open item connects only then (C143)
//   notice: what the grids say (GridNotice), so a change made on another device shows here too
export default function MobileMonitor({
  status, rows, onRetry, onOpenChat, onOpenProcess, onSeeDenied, markedKey = null, waiting = null,
  gridName = null, pinnedKeys = null, onPin = null, onUnpin = null, onOpenSheet = null, onOpenGrid = null, inView = true, notice = null,
  allChats = null, rowFilters = ROW_FILTERS,
}) {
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
  // Where the focus goes after the person opened an item (its panel title) or went back to the queue (the row it came
  // from, or the title of the queue): the control that had it leaves with the view.
  const focusAfterRef = useRef(null)
  const openItem = (key) => {
    release()
    focusAfterRef.current = key === null ? { to: 'row', key: openKey } : { to: 'item' }
    setOpenKey(key)
  }
  useLayoutEffect(() => {
    const target = focusAfterRef.current
    focusAfterRef.current = null
    const view = viewRef.current
    if (!target || !view) return
    let element
    if (target.to === 'item') element = view.querySelector('.v3-mon-panel__title') ?? view.querySelector('[data-item-back]')
    else {
      const item = [...view.querySelectorAll('[data-key]')].find((node) => node.dataset.key === target.key)
      element = item?.querySelector('.v3-mon-phone-row') ?? titleRef.current
    }
    element?.focus()
  }, [openKey])

  const pinOf = (row) => {
    if (!onPin || !onUnpin || !isPinnable(row)) return null
    const key = rowKey(row)
    return {
      pinned: Boolean(pinnedKeys?.has(key)),
      gridName: gridName ?? 'Grade',
      onPin: () => onPin(row),
      onUnpin: () => onUnpin(key),
      onOpenGrid,
    }
  }

  if (index >= 0) {
    const row = visible[index]
    const previous = visible[index - 1]
    const next = visible[index + 1]
    const id = `v3-mon-one-${index}`
    const caption = [originLabel(row), phoneOccurrence(row), agentLabel(row.agent_kind)].filter(Boolean).join(' · ')
    const pin = pinOf(row)
    let panel
    if (row.panel === 'terminal') {
      panel = <TerminalPanel key={rowKey(row)} panelId={id} row={row} title={row.title} caption={caption} attemptId={row.refs?.attempt_id ?? null} agentName={agentLabel(row.agent_kind)} waiting={waiting} connect={inView} />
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
          connect={inView}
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
        <div className="v3-mon-one__bar">
          <Button variant="text" className="v3-mon-touch" data-item-back="" onClick={() => openItem(null)}>← Fila</Button>
          {pin ? <PinToggle key={rowKey(row)} title={row.title} pin={pin} /> : null}
        </div>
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
  } else if (rows.length === 0 && allChats?.hidden > 0) {
    list = <OnlyOlderChats onShow={() => allChats.onChange(true)} />
  } else if (visible.length === 0) {
    list = <p className="v3-type-body-sm">{rows.length === 0 ? 'Nada rodando agora.' : 'Nada nesta busca.'}</p>
  } else {
    list = (
      <ul className="v3-mon-rows v3-mon-rows--phone" aria-label="Itens da fila">
        {visible.map((row) => (
          <PhoneRow key={rowKey(row)} row={row} now={now} waiting={waiting} pin={pinOf(row)} onOpen={() => openItem(rowKey(row))} />
        ))}
      </ul>
    )
  }

  return (
    <section key="queue" ref={viewRef} className="v3-mon-queue v3-mon-queue--phone" aria-labelledby="v3-mon-queue-title">
      <h2 ref={titleRef} id="v3-mon-queue-title" tabIndex={-1} className="v3-type-title-sm">Fila de atividade</h2>
      <p className="v3-type-caption v3-mon-muted">Toque numa linha para abrir um de cada vez. Fixe o que quiser ver junto na aba Grade.</p>
      {gridName && onOpenSheet ? (
        <div className="v3-mon-phone-target">
          <p className="v3-type-caption">Fixar vai para: <b>{gridName}</b></p>
          <Button variant="text" size="sm" className="v3-mon-touch" aria-haspopup="dialog" aria-label={`Trocar de grade. Atual: ${gridName}`} onClick={onOpenSheet}>Trocar</Button>
        </div>
      ) : null}
      {notice}
      <div className="v3-mon-filters v3-mon-filters--scroll" role="group" aria-label="Filtrar a fila">
        {rowFilters.map((item) => (
          <button key={item.id} type="button" aria-pressed={filter === item.id} className={`v3-mon-filter v3-type-body-sm${filter === item.id ? ' v3-mon-filter--on' : ''}`} onClick={() => setFilter(item.id)}>
            {item.label}
          </button>
        ))}
      </div>
      <label className="v3-mon-search">
        <span className="v3-mon-sr-only">Buscar na fila</span>
        <input type="search" className="v3-type-body-sm" placeholder="Buscar na fila" value={query} onChange={(event) => setQuery(event.target.value)} />
      </label>
      {allChats && status === 'ready' ? <AllChatsToggle allChats={allChats} /> : null}
      {list}
    </section>
  )
}
