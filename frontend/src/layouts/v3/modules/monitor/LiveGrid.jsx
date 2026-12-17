import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { DialogIcon } from '../../components/Dialog/Dialog.jsx'
import Chip from '../../components/Chip/Chip.jsx'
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

export const MIN_PANEL_WIDTH = 300

// The columns the grid really draws: the chosen amount, unless the width does not hold that many 300 px panels. An
// unmeasured width (0) keeps the choice.
export function effectiveColumns(chosen, width) {
  if (!width) return chosen
  return Math.max(1, Math.min(chosen, Math.floor(width / MIN_PANEL_WIDTH)))
}

function useWidth(ref) {
  const [width, setWidth] = useState(0)
  useEffect(() => {
    const element = ref.current
    if (!element) return undefined
    setWidth(element.clientWidth)
    if (typeof ResizeObserver === 'undefined') return undefined
    const observer = new ResizeObserver(() => setWidth(element.clientWidth))
    observer.observe(element)
    return () => observer.disconnect()
  }, [ref])
  return width
}

const domId = (key) => `v3-mon-panel-${String(key).replace(/[^A-Za-z0-9_-]/g, '_')}`

const ACTIVE_TAB = '[role="tab"][aria-selected="true"]'

// A pinned item the queue no longer lists (it left the 48 h window): nothing connects, nothing is deleted on its own, the
// person decides with "Soltar".
function DeadPanel({ panelId, title, onUnpin }) {
  return (
    <article className="v3-mon-panel v3-mon-panel--dead" aria-labelledby={`${panelId}-title`}>
      <PanelHeader id={`${panelId}-title`} row={null} title={title} caption={null} chip={<Chip tone="neutral">Fora da fila</Chip>} onUnpin={onUnpin} />
      <div className="v3-mon-panel__body">
        <p className="v3-mon-panel__empty v3-type-body-sm">Este item saiu da janela de 48 horas da fila. Solte o painel para limpar a grade.</p>
      </div>
    </article>
  )
}

// The live grid of the ACTIVE saved grid: the pinned panels in the order they were pinned, as many per row as this device
// chose (and the width holds). A `<ul>` of `<li><article>`; no panel animates its size. Only the active grid is mounted.
//   grids: what useMonitorLayout returns (the one writer); announce(sentence): the status region of the screen
//   rowsByKey: the rows of the activity by rowKey; queueReady: the queue was read (a pinned item missing from a read
//   queue is "Fora da fila"; before that it is only not known yet)
export default function LiveGrid({ grids, announce, rowsByKey, queueReady = true, panelsPerRow, onPanelsPerRowChange, onUnpin, onOpenChat, onSeeDenied, waiting = null }) {
  const { status, layouts, limits, active, activeId, panels, busy, notice, undo } = grids
  const gridRef = useRef(null)
  const barRef = useRef(null)
  const tabPanelRef = useRef(null)
  const focusTabRef = useRef(false)
  // Id of the grid the rename dialog was opened on (null = closed): a write made for it never lands on another grid (C26.4).
  const [renamingId, setRenamingId] = useState(null)
  const width = useWidth(gridRef)
  const columns = effectiveColumns(panelsPerRow, width)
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
  // The grid of the open rename dialog is gone (deleted elsewhere): the dialog closes, nothing is written, and the id
  // cannot reopen it if the same id ever comes back.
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

  return (
    <section className="v3-mon-grid" aria-labelledby="v3-mon-grid-title">
      <div className="v3-mon-grid__head">
        <h2 id="v3-mon-grid-title" className="v3-type-title-sm">Grade ao vivo</h2>
        <PanelsPerRowControl value={panelsPerRow} onChange={onPanelsPerRowChange} />
      </div>
      <GridNotice
        notice={notice}
        undo={undo}
        onDismissNotice={grids.dismissNotice}
        onRetry={grids.retry}
        onUndo={undoRemove}
        onDismissUndo={grids.dismissUndo}
      />
      <div ref={barRef} className="v3-mon-gbar">
        <GridTabs status={status} layouts={layouts} activeId={activeId} limits={limits} onSelect={select} onCreate={create} />
        {ready ? (
          <GridManageBar active={active} layouts={layouts} busy={busy} onRename={() => setRenamingId(active.id)} onMove={move} onDelete={remove} />
        ) : null}
      </div>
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
        id={GRID_PANEL_ID}
        role="tabpanel"
        tabIndex={-1}
        aria-labelledby={activeId ? gridTabId(activeId) : undefined}
        className="v3-mon-gpanel"
      >
        <p className="v3-mon-grid__info v3-type-caption">
          {panels.length} {panels.length === 1 ? 'fixado' : 'fixados'} · {terminals} {terminals === 1 ? 'terminal' : 'terminais'} (máx. {MAX_TERMINAL_PANELS})
          {deadCount > 0 ? (
            <span className="v3-mon-grid__dead"> · <DialogIcon name="alert" size={12} /> {deadCount} fora da fila</span>
          ) : null}
          {columns < panelsPerRow ? <span> · Cabem {columns} por linha nesta largura.</span> : null}
          {atCap ? <span> · {gridText.tooManyLayouts(limits.max_layouts)}</span> : null}
          {ready && onlyOne ? <span id="v3-mon-glast"> · A última grade não pode ser excluída.</span> : null}
        </p>
        <div ref={gridRef} className="v3-mon-grid__area" aria-busy={status === 'loading' ? 'true' : undefined}>
          {status === 'loading' ? null : panels.length === 0 ? (
            <div className="v3-mon-grid__empty">
              <p className="v3-type-body-sm"><b>Nenhum painel fixado.</b></p>
              <p className="v3-type-caption v3-mon-muted">Marque linhas na fila e toque em Fixar.</p>
            </div>
          ) : (
            <ul className="v3-mon-grid__list" style={{ gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))` }} data-columns={columns}>
              {panels.map((panel) => {
                const key = panelKey(panel)
                const row = rowsByKey.get(key) ?? null
                const title = row?.title ?? 'Item fora da fila'
                const caption = row ? rowCaption(row) : null
                const id = domId(key)
                const unpin = () => onUnpin(key)
                let content
                if (!row && queueReady) {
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
                    />
                  )
                }
                return <li key={key} className="v3-mon-grid__item">{content}</li>
              })}
            </ul>
          )}
        </div>
      </div>
    </section>
  )
}
