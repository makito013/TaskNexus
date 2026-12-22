import { useEffect, useMemo, useRef, useState } from 'react'
import Button from '../../components/Button/Button.jsx'
import { DialogIcon } from '../../components/Dialog/Dialog.jsx'
import { formatAgo } from '../automations/automationModel.js'
import { rowWarningText } from '../automations/runReasons.js'
import { serverNow } from '../automations/serverClock.js'
import {
  MAX_PANELS, MAX_TERMINAL_PANELS, ROW_FILTERS, agentLabel, filterRows, isPinnable, isWaitingRow, oneRowPerKey, occurrenceNote, originLabel, rowKey, showsAutomationBadge, waitingSummary,
} from './activityModel.js'
import WaitingActions from '../automations/WaitingActions.jsx'
import ActivityStateChip from './ActivityStateChip.jsx'
import ChainChip from './ChainChip.jsx'
import { useFocusRescue, useFocusReturn } from './focusReturn.js'

// What the bar says when the marked rows do not fit the grid (nothing is pinned partially), or null when they fit.
export function pinProblem({ selectedRows, pinnedCount, pinnedTerminals }) {
  const terminals = selectedRows.filter((row) => row.panel === 'terminal').length
  if (terminals > 0 && pinnedTerminals + terminals > MAX_TERMINAL_PANELS) {
    const over = pinnedTerminals + terminals - MAX_TERMINAL_PANELS
    return `A grade comporta ${MAX_TERMINAL_PANELS} terminais. Você marcou ${terminals}${pinnedTerminals ? ` e a grade já tem ${pinnedTerminals}` : ''}. `
      + `Desmarque ${over} ou solte algum da grade.`
  }
  if (pinnedCount + selectedRows.length > MAX_PANELS) {
    return `A grade comporta ${MAX_PANELS} painéis. Desmarque ${pinnedCount + selectedRows.length - MAX_PANELS} ou solte algum da grade.`
  }
  return null
}

// The short warning of a run that ended "com avisos". The hidden comma makes it read after the chip as one sentence.
export function RowWarning({ code }) {
  const { short, title } = rowWarningText(code)
  return (
    <span className="v3-mon-warn v3-type-caption" title={title}>
      <span className="v3-mon-sr-only">, </span>
      <DialogIcon name="alert" size={12} />
      {short}
    </span>
  )
}

function Skeleton() {
  return (
    // Not a role="status": the screen keeps the one live region (MonitorScreen).
    <div aria-busy="true">
      <span className="v3-mon-sr-only">Carregando a fila…</span>
      <div aria-hidden="true" className="v3-mon-skeletons">
        {[0, 1, 2].map((index) => <div key={index} className="v3-mon-skeleton" />)}
      </div>
    </div>
  )
}

function SelectAll({ keys, selected, onChange }) {
  const ref = useRef(null)
  const count = keys.filter((key) => selected.has(key)).length
  const all = keys.length > 0 && count === keys.length
  const some = count > 0 && !all
  useEffect(() => {
    if (ref.current) ref.current.indeterminate = some
  }, [some])
  return (
    <label className="v3-mon-check v3-type-caption">
      <input ref={ref} type="checkbox" checked={all} disabled={keys.length === 0} onChange={(event) => onChange(keys, event.target.checked)} />
      Selecionar todas as visíveis
    </label>
  )
}

// The switch that also lists the older chats of a project, to organize the grid before starting them.
export function AllChatsToggle({ allChats }) {
  return (
    <label className="v3-mon-check v3-type-caption">
      <input type="checkbox" checked={allChats.checked} onChange={(event) => allChats.onChange(event.target.checked)} />
      Mostrar todos os chats
    </label>
  )
}

// The empty queue of a project that has only older chats.
export function OnlyOlderChats({ onShow }) {
  return (
    <div className="v3-mon-state">
      <p className="v3-type-body-sm"><b>Nenhum chat ativo ou recente.</b></p>
      <Button variant="text" size="sm" className="v3-mon-touch" onClick={onShow}>Mostrar todos os chats</Button>
    </div>
  )
}

function Row({ row, pinned, selected, marked, onToggle, onUnpin, onOpenProcess, now, waiting }) {
  const key = rowKey(row)
  const itemRef = useRef(null)
  const [open, setOpen] = useState(false)
  const isWaiting = isWaitingRow(row) && Boolean(waiting)
  const panelId = `v3-mon-waiting-${String(key).replace(/[^A-Za-z0-9_-]/g, '_')}`
  const summary = isWaitingRow(row) ? waitingSummary(row) : null
  // The row stopped waiting (a new attempt began, or it was cancelled): the panel of actions goes away with it, and
  // the focus that was on one of its controls goes to the row.
  useFocusReturn(itemRef, { when: isWaiting })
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
  useEffect(() => {
    if (marked) itemRef.current?.scrollIntoView?.({ block: 'nearest' })
  }, [marked])
  const when = formatAgo(row.started_at ?? row.ended_at, now)
  return (
    <li ref={itemRef} tabIndex={-1} className={`v3-mon-row${marked ? ' v3-mon-row--marked' : ''}${open ? ' v3-mon-row--open' : ''}`} data-key={key} data-focus-unit="" onKeyDown={onKeyDown}>
      <div className="v3-mon-row__lead">
        {pinned ? (
          <span className="v3-mon-row__pinned v3-type-caption">Na grade</span>
        ) : isPinnable(row) ? (
          <label className="v3-mon-row__check">
            <input type="checkbox" checked={selected} aria-label={`Selecionar ${row.title}`} onChange={() => onToggle(key)} />
          </label>
        ) : null}
      </div>
      <div className="v3-mon-row__main">
        <div className="v3-mon-row__top">
          <ActivityStateChip row={row} />
          <span className="v3-mon-row__title v3-type-body-sm" title={row.title}>{row.title}</span>
        </div>
        {row.warning ? <div className="v3-mon-row__warning"><RowWarning code={row.warning} /></div> : null}
        <p className="v3-mon-row__meta v3-type-caption">
          {showsAutomationBadge(row) ? <span className="v3-mon-badge">Automação</span> : null}
          <ChainChip row={row} />
          <span>{originLabel(row)}</span>
          {occurrenceNote(row) ? <span> · {occurrenceNote(row)}</span> : null}
          {row.agent_kind ? <span> · {agentLabel(row.agent_kind)}</span> : null}
          {summary ? <span> · {summary}</span> : when ? <span> · {when}</span> : null}
        </p>
      </div>
      <div className="v3-mon-row__trail">
        {isWaiting ? (
          <Button variant="text" size="sm" className="v3-mon-touch" data-waiting-toggle aria-expanded={open} aria-controls={panelId} onClick={() => setOpen(!open)}>Ações</Button>
        ) : null}
        {pinned ? <Button variant="text" size="sm" className="v3-mon-touch" aria-label={`Soltar ${row.title} da grade`} onClick={() => onUnpin(key)}>Soltar</Button> : null}
        {row.kind === 'process' && onOpenProcess ? (
          <Button variant="text" size="sm" className="v3-mon-touch" onClick={() => onOpenProcess(row)}>Abrir</Button>
        ) : null}
      </div>
      {isWaiting && open ? (
        <div id={panelId} className="v3-mon-row__actions">
          <WaitingActions run={row} actions={waiting.actions} notify={waiting.notify} stacked />
        </div>
      ) : null}
    </li>
  )
}

// The activity queue (h2 "Fila de atividade"): filters, search, a checkbox per row that can go to the grid and the bar
// with "Fixar (N)". At most 6 terminals in the grid: a selection that would pass it leaves "Fixar" aria-disabled with an
// alert, and nothing is pinned partially. A manual terminal is listed but opens on its own screen (phase 1).
//   rows: already in the fixed order; pinnedKeys: Set of rowKey on the grid; markedKey: the row the address asked for
//   gridName: the active grid, where "Fixar" sends the rows; onPin(rows) -> Promise<{ ok, code? }>; onUnpin(key); onOpenProcess(row)
export default function ActivityList({
  status, rows, error = null, pinnedKeys, pinnedTerminals, gridName = null, onPin, onUnpin, onRetry, onOpenProcess = null, markedKey = null, waiting = null,
  allChats = null, rowFilters = ROW_FILTERS,
}) {
  const [filter, setFilter] = useState('all')
  const [query, setQuery] = useState('')
  const [selected, setSelected] = useState(() => new Set(markedKey ? [markedKey] : []))
  const [refusal, setRefusal] = useState(null)
  // The queue already open when the address marks a row ("Abrir no monitor"): the row is marked too, not only in view.
  useEffect(() => {
    if (markedKey) setSelected((current) => (current.has(markedKey) ? current : new Set(current).add(markedKey)))
  }, [markedKey])
  const [busy, setBusy] = useState(false)
  const now = serverNow()

  const unique = useMemo(() => oneRowPerKey(rows), [rows])
  const visible = useMemo(() => filterRows(unique, { filter, query }), [unique, filter, query])
  // A row that left the queue with the focus inside (it ran and no longer passes the filter): the focus goes to the
  // title of the queue.
  const queueRef = useRef(null)
  const titleRef = useRef(null)
  useFocusRescue(queueRef, titleRef, [status, visible.map(rowKey).join('\n')])
  const byKey = useMemo(() => new Map(unique.map((row) => [rowKey(row), row])), [unique])
  // A marked row that went to the grid (or left the queue) is no longer marked.
  const selectedRows = [...selected].map((key) => byKey.get(key)).filter((row) => row && isPinnable(row) && !pinnedKeys.has(rowKey(row)))
  const problem = pinProblem({ selectedRows, pinnedCount: pinnedKeys.size, pinnedTerminals })
  const selectableVisible = visible.filter((row) => isPinnable(row) && !pinnedKeys.has(rowKey(row))).map(rowKey)

  const toggle = (key) => {
    setRefusal(null)
    setSelected((current) => {
      const next = new Set(current)
      if (next.has(key)) next.delete(key)
      else next.add(key)
      return next
    })
  }
  const selectAll = (keys, checked) => {
    setRefusal(null)
    setSelected((current) => {
      const next = new Set(current)
      keys.forEach((key) => (checked ? next.add(key) : next.delete(key)))
      return next
    })
  }
  const pin = () => {
    if (problem || selectedRows.length === 0 || busy) return
    setBusy(true)
    onPin(selectedRows).then((result) => {
      setBusy(false)
      if (result.ok) {
        setSelected(new Set())
        setRefusal(null)
      } else if (result.code === 'too_many_terminal_panels') setRefusal(`Esta grade já tem ${MAX_TERMINAL_PANELS} terminais.`)
      else if (result.code === 'too_many_panels') setRefusal(`Esta grade já tem ${MAX_PANELS} painéis.`)
      else if (result.code === 'layout_not_ready') setRefusal('A grade ainda não foi carregada. Tente de novo quando ela aparecer.')
      else setRefusal('Não consegui fixar agora. Tente de novo.')
    })
  }

  let list
  if (status === 'loading') list = <Skeleton />
  else if (status === 'failed') {
    list = (
      <div className="v3-mon-state" role="alert">
        <p className="v3-type-body-sm"><b>Não consegui carregar a fila.</b></p>
        <Button variant="secondary" size="sm" className="v3-mon-touch" onClick={onRetry}>Tentar de novo</Button>
      </div>
    )
  } else if (rows.length === 0 && allChats?.hidden > 0) {
    list = <OnlyOlderChats onShow={() => allChats.onChange(true)} />
  } else if (rows.length === 0) {
    list = (
      <div className="v3-mon-state">
        <p className="v3-type-body-sm"><b>Nada rodando agora.</b></p>
        <p className="v3-type-caption v3-mon-muted">Rode uma automação ou abra um chat para acompanhar aqui.</p>
      </div>
    )
  } else if (visible.length === 0) {
    list = (
      <div className="v3-mon-state">
        <p className="v3-type-body-sm">Nada nesta busca.</p>
        <Button variant="text" size="sm" className="v3-mon-touch" onClick={() => { setFilter('all'); setQuery('') }}>Limpar filtro</Button>
      </div>
    )
  } else {
    list = (
      <ul className="v3-mon-rows" aria-label="Itens da fila">
        {visible.map((row) => {
          const key = rowKey(row)
          return (
            <Row
              key={key}
              row={row}
              now={now}
              pinned={pinnedKeys.has(key)}
              selected={selected.has(key)}
              marked={key === markedKey}
              onToggle={toggle}
              onUnpin={onUnpin}
              onOpenProcess={onOpenProcess}
              waiting={waiting}
            />
          )
        })}
      </ul>
    )
  }

  return (
    <section ref={queueRef} className="v3-mon-queue" aria-labelledby="v3-mon-queue-title">
      <h2 ref={titleRef} id="v3-mon-queue-title" tabIndex={-1} className="v3-type-title-sm">Fila de atividade</h2>
      <div className="v3-mon-filters" role="group" aria-label="Filtrar a fila">
        {rowFilters.map((item) => (
          <button
            key={item.id}
            type="button"
            aria-pressed={filter === item.id}
            className={`v3-mon-filter v3-type-body-sm${filter === item.id ? ' v3-mon-filter--on' : ''}`}
            onClick={() => setFilter(item.id)}
          >
            {item.label}
          </button>
        ))}
      </div>
      <label className="v3-mon-search">
        <span className="v3-mon-sr-only">Buscar na fila</span>
        <input type="search" className="v3-type-body-sm" placeholder="Buscar na fila" value={query} onChange={(event) => setQuery(event.target.value)} />
      </label>
      {allChats && status === 'ready' ? <AllChatsToggle allChats={allChats} /> : null}
      {error && status === 'ready' ? <p className="v3-type-caption v3-mon-muted">A última atualização falhou. Tentando de novo…</p> : null}
      {status === 'ready' && rows.length > 0 ? <SelectAll keys={selectableVisible} selected={selected} onChange={selectAll} /> : null}
      {list}
      {selectedRows.length > 0 || refusal ? (
        <div className="v3-mon-selbar">
          <span className="v3-type-body-sm">{selectedRows.length} {selectedRows.length === 1 ? 'selecionada' : 'selecionadas'}</span>
          <Button
            variant="primary"
            size="sm"
            className="v3-mon-touch"
            aria-disabled={problem || selectedRows.length === 0 || busy ? 'true' : undefined}
            aria-describedby={problem ? 'v3-mon-pin-problem' : undefined}
            onClick={pin}
          >
            Fixar ({selectedRows.length})
          </Button>
          <Button variant="text" size="sm" className="v3-mon-touch" onClick={() => { setSelected(new Set()); setRefusal(null) }}>Limpar</Button>
          {gridName ? <p className="v3-mon-selbar__target v3-type-caption v3-mon-muted">Fixar vai para a grade “{gridName}”.</p> : null}
          {problem || refusal ? (
            <p id="v3-mon-pin-problem" className="v3-mon-selbar__alert v3-type-body-sm" role="alert">{problem ?? refusal}</p>
          ) : null}
        </div>
      ) : null}
    </section>
  )
}
