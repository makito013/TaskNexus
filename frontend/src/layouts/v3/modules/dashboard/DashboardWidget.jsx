import { useRef } from 'react'
import { widgetTitleId } from './dashboardFocus.js'
import { dashboardText, isWaitingWidget } from './dashboardText.js'
import WaitingWidget, { WaitingCount } from './WaitingWidget.jsx'
import WidgetMenu from './WidgetMenu.jsx'

// The frame of a widget: its heading, its menu and the body of its kind. `data-focus-unit` is for useFocusRescue.
export default function DashboardWidget({ layout, isFirst, isLast, onMove, onRemove }) {
  const titleRef = useRef(null)
  const waiting = isWaitingWidget(layout)

  return (
    <li className="v3-dash-widget" data-focus-unit data-widget-id={layout.id}>
      <div className="v3-dash-widget__head">
        <h2 ref={titleRef} id={widgetTitleId(layout.id)} tabIndex={-1} className="v3-dash-widget__title v3-type-title-sm">{layout.name}</h2>
        {waiting ? <WaitingCount /> : null}
        <WidgetMenu layout={layout} isFirst={isFirst} isLast={isLast} onMove={onMove} onRemove={onRemove} />
      </div>
      {waiting
        ? <WaitingWidget titleRef={titleRef} />
        : <p className="v3-dash-muted v3-type-body-sm">{dashboardText.gridPlaceholder}</p>}
    </li>
  )
}
