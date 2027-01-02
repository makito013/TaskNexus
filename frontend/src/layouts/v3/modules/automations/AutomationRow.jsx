import { useEffect, useRef, useState } from 'react'
import Button from '../../components/Button/Button.jsx'
import Chip from '../../components/Chip/Chip.jsx'
import { DialogIcon } from '../../components/Dialog/Dialog.jsx'
import { useAutomationsData } from './AutomationsContext.jsx'
import RunStateChip, { Glyph } from './RunStateChip.jsx'
import { agentLabel, formatAgo, formatIn, permissionChip, summarySentence } from './automationModel.js'
import { reasonText } from './runReasons.js'
import { formatServerClock, formatServerWhen, serverDateKey, serverNow } from './serverClock.js'
import { useServerClock } from './useServerClock.js'

const PENDING_HELP = 'Aguardam vaga porque a automação já tem 20 execuções esperando. Entram sozinhas, da mais antiga para a mais nova, em até 24 h do horário. Depois disso viram “perdidas”.'

const MOVE_COLUMN_GONE = 'A coluna de destino ao terminar foi apagada. O passo é pulado.'
// Every problem a saved automation may have, the most serious first, by code and field.
const PROBLEM_TEXTS = [
  [(has) => has('timezone_unavailable'), 'Sem fuso do servidor: não dispara. Veja o aviso no topo.'],
  [(has) => has('automation_unreadable') || has('trigger_config_invalid'), 'A configuração salva não pôde ser lida. Abra e salve de novo; até lá ela não roda.'],
  [(has) => has('schedule_overdue'), 'O horário passou e o disparo ainda não aconteceu. Veja as execuções e o aviso do fuso.'],
  [(has) => has(null, 'trigger_config.columns'), 'Uma coluna do filtro foi apagada. Esta automação não dispara até você ajustar o filtro.'],
  [(has) => has(null, 'trigger_config.column'), 'A coluna do gatilho foi apagada. Ela não dispara.'],
  [(has) => has('model_not_allowed'), 'O modelo salvo não está mais liberado. A execução falha até você escolher outro.'],
  [(has) => has(null, 'on_start.move_to_column'), 'A coluna do “Ao iniciar” foi apagada. O card não é movido no início.'],
  [(has) => has(null, 'on_finish.move_to_column'), MOVE_COLUMN_GONE],
  [(has) => has(null, 'on_finish.move_by_questions.open'), 'A coluna de quando há pergunta foi apagada. Nesse caso o card não é movido.'],
  [(has) => has(null, 'on_finish.move_by_questions.none'), 'A coluna de quando não há pergunta foi apagada. Nesse caso o card não é movido.'],
  [(has) => has(null, 'on_finish.move_on_failure'), 'A coluna do “Se falhar” foi apagada. Nesse caso o card não é movido.'],
]

// The lines under the chips: one per problem the saved automation has, the most serious first, so one problem never
// hides another (lot 3.5 F4, F3 review note 1). A problem state with no known code keeps the old default line.
function problemTexts(problems) {
  const has = (code, field) => problems.some((item) => (code ? item.code === code : true) && (field ? item.field === field : true))
  const texts = PROBLEM_TEXTS.filter(([matches]) => matches(has)).map(([, text]) => text)
  return texts.length > 0 ? texts : [MOVE_COLUMN_GONE]
}

// "hoje às 09:00" for today (in the server's zone), "ter, 15/12 às 09:00" otherwise.
function whenText(epoch, iso = null) {
  if (typeof epoch !== 'number') return null
  return serverDateKey(epoch) === serverDateKey(serverNow()) ? `hoje às ${formatServerClock(epoch, { iso })}` : formatServerWhen(epoch, { iso })
}

// One automation of the list. The whole text is a button that opens the editor; the switch, "Rodar agora" and the
// "Mais ações" disclosure are siblings of it (a button inside a button reads badly and breaks the keyboard).
//   columnLabel(slug): the name of a Board column (the trigger and the final move are stored by slug)
//   justSaved: the editor just saved this automation: the row is marked and takes the focus, which scrolls it into view
export default function AutomationRow({ automation, onDelete, columnLabel = (slug) => slug, justSaved = false }) {
  const { automations, go, openRunNow, toast } = useAutomationsData()
  const openRef = useRef(null)
  useEffect(() => {
    if (justSaved) openRef.current?.focus()
  }, [justSaved])
  const [menuOpen, setMenuOpen] = useState(false)
  const [blocked, setBlocked] = useState(false)
  const [switching, setSwitching] = useState(false)
  const off = !automation.enabled
  const byEvent = automation.trigger_type === 'card_event'
  const bySchedule = automation.trigger_type === 'schedule'
  const schedule = bySchedule ? automation.schedule ?? null : null
  useServerClock(bySchedule)
  // The switch of an automation that fires by itself (by an event or by time) only controls the automatic firing: "Rodar agora" stays open.
  const blocksRun = off && !byEvent && !bySchedule
  const waiting = automation.waiting_runs ?? 0
  const problems = automation.problems ?? []
  const permission = permissionChip(automation)
  const last = automation.last_run

  const toggle = async () => {
    setSwitching(true)
    try {
      await automations.setEnabled(automation.id, !automation.enabled)
    } catch (failure) {
      toast.push({
        text: failure?.code === 'schedule_in_past'
          ? 'Esse instante já passou. Abra a automação e escolha uma data nova para ligar.'
          : `Não consegui ${automation.enabled ? 'desligar' : 'ligar'} a automação.`,
        kind: 'error',
      })
    } finally {
      setSwitching(false)
    }
  }

  const askDelete = () => {
    if (automation.active_runs > 0 || waiting > 0) {
      setBlocked(true)
      return
    }
    setBlocked(false)
    onDelete()
  }

  return (
    <li className={`v3-auto-row${off ? ' v3-auto-row--off' : ''}${justSaved ? ' v3-auto-row--saved' : ''}`}>
      <button
        ref={openRef}
        type="button"
        className="v3-auto-row__open"
        aria-label={`Editar ${automation.name}`}
        title={summarySentence(automation, columnLabel)}
        onClick={() => go(`/automations/${automation.id}`)}
      >
        <span className="v3-auto-row__name v3-type-body-sm">{automation.name}</span>
        <span className="v3-auto-row__sentence v3-type-body-sm">{summarySentence(automation, columnLabel)}</span>
      </button>

      <div className="v3-auto-row__chips">
        <Chip tone="neutral">{agentLabel(automation.agent_kind)}</Chip>
        <Chip tone="neutral" className={permission.tone === 'warn' ? 'v3-auto-chip--warn' : ''}>
          {permission.tone === 'warn' ? <DialogIcon name="alert" size={12} /> : null}
          {permission.text}
        </Chip>
        {waiting > 0 ? (
          <Button
            variant="text"
            size="sm"
            className="v3-auto-touch"
            aria-label={`${waiting} em espera de ${automation.name}. Ver execuções`}
            onClick={() => go(`/automations/runs?automation=${automation.id}&status=waiting_retry`)}
          >
            <RunStateChip status="waiting_retry" text={`${waiting} em espera`} />
          </Button>
        ) : null}
        {schedule?.state === 'armed' && problems.length === 0 ? <Chip tone="neutral"><Glyph name="clock" />Agendada</Chip> : null}
        {schedule?.state === 'done' ? <Chip tone="neutral">Disparo único tratado</Chip> : null}
        {problems.length > 0 || schedule?.state === 'problem' ? (
          <Chip tone="neutral" className="v3-auto-chip--warn"><DialogIcon name="alert" size={12} />Precisa de ajuste</Chip>
        ) : null}
        {/* The last run is the one waiting: the "N em espera" chip above already says so, once. */}
        {last && last.status === 'waiting_retry' && waiting > 0 ? null : last ? (
          <span className="v3-auto-row__last">
            <RunStateChip status={last.status} />
            <span className="v3-type-caption v3-auto-muted">{formatAgo(last.ended_at ?? last.started_at)}</span>
          </span>
        ) : (
          <span className="v3-type-caption v3-auto-muted">Nunca rodou</span>
        )}
      </div>

      <div className="v3-auto-row__actions">
        <button
          type="button"
          role="switch"
          aria-checked={automation.enabled}
          aria-label={`Automação ${automation.name}`}
          disabled={switching}
          className="v3-auto-switch"
          onClick={toggle}
        >
          <span className="v3-auto-switch__track" aria-hidden="true"><span className="v3-auto-switch__thumb" /></span>
          <span className="v3-type-body-sm">{automation.enabled ? 'Ligada' : 'Desligada'}</span>
        </button>
        <Button
          variant="secondary"
          size="sm"
          className="v3-auto-touch"
          aria-disabled={blocksRun || undefined}
          aria-describedby={off ? `v3-auto-off-${automation.id}` : undefined}
          onClick={() => { if (!blocksRun) openRunNow(automation) }}
        >
          Rodar agora
        </Button>
        <Button
          variant="text"
          size="sm"
          className="v3-auto-touch"
          aria-expanded={menuOpen}
          aria-controls={`v3-auto-more-${automation.id}`}
          onClick={() => setMenuOpen((value) => !value)}
        >
          Mais ações
        </Button>
      </div>

      {schedule?.state === 'armed' && problems.length === 0 && typeof schedule.next_fire_at === 'number' ? (
        <p className="v3-auto-row__note v3-type-caption">
          {`Próximo disparo: ${formatServerWhen(schedule.next_fire_at, { iso: schedule.next_fire_local })} · ${schedule.next_fire_at <= serverNow() ? 'disparando…' : formatIn(schedule.next_fire_at)}`}
        </p>
      ) : null}
      {schedule?.state === 'done' ? (
        <p className="v3-auto-row__note v3-type-caption v3-auto-muted">
          {last ? 'O disparo único já aconteceu. O resultado está em “Último disparo”. ' : ''}Para rodar de novo, escolha uma data nova.
        </p>
      ) : null}
      {byEvent || bySchedule ? (
        <p className="v3-auto-row__note v3-type-caption v3-auto-muted">
          {automation.fire_count > 0
            ? `Disparou ${automation.fire_count} ${automation.fire_count === 1 ? 'vez' : 'vezes'}${automation.last_fired_at ? ` · último ${formatAgo(automation.last_fired_at)}` : ''}`
            : 'Nunca disparou.'}
          {automation.dedup_discarded_count > 0
            ? (bySchedule
              ? ` · ${automation.dedup_discarded_count} ${automation.dedup_discarded_count === 1 ? 'card descartado' : 'cards descartados'} porque já havia execução ativa para o mesmo card`
              : ` · ${automation.dedup_discarded_count} ${automation.dedup_discarded_count === 1 ? 'evento descartado porque já havia execução ativa' : 'eventos descartados porque já havia execução ativa'}`)
            : ''}
        </p>
      ) : null}
      {bySchedule && automation.last_fired_at ? (
        <p className="v3-auto-row__note v3-type-caption v3-auto-muted">
          {`Último disparo: ${whenText(automation.last_fired_at)} · ${formatAgo(automation.last_fired_at)}`}
          {last?.status === 'skipped' && last.failure_kind ? ` · ${reasonText(last.failure_kind, { attemptCount: last.attempt_count })}` : ''}
          {last?.trigger_detail?.missed_count > 0 ? ` · Mais ${last.trigger_detail.missed_count} ${last.trigger_detail.missed_count === 1 ? 'ocorrência perdida foi reunida' : 'ocorrências perdidas foram reunidas'} nesta execução.` : ''}
        </p>
      ) : null}
      {schedule?.pending_count > 0 ? (
        <p className="v3-auto-row__note v3-msg v3-msg--warn" title={PENDING_HELP}>
          <Glyph name="clock" />
          <span>{`${schedule.pending_count} aguardando vaga na fila`}</span>
        </p>
      ) : null}
      {problems.length > 0 || schedule?.state === 'problem' ? (
        <p className="v3-msg v3-msg--warn v3-auto-row__note" role="status">
          <DialogIcon name="alert" size={14} />
          <span>{problemTexts(problems).join(' ')}</span>
        </p>
      ) : null}
      {off ? (
        <p id={`v3-auto-off-${automation.id}`} className="v3-auto-row__note v3-type-caption v3-auto-muted">
          {bySchedule ? 'Desligada. Não dispara nos horários; “Rodar agora” roda uma vez.'
            : byEvent ? 'Desligada. Não dispara sozinha; “Rodar agora” roda uma vez.' : 'Desligada. Ligue para rodar.'}
        </p>
      ) : null}

      {menuOpen ? (
        <div id={`v3-auto-more-${automation.id}`} className="v3-auto-row__more" role="group" aria-label={`Mais ações de ${automation.name}`}>
          <Button variant="secondary" size="sm" className="v3-auto-touch" onClick={() => go(`/automations/${automation.id}`)}>Editar</Button>
          <Button variant="secondary" size="sm" className="v3-auto-touch" onClick={() => go(`/automations/${automation.id}/clone`)}>Clonar</Button>
          <Button variant="secondary" size="sm" className="v3-auto-touch" onClick={askDelete}>Excluir</Button>
        </div>
      ) : null}

      {blocked ? (
        <p className="v3-msg v3-msg--warn v3-auto-row__note" role="alert">
          <DialogIcon name="alert" size={14} />
          <span>
            {automation.active_runs > 0 ? 'Esta automação tem execução em andamento ou esperando a sua resposta no card. Cancele-a ou espere terminar. ' : ''}
            {waiting > 0 ? `Há ${waiting} em espera: cancele a espera para excluir. ` : ''}
            <Button variant="text" size="sm" onClick={() => go(`/automations/runs?automation=${automation.id}`)}>Ver execuções</Button>
          </span>
        </p>
      ) : null}
    </li>
  )
}
