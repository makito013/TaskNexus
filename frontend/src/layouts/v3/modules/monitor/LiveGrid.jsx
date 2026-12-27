import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { DialogIcon } from '../../components/Dialog/Dialog.jsx'
import Chip from '../../components/Chip/Chip.jsx'
import { IdScopeProvider, idToken, scopedId } from '../../idScope.js'
import { MAX_TERMINAL_PANELS, agentLabel, countTerminals, panelKey, rowCaption } from './activityModel.js'
import ChatPanel from './ChatPanel.jsx'
import { useFocusReturn } from './focusReturn.js'
import GridManageBar from './GridManageBar.jsx'
import GridNameDialog from './GridNameDialog.jsx'
import GridNotice from './GridNotice.jsx'
import GridTabs, { GRID_PANEL_ID, gridTabId } from './GridTabs.jsx'
import PanelHeader from './PanelHeader.jsx'
import PanelsPerRowControl from './PanelsPerRowControl.jsx'
import TerminalPanel from './TerminalPanel.jsx'
import { gridText } from './useMonitorLayout.js'
import { slotOf, terminalSlotsOf, useTerminalGate } from './useTerminalGate.js'

export { RELEASE_OFF_SCREEN_MS } from './useTerminalGate.js'

export const MIN_PANEL_WIDTH = 300

// The columns the grid really draws: the chosen amount, unless the width does not hold that many 300 px panels. An
// unmeasured width (0) keeps the choice.
export function effectiveColumns(chosen, width) {
  if (!width) return chosen
  return Math.max(1, Math.min(chosen, Math.floor(width / MIN_PANEL_WIDTH)))
}

// `absent`: the element is not on the page now (it is measured when it comes back).
function useWidth(ref, absent) {
  const [width, setWidth] = useState(0)
  useEffect(() => {
    const element = ref.current
    if (!element) return undefined
    setWidth(element.clientWidth)
    if (typeof ResizeObserver === 'undefined') return undefined
    const observer = new ResizeObserver(() => setWidth(element.clientWidth))
    observer.observe(element)
    return () => observer.disconnect()
  }, [ref, absent])
  return width
}

const NO_SLOTS = []
const NO_PANELS = []

const domId = (key) => `v3-mon-panel-${idToken(key)}`

// Where the focus of the bar goes: the open tab (desktop, tablet) or the grid selector (phone).
const ACTIVE_TAB = '[role="tab"][aria-selected="true"], [data-grid-selector]'

const panelWord = (count) => `${count} ${count === 1 ? 'painel' : 'painéis'}`

// The phone's grid selector: a wide button that opens the sheet of grids (GridSheet).
function GridSelector({ active, ready, onOpen }) {
  const name = active?.name ?? '…'
  return (
    <button
      type="button"
      className="v3-mon-gselect v3-type-body-sm"
      data-grid-selector=""
      aria-haspopup="dialog"
      aria-disabled={ready ? undefined : 'true'}
      aria-label={active ? `Trocar de grade. Atual: ${active.name}, ${panelWord(active.panels.length)}` : 'Trocar de grade'}
      onClick={() => {
        if (ready) onOpen?.()
      }}
    >
      <span className="v3-mon-gselect__name">Grade: {name}</span>
      <span className="v3-mon-gselect__action" aria-hidden="true">Trocar ▾</span>
    </button>
  )
}

// A pinned item the queue no longer lists (it left the 48 h window): nothing connects, nothing is deleted on its own, the
// person decides with "Soltar".
export function DeadPanel({ panelId, title, onUnpin, hint = 'Solte o painel para limpar a grade.' }) {
  return (
    <article className="v3-mon-panel v3-mon-panel--dead" aria-labelledby={`${panelId}-title`}>
      <PanelHeader id={`${panelId}-title`} row={null} title={title} caption={null} chip={<Chip tone="neutral">Fora da fila</Chip>} onUnpin={onUnpin} />
      <div className="v3-mon-panel__body">
        <p className="v3-mon-panel__empty v3-type-body-sm">Este item saiu da janela de 48 horas da fila. {hint}</p>
      </div>
    </article>
  )
}

// A live grid: the pinned panels in the order they were pinned, as many per row as this device chose (and the width holds).
// A `<ul>` of `<li><article>`; no panel animates its size. By default it is the grid of the monitor: the ACTIVE saved grid,
// with the tabs, the actions and the notices of all of them.
//   grids: what useMonitorLayout returns (the one writer); announce(sentence): the status region of the screen
//   rowsByKey: the rows of the activity by rowKey; queueReady: the queue was read (a pinned item missing from a read
//   queue is "Fora da fila"; before that it is only not known yet)
//   phone: the "Grade" view of the phone (one column, a selector instead of the tabs, terminals by touch); inView: the
//   grid is shown (false on the phone's "Fila" view, where the grid stays mounted but hidden); onOpenSheet(): the sheet
//   of grids; onGoToQueue(): the "Fila" view
//
// Several grids on one page: one LiveGrid per grid, each bound to its own by `gridId` and named by it, whichever is active.
// The host keeps ONE useMonitorLayout and ONE useActivity, and what belongs to all the grids at once is the host's: tabs,
// create, rename, move and delete, the notices and the undo with their announcements, and the focus when a grid is deleted
// elsewhere (a bound grid that is gone draws nothing, it never becomes another one). When the grids could not be read, each
// bound grid says it and offers "Tentar de novo"; saying it aloud is the host's (N grids would say it N times).
//   gridId: the grid (null: the active one); onUnpin(key, gridId) then says which one the panel leaves
//   idScope: what sets the ids of this copy apart, unique on the page (by default made here); only with `gridId`
//   gate: the useTerminalGate of the host, the same for every grid (the phone connects ONE terminal on the whole page)
//   embedded: the grid is the body of a host frame that already names it: no head of its own and no "fixados" line
//   emptyContent: what an empty bound grid shows instead of "Nenhum painel nesta grade."
//   renderPanel(panel, row, { panelId, title, caption, onUnpin }): the host's own panel, or null for the default one
//
// The gate of every terminal panel is useTerminalGate, and only it (C26.5, ADR-AUT-41): desktop and tablet connect them all;
// the phone connects ONE, by touch, lets it go 3 s after it leaves the screen, and none while the grid is hidden.
// Every slot of the head is `condition ? <A/> : null` in the same place, so the chain down to each panel is the same
// element at every width and crossing 767/768 never remounts a terminal (C142).
export default function LiveGrid({
  grids, announce, rowsByKey, queueReady = true, panelsPerRow, onPanelsPerRowChange, onUnpin, onOpenChat, onSeeDenied, waiting = null,
  phone = false, inView = true, onOpenSheet = null, onGoToQueue = null, gridId = null, idScope = null, gate = null,
  embedded = false, emptyContent = null, renderPanel = null,
}) {
  const { status, layouts, limits, activeId, busy } = grids
  const bound = gridId !== null
  const active = bound ? layouts.find((item) => item.id === gridId) ?? null : grids.active
  const panels = bound ? active?.panels ?? NO_PANELS : grids.panels
  const notice = bound ? null : grids.notice
  const undo = bound ? null : grids.undo
  const gone = bound && status === 'ready' && !active
  const unread = bound && status === 'failed'
  const ownScope = useId()
  const scope = bound ? idToken(idScope ?? ownScope) : ''
  const gridRef = useRef(null)
  const barRef = useRef(null)
  const tabPanelRef = useRef(null)
  const focusTabRef = useRef(false)
  // Id of the grid the rename dialog was opened on (null = closed): a write made for it never lands on another grid (C26.4).
  const [renamingId, setRenamingId] = useState(null)
  const width = useWidth(gridRef, gone)
  const columns = effectiveColumns(phone ? 1 : panelsPerRow, width)

  // A screen with several grids shares one gate; alone, the grid makes its own (idle while the shared one is given).
  const ownGate = useTerminalGate({
    phone,
    slots: gate ? NO_SLOTS : terminalSlotsOf({ gridId, panels, rowsByKey, queueReady, inView }),
    resetKey: bound ? null : activeId,
  })
  const terminalGate = gate ?? ownGate
  const terminals = countTerminals(panels)
  const ready = status === 'ready' && active
  const deadCount = queueReady ? panels.filter((panel) => !rowsByKey.has(panelKey(panel))).length : 0
  const atCap = layouts.length >= limits.max_layouts
  const onlyOne = layouts.length <= 1

  // The open tab of the bar, for the places that hand the focus to it.
  const activeTab = useMemo(() => ({ get current() { return barRef.current?.querySelector(ACTIVE_TAB) ?? null } }), [])
  useLayoutEffect(() => {
    if (!focusTabRef.current) return
    focusTabRef.current = false
    activeTab.current?.focus()
  }, [activeId, activeTab])
  // The grid the person was in was deleted elsewhere: the focus that was inside it goes to the tab of the neighbour.
  useFocusReturn(tabPanelRef, { targetRef: activeTab, when: notice?.kind === 'deleted_elsewhere' ? notice.id : null })

  useEffect(() => {
    if (notice?.speech) announce(notice.speech)
  }, [notice?.id])
  // The grid of the open rename dialog is gone (deleted elsewhere). The dialog already closes in the render (its `grid`
  // is null, so GridNameDialog renders nothing and nothing is written); this effect only clears the id, so the dialog
  // cannot reopen if the same id ever comes back.
  useEffect(() => {
    if (renamingId !== null && ready && !layouts.some((item) => item.id === renamingId)) setRenamingId(null)
  }, [renamingId, ready, layouts])
  const refusal = undo?.refusal ?? null
  useEffect(() => {
    if (refusal?.speech) announce(refusal.speech)
  }, [refusal])

  // A write that changes the active grid asks for the focus on its tab; a refusal takes the request back.
  const withTabFocus = useCallback(async (action) => {
    focusTabRef.current = true
    const result = await action()
    if (!result.ok) focusTabRef.current = false
    return result
  }, [])

  const select = (id) => {
    if (id === activeId) return
    const grid = layouts.find((item) => item.id === id)
    grids.select(id)
    if (grid) announce(gridText.opened(grid.name, grid.panels.length))
  }
  const create = async () => {
    if (atCap) {
      announce(gridText.tooManyLayouts(limits.max_layouts))
      return
    }
    const result = await withTabFocus(() => grids.create())
    if (result.ok) announce(gridText.created(result.layout.name))
    else if (result.code === 'too_many_layouts') announce(gridText.tooManyLayouts(limits.max_layouts))
  }
  const move = async (direction) => {
    const id = active.id
    const result = await grids.move(id, direction)
    if (!result.ok || !result.layouts) return
    const position = result.layouts.findIndex((item) => item.id === id) + 1
    announce(gridText.moved(result.layout.name, position, result.layouts.length))
  }
  const remove = async () => {
    const result = await withTabFocus(() => grids.remove(active.id))
    if (result.ok) announce(gridText.deleted(result.layout.name))
  }
  const undoRemove = async () => {
    const result = await withTabFocus(() => grids.undoRemove())
    if (result.ok) announce(gridText.restored(result.layout.name))
  }
  const renameTo = (name) => grids.rename(renamingId, name)

  if (gone) return null
  const titleId = scopedId(scope, 'v3-mon-grid-title')
  const tabbed = !phone && !bound

  return (
    <IdScopeProvider value={scope}>
      <section
        className={`v3-mon-grid${phone ? ' v3-mon-grid--phone' : ''}`}
        aria-labelledby={embedded ? undefined : titleId}
        aria-label={embedded ? active?.name : undefined}
      >
        {embedded ? null : (
          <div className="v3-mon-grid__head">
            <h2 id={titleId} tabIndex={-1} className="v3-mon-grid__title v3-type-title-sm">{(bound && active?.name) || 'Grade ao vivo'}</h2>
            {phone || !onPanelsPerRowChange ? null : <PanelsPerRowControl value={panelsPerRow} onChange={onPanelsPerRowChange} />}
          </div>
        )}
        <GridNotice
          notice={notice}
          undo={undo}
          onDismissNotice={grids.dismissNotice}
          onRetry={grids.retry}
          onUndo={undoRemove}
          onDismissUndo={grids.dismissUndo}
        />
        {bound ? null : (
          <div ref={barRef} className="v3-mon-gbar">
            {phone ? (
              <GridSelector active={active} ready={Boolean(ready)} onOpen={onOpenSheet} />
            ) : (
              <GridTabs status={status} layouts={layouts} activeId={activeId} limits={limits} onSelect={select} onCreate={create} />
            )}
            {ready && !phone ? (
              <GridManageBar active={active} layouts={layouts} busy={busy} onRename={() => setRenamingId(active.id)} onMove={move} onDelete={remove} />
            ) : null}
          </div>
        )}
        <GridNameDialog
          open={renamingId !== null && Boolean(ready)}
          grid={layouts.find((item) => item.id === renamingId) ?? null}
          maxLength={limits.max_name_length}
          onSubmit={renameTo}
          onClose={() => setRenamingId(null)}
          returnFocusTo={() => barRef.current?.querySelector('[data-grid-rename]')}
        />
        <div
          ref={tabPanelRef}
          id={scopedId(scope, GRID_PANEL_ID)}
          role={tabbed ? 'tabpanel' : undefined}
          tabIndex={-1}
          aria-labelledby={activeId && tabbed ? gridTabId(activeId) : undefined}
          className="v3-mon-gpanel"
        >
          {unread || embedded ? null : (
            <p className="v3-mon-grid__info v3-type-caption">
              {panels.length} {panels.length === 1 ? 'fixado' : 'fixados'} · {terminals} {terminals === 1 ? 'terminal' : 'terminais'} (máx. {MAX_TERMINAL_PANELS})
              {deadCount > 0 ? (
                <span className="v3-mon-grid__dead"> · <DialogIcon name="alert" size={12} /> {deadCount} fora da fila</span>
              ) : null}
              {!phone && columns < panelsPerRow ? <span> · Cabem {columns} por linha nesta largura.</span> : null}
              {atCap && !bound ? <span> · {gridText.tooManyLayouts(limits.max_layouts)}</span> : null}
              {ready && onlyOne && !bound ? <span id="v3-mon-glast"> · A última grade não pode ser excluída.</span> : null}
            </p>
          )}
          <div ref={gridRef} className="v3-mon-grid__area" aria-busy={status === 'loading' ? 'true' : undefined}>
            {status === 'loading' ? null : unread ? (
              <div className="v3-mon-state">
                <p className="v3-type-body-sm"><b>Não consegui carregar a grade.</b></p>
                <button type="button" className="v3-mon-link v3-mon-touch" onClick={grids.retry}>Tentar de novo</button>
              </div>
            ) : panels.length === 0 ? (
              emptyContent ?? (bound ? (
                <div className="v3-mon-grid__empty">
                  <p className="v3-type-body-sm"><b>Nenhum painel nesta grade.</b></p>
                </div>
              ) : phone ? (
                <div className="v3-mon-grid__empty">
                  <p className="v3-type-body-sm"><b>Nenhum painel nesta grade.</b></p>
                  <p className="v3-type-caption v3-mon-muted">Na fila, toque em Fixar na grade e volte aqui.</p>
                  <button type="button" className="v3-mon-link v3-mon-touch" onClick={onGoToQueue}>Ir para a fila</button>
                </div>
              ) : (
                <div className="v3-mon-grid__empty">
                  <p className="v3-type-body-sm"><b>Nenhum painel fixado.</b></p>
                  <p className="v3-type-caption v3-mon-muted">Marque linhas na fila e toque em Fixar.</p>
                </div>
              ))
            ) : (
              <ul className="v3-mon-grid__list" style={{ gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))` }} data-columns={columns}>
                {panels.map((panel) => {
                  const key = panelKey(panel)
                  const row = rowsByKey.get(key) ?? null
                  const title = row?.title ?? 'Item fora da fila'
                  const caption = row ? rowCaption(row) : null
                  const id = scopedId(scope, domId(key))
                  const slot = slotOf(gridId, key)
                  const unpin = () => (bound ? onUnpin(key, gridId) : onUnpin(key))
                  let content = renderPanel?.(panel, row, { panelId: id, title, caption, onUnpin: unpin }) ?? null
                  if (content) {
                    // the host's own panel
                  } else if (!row && queueReady) {
                    content = <DeadPanel panelId={id} title={title} onUnpin={unpin} />
                  } else if (panel.kind === 'terminal') {
                    content = (
                      <TerminalPanel
                        panelId={id}
                        row={row}
                        title={title}
                        caption={caption}
                        attemptId={row?.refs?.attempt_id ?? null}
                        waiting={waiting}
                        agentName={agentLabel(row?.agent_kind) || 'terminal'}
                        onUnpin={unpin}
                        connect={(!phone || inView) && terminalGate.isOpen(slot)}
                        onConnect={() => terminalGate.connect(slot)}
                        onVisibleChange={(visible) => terminalGate.onVisibleChange(slot, visible)}
                        onReadingChange={(reading) => terminalGate.onReadingChange(slot, reading)}
                      />
                    )
                  } else {
                    content = (
                      <ChatPanel
                        panelId={id}
                        row={row}
                        title={title}
                        caption={caption}
                        sessionKey={row?.refs?.chat_session_key ?? panel.ref?.chat_session_key ?? null}
                        waiting={waiting}
                        onUnpin={unpin}
                        onOpenFull={() => onOpenChat(row?.refs?.chat_session_key ?? panel.ref?.chat_session_key)}
                        onSeeDenied={row?.refs?.run_id ? () => onSeeDenied(row.refs.run_id) : null}
                        connect={inView}
                      />
                    )
                  }
                  return <li key={slot} className="v3-mon-grid__item">{content}</li>
                })}
              </ul>
            )}
          </div>
        </div>
      </section>
    </IdScopeProvider>
  )
}
