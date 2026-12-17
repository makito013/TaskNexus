import { useEffect, useRef } from 'react'
import { DialogIcon } from '../../components/Dialog/Dialog.jsx'
import { gridText } from './useMonitorLayout.js'

const domToken = (value) => String(value).replace(/[^A-Za-z0-9_-]/g, '_')

export const gridTabId = (gridId) => `v3-mon-gtab-${domToken(gridId)}`
export const GRID_PANEL_ID = 'v3-mon-gpanel'

const panelWord = (count) => `${count} ${count === 1 ? 'painel' : 'painéis'}`

// The accessible name of a tab: the name, where it sits and how many panels it holds.
const tabLabel = (grid, index, total) => `${grid.name}, ${index + 1} de ${total}, ${panelWord(grid.panels.length)}`

// The bar of the saved grids (a tablist with manual activation: an arrow only moves the focus, Enter or Space opens the
// grid, because opening one remounts its panels). The "+" is a sibling of the tablist so it stays in view while the
// strip scrolls. A grid name is only ever React text or an attribute string, never HTML.
//   status: 'loading' | 'ready'; layouts, activeId, limits: from useMonitorLayout
//   onSelect(id), onCreate()
export default function GridTabs({ status, layouts, activeId, limits, onSelect, onCreate }) {
  const stripRef = useRef(null)
  const atCap = layouts.length >= limits.max_layouts

  // The open tab stays in view in a long strip; no smooth scrolling (the grid changes with a cut).
  useEffect(() => {
    const tab = stripRef.current?.querySelector('[role="tab"][aria-selected="true"]')
    tab?.scrollIntoView?.({ inline: 'nearest', block: 'nearest', behavior: 'auto' })
  }, [activeId, layouts.length])

  const moveFocus = (event) => {
    const tabs = [...stripRef.current.querySelectorAll('[role="tab"]')]
    const index = tabs.indexOf(document.activeElement)
    if (index < 0) return
    let next = null
    if (event.key === 'ArrowRight') next = (index + 1) % tabs.length
    else if (event.key === 'ArrowLeft') next = (index - 1 + tabs.length) % tabs.length
    else if (event.key === 'Home') next = 0
    else if (event.key === 'End') next = tabs.length - 1
    if (next === null) return
    event.preventDefault()
    tabs[next].focus()
  }

  if (status === 'loading') {
    return (
      <div className="v3-mon-gtabs" aria-busy="true">
        <span className="v3-mon-sr-only">Carregando as grades…</span>
        <div className="v3-mon-gtabs__strip" aria-hidden="true">
          {[0, 1, 2].map((index) => <span key={index} className="v3-mon-skeleton v3-mon-gtabs__skeleton" />)}
        </div>
      </div>
    )
  }

  return (
    <div className="v3-mon-gtabs">
      <div ref={stripRef} className="v3-mon-gtabs__strip" role="tablist" aria-label="Grades salvas" onKeyDown={moveFocus}>
        {layouts.map((grid, index) => {
          const active = grid.id === activeId
          return (
            <button
              key={grid.id}
              id={gridTabId(grid.id)}
              type="button"
              role="tab"
              aria-selected={active}
              aria-controls={GRID_PANEL_ID}
              aria-label={tabLabel(grid, index, layouts.length)}
              title={grid.name}
              tabIndex={active ? 0 : -1}
              className={`v3-mon-filter v3-mon-gtab v3-type-body-sm${active ? ' v3-mon-filter--on v3-mon-gtab--on' : ''}`}
              onClick={() => onSelect(grid.id)}
            >
              <span className="v3-mon-gtab__name">{grid.name}</span>
              <span className="v3-mon-gtab__count v3-type-mono-sm" aria-hidden="true">{grid.panels.length}</span>
            </button>
          )
        })}
      </div>
      <button
        type="button"
        className="v3-mon-filter v3-mon-gtabs__add"
        aria-label="Nova grade"
        aria-disabled={atCap ? 'true' : undefined}
        aria-describedby={atCap ? 'v3-mon-gcap' : undefined}
        onClick={onCreate}
      >
        <DialogIcon name="plus" />
      </button>
      {atCap ? <span id="v3-mon-gcap" className="v3-mon-sr-only">{gridText.tooManyLayouts(limits.max_layouts)}</span> : null}
    </div>
  )
}
