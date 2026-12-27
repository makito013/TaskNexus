import Button from '../../components/Button/Button.jsx'
import { DialogIcon } from '../../components/Dialog/Dialog.jsx'
import { formatAgo, formatIn } from '../automations/automationModel.js'
import RunStateChip, { Glyph } from '../automations/RunStateChip.jsx'
import { reasonText } from '../automations/runReasons.js'
import { stateOf } from '../automations/runStates.js'
import { kindNeedsZone } from '../automations/scheduleModel.js'
import { formatServerClock, formatServerWhen, serverDateKey, serverNow } from '../automations/serverClock.js'
import { TimezoneBanner } from '../automations/TimezoneBlock.jsx'
import { useServerClock } from '../automations/useServerClock.js'

export const SCHEDULES_SHOWN = 8

const KIND_WORDS = {
  once: 'Uma vez', interval: 'A cada intervalo', daily: 'Todo dia', weekly: 'Toda semana', before_due: 'Antes do prazo do card',
}
const STATE_CHIPS = { armed: 'Agendada', paused: 'Pausada', done: 'Disparo único tratado', problem: 'Precisa de ajuste' }
// The fixed order of the block: with a problem, then the next to fire, then the paused, then the handled.
const STATE_ORDER = { problem: 0, armed: 1, paused: 2, done: 3 }

export function sortSchedules(schedules) {
  return [...schedules].sort((a, b) => {
    const rank = (STATE_ORDER[a.state] ?? 4) - (STATE_ORDER[b.state] ?? 4)
    if (rank) return rank
    return (a.next_fire_at ?? Number.POSITIVE_INFINITY) - (b.next_fire_at ?? Number.POSITIVE_INFINITY) || a.automation_id - b.automation_id
  })
}

const whenText = (epoch) => (serverDateKey(epoch) === serverDateKey(serverNow()) ? `hoje às ${formatServerClock(epoch)}` : formatServerWhen(epoch))

// "Último: hoje às 09:00 · Concluída" / "Último: disparo perdido (servidor desligado, 26 h)" / "Último: pulado, a execução anterior ainda não terminou":
// null when the server sent no `last_run` (an older server): the line is then left out, without an error.
export function lastRunLine(item) {
  const last = item.last_run
  if (!last) return null
  if (last.status === 'skipped') {
    if (last.failure_kind === 'schedule_missed') {
      const hours = typeof last.occurrence_at === 'number' && typeof last.ended_at === 'number' ? Math.round((last.ended_at - last.occurrence_at) / 3600) : null
      return `Último: disparo perdido (servidor desligado${hours ? `, ${hours} h` : ''})`
    }
    const reason = last.failure_kind ? reasonText(last.failure_kind, { attemptCount: last.attempt_count }).replace(/\.$/, '') : 'sem motivo registrado'
    return `Último: pulado, ${reason.charAt(0).toLowerCase()}${reason.slice(1)}`
  }
  const at = last.ended_at ?? last.occurrence_at
  return `Último: ${typeof at === 'number' ? `${whenText(at)} · ` : ''}${stateOf(last.status).label}`
}

function summaryText(schedules) {
  const armed = schedules.filter((item) => item.state === 'armed')
  const problems = schedules.filter((item) => item.state === 'problem').length
  const next = Math.min(...armed.map((item) => item.next_fire_at).filter((value) => typeof value === 'number'))
  const parts = []
  if (armed.length === 0) parts.push('nenhum ligado')
  else parts.push(`${armed.length} ${armed.length === 1 ? 'ligado' : 'ligados'}`)
  if (Number.isFinite(next)) parts.push(`próximo ${next <= serverNow() ? 'disparando…' : formatIn(next)}`)
  return { text: parts.join(' · '), problems }
}

function Item({ item, zoneProblem, onOpen }) {
  const last = lastRunLine(item)
  return (
    <li className="v3-mon-schedule" data-state={item.state}>
      <div className="v3-mon-schedule__top">
        <span className="v3-mon-schedule__name v3-type-body-sm" title={item.name}>{item.name}</span>
        <span className={`v3-mon-schedule__chip v3-type-caption${item.state === 'problem' ? ' v3-mon-schedule__chip--warn' : ''}`}>
          {item.state === 'problem' ? <DialogIcon name="alert" size={12} /> : null}
          {item.state === 'armed' ? <Glyph name="clock" /> : null}
          {STATE_CHIPS[item.state] ?? item.state}
        </span>
      </div>
      <p className="v3-type-caption v3-mon-muted">
        {KIND_WORDS[item.kind] ?? 'Horário'}
        {item.state === 'armed' && typeof item.next_fire_at === 'number'
          ? ` · Próximo: ${whenText(item.next_fire_at)} · ${item.next_fire_at <= serverNow() ? 'disparando…' : formatIn(item.next_fire_at)}`
          : ''}
        {item.state === 'paused' ? ' · Desligada.' : ''}
        {item.state === 'problem' ? ` · ${zoneProblem ? 'Sem fuso do servidor: não dispara.' : 'Precisa de ajuste: não dispara.'}` : ''}
      </p>
      {last ? <p className="v3-type-caption v3-mon-muted">{last}</p> : null}
      {item.pending_count > 0 ? (
        <p className="v3-type-caption v3-mon-schedule__pending"><Glyph name="clock" />{` ${item.pending_count} aguardando vaga na fila`}</p>
      ) : null}
      <Button variant="text" size="sm" className="v3-mon-touch" aria-label={`Abrir a automação ${item.name}`} onClick={() => onOpen(item.automation_id)}>Abrir a automação</Button>
    </li>
  )
}

// The block "Agendamentos" at the top of the queue: closed by default, the `summary` already says how many are on and when
// the next one fires. `schedules` is `activity.schedules` (null while the server sent none: the block is then absent).
// `scheduleInfo`/`toast` (optional) bring the banner of a zone in trouble, once, above the list. Not a live region.
export default function ScheduleBlock({ schedules, onOpenAutomation, onCreate, scheduleInfo = null, toast = null }) {
  useServerClock(true)
  if (!Array.isArray(schedules)) return null
  const ordered = sortSchedules(schedules)
  const shown = ordered.slice(0, SCHEDULES_SHOWN)
  const zoneProblem = Boolean(scheduleInfo?.info?.timezone && scheduleInfo.info.timezone.status !== 'ok')
  const { text, problems } = summaryText(schedules)
  const anyOn = schedules.some((item) => item.state === 'armed' || item.state === 'problem')
  return (
    <details className="v3-mon-schedules">
      <summary className="v3-mon-touch v3-type-body-sm">
        <h2 className="v3-mon-schedules__title v3-type-title-sm">Agendamentos</h2>
        <span className="v3-mon-muted">{` · ${text}`}</span>
        {problems > 0 ? (
          <span className="v3-mon-schedule__chip--warn"><DialogIcon name="alert" size={12} />{` · ${problems} com problema`}</span>
        ) : null}
      </summary>
      <div className="v3-mon-schedules__body">
        {scheduleInfo ? <TimezoneBanner scheduleInfo={scheduleInfo} toast={toast} relevant={schedules.some((item) => kindNeedsZone(item.kind))} /> : null}
        {schedules.length === 0 || (!anyOn && shown.length === 0) ? (
          <div className="v3-mon-state">
            <p className="v3-type-body-sm">Nenhum agendamento ligado.</p>
            <button type="button" className="v3-mon-link v3-mon-touch" onClick={onCreate}>Criar uma automação de horário</button>
          </div>
        ) : (
          <ul className="v3-mon-schedules__list" aria-label="Agendamentos">
            {shown.map((item) => <Item key={item.automation_id} item={item} zoneProblem={zoneProblem} onOpen={onOpenAutomation} />)}
          </ul>
        )}
        {ordered.length > SCHEDULES_SHOWN ? (
          <button type="button" className="v3-mon-link v3-mon-touch" onClick={() => onOpenAutomation(null)}>Ver todas em Automações</button>
        ) : null}
      </div>
    </details>
  )
}
