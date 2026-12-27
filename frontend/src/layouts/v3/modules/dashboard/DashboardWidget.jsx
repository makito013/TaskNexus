import { useRef, useState } from 'react'
import Button from '../../components/Button/Button.jsx'
import AddChatsDialog from './AddChatsDialog.jsx'
import { widgetTitleId } from './dashboardFocus.js'
import { dashboardText, isWaitingWidget } from './dashboardText.js'
import GridConfigDialog from './GridConfigDialog.jsx'
import GridWidget from './GridWidget.jsx'
import WaitingWidget, { WaitingCount } from './WaitingWidget.jsx'
import WidgetMenu from './WidgetMenu.jsx'

// The frame of a widget: its heading, its menu and the body of its kind. `link`: the run the address asks for, when it waits
// for a seat in this grid. `data-focus-unit` is for useFocusRescue.
export default function DashboardWidget({ layout, board, names, link, isFirst, isLast, onMove, onRemove }) {
  const titleRef = useRef(null)
  const waiting = isWaitingWidget(layout)
  const [configuring, setConfiguring] = useState(false)
  const [picking, setPicking] = useState(false)
  const collapsed = !waiting && board.collapsed.has(layout.id)

  return (
    <li className="v3-dash-widget" data-focus-unit data-widget-id={layout.id}>
      <div className={waiting ? 'v3-dash-widget__head' : 'v3-dash-widget__head v3-dash-widget__head--grid'}>
        <h2 ref={titleRef} id={widgetTitleId(layout.id)} tabIndex={-1} className="v3-dash-widget__title v3-type-title-sm">{layout.name}</h2>
        {waiting ? <WaitingCount /> : null}
        {waiting ? null : (
          <Button
            size="sm"
            className="v3-dash-widget__fold"
            aria-label={(collapsed ? dashboardText.expandLabel : dashboardText.collapseLabel)(layout.name)}
            onClick={() => board.toggleCollapsed(layout.id)}
          >
            {collapsed ? dashboardText.expand : dashboardText.collapse}
          </Button>
        )}
        <WidgetMenu
          layout={layout}
          isFirst={isFirst}
          isLast={isLast}
          onMove={onMove}
          onRemove={onRemove}
          onConfigure={waiting ? null : () => setConfiguring(true)}
          onAddChats={waiting ? null : () => setPicking(true)}
        />
      </div>
      {waiting ? <WaitingWidget titleRef={titleRef} /> : null}
      {waiting || collapsed ? null : <GridWidget layout={layout} board={board} names={names} link={link} titleRef={titleRef} onAddChats={() => setPicking(true)} />}
      {configuring ? <GridConfigDialog layout={layout} onClose={() => setConfiguring(false)} /> : null}
      {picking ? <AddChatsDialog layout={layout} view={board.views.get(layout.id) ?? null} onClose={() => setPicking(false)} /> : null}
    </li>
  )
}
