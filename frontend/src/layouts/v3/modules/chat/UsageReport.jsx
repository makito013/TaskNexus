import { createContext, useContext, useEffect, useRef, useState } from 'react'
import Button from '../../components/Button/Button.jsx'
import Dialog from '../../components/Dialog/Dialog.jsx'
import { scopedId, useIdScope } from '../../idScope.js'
import { resolveResetTime } from '../../../../utils/usageText.js'
import { formatResetAt, limitLabel, periodTitle, usageTone } from './usageFormat.js'

const TITLE_ID = 'dlg-usage-title'

// The screen says which /usage answer to open by itself: the first one that arrives after the user typed /usage
// here (`afterSeq` = the last seq when it was sent). A replayed history never opens a dialog.
//   { afterSeq: number | null, consume() }
export const UsageAutoOpenContext = createContext(null)

function resetText(limit, receivedAt) {
  if (!limit.resets) return null
  const at = resolveResetTime(limit.resets, limit.timeZone, receivedAt)
  if (at === null) return `Reinicia ${limit.resets}${limit.timeZone ? ` (${limit.timeZone})` : ''}`
  // The report is a snapshot: an old one may point to a reset that already happened.
  const now = Date.now()
  return `${at <= now ? 'Reiniciou' : 'Reinicia'} ${formatResetAt(at, now)}`
}

function UsageBar({ percent, label }) {
  const value = Math.min(100, Math.max(0, percent))
  return (
    <div
      className={`v3-usage-bar v3-usage-bar--${usageTone(percent)}`}
      role="progressbar"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={value}
    >
      <span className="v3-usage-bar__fill" style={{ width: `${value}%` }} />
    </div>
  )
}

// Always mounted, `open` toggled (like ConversationsDialog): a Dialog mounted already open is closed and reopened by
// the double effect of StrictMode, and the late native `close` event then closes it for good.
function UsageDialog({ item, open, onClose, returnFocusTo }) {
  const { report } = item
  const scope = useIdScope()
  const titleId = scopedId(scope, TITLE_ID)
  const contributionsId = scopedId(scope, 'usage-contrib-title')
  return (
    <Dialog
      open={open}
      title="Uso do plano"
      titleId={open || !scope ? titleId : undefined}
      onClose={onClose}
      returnFocusTo={returnFocusTo}
      footer={<Button data-autofocus onClick={onClose}>Fechar</Button>}
    >
      <div className="v3-usage">
        {report.plan ? <p className="v3-usage__plan v3-type-body-sm">{report.plan}</p> : null}
        <ul className="v3-usage__limits" aria-label="Limites">
          {report.limits.map((limit) => {
            const label = limitLabel(limit.label)
            const reset = resetText(limit, item.ts)
            return (
              <li key={limit.label} className="v3-usage__limit">
                <div className="v3-usage__limit-head">
                  <span className="v3-usage__limit-label">{label}</span>
                  <span className="v3-usage__limit-percent">{limit.percent}%</span>
                </div>
                <UsageBar percent={limit.percent} label={label} />
                {reset ? <span className="v3-usage__reset v3-type-caption">{reset}</span> : null}
              </li>
            )
          })}
        </ul>
        {report.periods.length > 0 ? (
          <section className="v3-usage__section" aria-labelledby={contributionsId}>
            <h3 id={contributionsId} className="v3-usage__section-title">O que mais pesa no uso</h3>
            {report.note ? <p className="v3-usage__note v3-type-caption">{report.note}</p> : null}
            {report.periods.map((period) => (
              <div key={period.title} className="v3-usage__period">
                <h4 className="v3-usage__period-title">
                  {periodTitle(period.title)}
                  <span className="v3-usage__period-stats v3-type-caption">{period.stats.join(' · ')}</span>
                </h4>
                {period.tips.length > 0 ? (
                  <ul className="v3-usage__tips">
                    {period.tips.map((tip) => (
                      <li key={tip.text} className="v3-usage__tip">
                        <span className="v3-usage__tip-percent">{tip.percent}%</span>
                        <span className="v3-usage__tip-text">
                          {tip.text}
                          {tip.hint ? <span className="v3-usage__tip-hint v3-type-caption">{tip.hint}</span> : null}
                        </span>
                      </li>
                    ))}
                  </ul>
                ) : null}
                {period.tops.length > 0 ? (
                  <dl className="v3-usage__tops v3-type-body-sm">
                    {period.tops.map((top) => (
                      <div key={top.label} className="v3-usage__top">
                        <dt>{top.label}</dt>
                        <dd>{top.value}</dd>
                      </div>
                    ))}
                  </dl>
                ) : null}
              </div>
            ))}
          </section>
        ) : null}
        {report.breakdown.length > 0 ? (
          <p className="v3-usage__breakdown v3-type-caption">{report.breakdown.join(' · ')}</p>
        ) : null}
      </div>
    </Dialog>
  )
}

// The row of a /usage answer in the thread: the limits at a glance and "Ver detalhes" for the dialog.
export default function UsageRow({ item }) {
  const autoOpen = useContext(UsageAutoOpenContext)
  const [open, setOpen] = useState(false)
  const buttonRef = useRef(null)
  const shouldAutoOpen = Boolean(autoOpen) && autoOpen.afterSeq !== null && item.seq > autoOpen.afterSeq

  useEffect(() => {
    if (!shouldAutoOpen) return
    setOpen(true)
    autoOpen.consume()
  }, [shouldAutoOpen, autoOpen])

  const summary = item.report.limits.map((limit) => `${limitLabel(limit.label)} ${limit.percent}%`).join(' · ')
  return (
    <div className="v3-chat-usage" role="group" aria-label="Uso do plano">
      <span className="v3-chat-usage__text v3-type-caption">
        <b>Uso do plano</b> · {summary}
      </span>
      <button ref={buttonRef} type="button" className="v3-chat-link-button v3-type-caption" onClick={() => setOpen(true)}>
        Ver detalhes
      </button>
      <UsageDialog item={item} open={open} onClose={() => setOpen(false)} returnFocusTo={buttonRef} />
    </div>
  )
}
