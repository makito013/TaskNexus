import { useMemo } from 'react'
import Button from '../../components/Button/Button.jsx'
import { DialogIcon } from '../../components/Dialog/Dialog.jsx'
import SchedulePreview from './SchedulePreview.jsx'
import TimezoneBlock from './TimezoneBlock.jsx'
import { formatIn } from './automationModel.js'
import {
  INTERVAL_UNITS, WEEKDAY_LONG, WEEKDAY_SHORT, WORKDAYS, intervalMinutes, intervalText, kindHasCard, kindNeedsZone, scheduleConfigOf, scheduleLimits,
} from './scheduleModel.js'
import { cardFilterOf, filterPhrase, isFilterable } from './editorModel.js'
import { formatServerWhen, serverNow } from './serverClock.js'
import { useSchedulePreview } from './useSchedulePreview.js'
import { useServerClock } from './useServerClock.js'

export const TIMEZONE_FIX_BUTTON_ID = 'v3-auto-f-tz-fix'

function FieldError({ id, message }) {
  return message ? <span id={id} className="v3-msg v3-msg--err">{message}</span> : null
}

function ClockField({ fields, onSchedule, problem, required = true }) {
  return (
    <div className="v3-field">
      <label className="v3-field__label" htmlFor="v3-auto-f-sch-at">Hora</label>
      <input
        id="v3-auto-f-sch-at"
        className="v3-input"
        type="time"
        step="60"
        required={required}
        value={fields.at}
        aria-invalid={problem ? 'true' : undefined}
        aria-describedby="v3-auto-f-sch-at-error"
        onChange={(event) => onSchedule({ at: event.target.value })}
      />
      <FieldError id="v3-auto-f-sch-at-error" message={problem} />
    </div>
  )
}

// "Quando dispara" of a time trigger: the switch, the fields of the kind, the zone, the next fires, "Pular perdidos" and the
// two lines that nobody may miss. It replaces TriggerCard when the trigger is time.
//   form: the form of the editor; `kind` is its `triggerEvent`; agentKind: the kind of the agent ('claude' | 'codex' | 'terminal')
//   saved: the automation as the server last answered (for "Próximo disparo"), or null; dirty: the form has unsaved changes
//   scheduleInfo: useScheduleInfo; columns: useBoardColumns; problemOf(field): the message of a field
export default function ScheduleCard({
  form, capabilities, agentKind, saved, dirty, projectName = null, scope = null, scheduleInfo, columns, toast, problemOf, onEnabledChange, onSchedule,
}) {
  // Lot 3.5 (C19.5): "the card's folder" without a saved project watches the cards of every project.
  const scopeName = scope ? scope.name : projectName
  const dueScope = scope?.mode === 'all' ? 'Entram os cards de topo de todas as pastas'
    : scope?.mode === 'workspaces' || scope?.mode === 'folders' ? `Entram os cards de topo ${filterPhrase(scope)}`
      : `Entram os cards de topo do workspace da pasta ${scopeName ?? 'escolhida'}`
  const kind = form.triggerEvent
  const fields = form.schedule
  const limits = scheduleLimits(capabilities)
  useServerClock(true)
  const timezone = scheduleInfo?.info?.timezone ?? null
  const config = useMemo(() => scheduleConfigOf(kind, fields), [kind, fields])
  const preview = useSchedulePreview({
    enabled: true,
    config,
    folderRef: kind === 'before_due' && !isFilterable(form) ? form.folderRef || null : null,
    cardFilter: kind === 'before_due' && cardFilterOf(form)?.keys.length ? cardFilterOf(form) : null,
    useCardFolder: kind === 'before_due' && Boolean(form.useCardFolder),
    automationId: saved?.id ?? null,
    zoneKey: timezone ? `${timezone.name}|${timezone.source}|${timezone.status}` : '',
  })

  const minutes = kind === 'interval' ? intervalMinutes(fields.everyValue, fields.everyUnit) : null
  const terminalBurst = kind === 'interval' && agentKind === 'terminal' && minutes !== null && minutes >= 1 && minutes < 60
  const daysBefore = /^\d+$/.test(String(fields.daysBefore).trim()) ? Number(fields.daysBefore) : null
  const at = fields.at || limits.default_at
  const filterable = columns.columns.filter((column) => !column.isDone)
  const goneColumns = columns.status === 'ready' ? fields.columns.filter((slug) => !columns.columns.some((column) => column.slug === slug)) : []
  const toggleDay = (day) => onSchedule({ weekdays: fields.weekdays.includes(day) ? fields.weekdays.filter((item) => item !== day) : [...fields.weekdays, day].sort((a, b) => a - b) })
  const toggleColumn = (slug) => onSchedule({ columns: fields.columns.includes(slug) ? fields.columns.filter((item) => item !== slug) : [...fields.columns, slug] })

  const schedule = saved?.schedule ?? null
  let switchHelp
  if (!form.enabled) {
    switchHelp = 'Desligada. Ligue para começar a disparar nos horários. Horários que já passaram não disparam.'
  } else if (!dirty && saved?.enabled && schedule?.state === 'armed' && typeof schedule.next_fire_at === 'number') {
    switchHelp = `Ligada. Próximo disparo: ${formatServerWhen(schedule.next_fire_at, { iso: schedule.next_fire_local })} · ${schedule.next_fire_at <= serverNow() ? 'disparando…' : formatIn(schedule.next_fire_at)}.`
  } else if (!dirty && saved?.enabled && schedule && schedule.state !== 'armed') {
    switchHelp = 'Ligada. Sem próximo disparo.'
  } else {
    switchHelp = 'Ligada. Os próximos disparos aparecem abaixo e o primeiro é confirmado ao salvar.'
  }

  return (
    <section className="v3-auto-card v3-auto-trigger v3-auto-schedule" aria-labelledby="v3-auto-trigger-title" id="v3-auto-f-trigger">
      <h2 id="v3-auto-trigger-title" className="v3-type-label">Quando dispara</h2>

      <div className="v3-auto-trigger__switch">
        <button
          type="button"
          role="switch"
          aria-checked={form.enabled}
          aria-describedby="v3-auto-trigger-switch-help"
          id="v3-auto-f-sch-switch"
          className="v3-auto-switch"
          onClick={() => onEnabledChange(!form.enabled)}
        >
          <span className="v3-auto-switch__track" aria-hidden="true"><span className="v3-auto-switch__thumb" /></span>
          <span className="v3-type-body-sm">{form.enabled ? 'Ligada' : 'Desligada'}</span>
        </button>
        <span id="v3-auto-trigger-switch-help" className="v3-type-caption v3-auto-muted">{switchHelp}</span>
      </div>

      {kind === 'once' ? (
        <div className="v3-auto-schedule__row">
          <div className="v3-field">
            <label className="v3-field__label" htmlFor="v3-auto-f-sch-date">Data</label>
            <input
              id="v3-auto-f-sch-date"
              className="v3-input"
              type="date"
              value={fields.date}
              aria-invalid={problemOf('trigger_config.date') ? 'true' : undefined}
              aria-describedby="v3-auto-f-sch-date-error"
              onChange={(event) => onSchedule({ date: event.target.value })}
            />
            <FieldError id="v3-auto-f-sch-date-error" message={problemOf('trigger_config.date')} />
          </div>
          <ClockField fields={fields} onSchedule={onSchedule} problem={problemOf('trigger_config.at')} />
          <p className="v3-type-caption v3-auto-muted">Dispara uma vez. Depois disso a automação fica como “Disparo único já tratado”.</p>
        </div>
      ) : null}

      {kind === 'interval' ? (
        <div className="v3-auto-schedule__row">
          <div className="v3-field">
            <label className="v3-field__label" htmlFor="v3-auto-f-sch-every">A cada</label>
            <div className="v3-auto-inline-actions">
              <input
                id="v3-auto-f-sch-every"
                className="v3-input v3-auto-schedule__number"
                inputMode="numeric"
                value={fields.everyValue}
                aria-invalid={problemOf('trigger_config.every_minutes') ? 'true' : undefined}
                aria-describedby="v3-auto-f-sch-every-help"
                onChange={(event) => onSchedule({ everyValue: event.target.value.trim() })}
              />
              <select className="v3-input" aria-label="Unidade do intervalo" value={fields.everyUnit} onChange={(event) => onSchedule({ everyUnit: event.target.value })}>
                {INTERVAL_UNITS.map((unit) => <option key={unit.id} value={unit.id}>{unit.label}</option>)}
              </select>
            </div>
            <span id="v3-auto-f-sch-every-help" className={problemOf('trigger_config.every_minutes') ? 'v3-msg v3-msg--err' : 'v3-field__help'}>
              {problemOf('trigger_config.every_minutes')
                ?? (fields.everyUnit !== 'min' && minutes !== null ? `= ${intervalText(minutes) ?? `${minutes} min`}` : `De ${limits.interval_minutes.min} min a ${Math.round(limits.interval_minutes.max / 1440)} dias.`)}
            </span>
          </div>
          <p className="v3-type-caption v3-auto-muted">Conta a partir de quando você liga ou salva, e segue contando em tempo corrido. Não depende do fuso nem do horário de verão.</p>
          {terminalBurst ? (
            <div className="v3-callout v3-callout--warn" role="note">
              <DialogIcon name="alert" />
              <p>{`Cada execução abre um terminal novo: a cada ${minutes} min são até ${Math.floor(1440 / minutes)} por dia. Se o comando deixar processos para trás, eles se acumulam.`}</p>
            </div>
          ) : null}
        </div>
      ) : null}

      {kind === 'daily' ? (
        <div className="v3-auto-schedule__row">
          <ClockField fields={fields} onSchedule={onSchedule} problem={problemOf('trigger_config.at')} />
          <p className="v3-type-caption v3-auto-muted">Todos os dias, no fuso do servidor.</p>
        </div>
      ) : null}

      {kind === 'weekly' ? (
        <div className="v3-auto-schedule__row">
          <fieldset className="v3-auto-schedule__days" aria-describedby="v3-auto-f-sch-days-error">
            <legend className="v3-field__label">Dias da semana</legend>
            <div className="v3-auto-schedule__daygrid">
              {WEEKDAY_SHORT.map((label, index) => (
                <label key={label} className="v3-auto-schedule__day">
                  <input
                    id={`v3-auto-f-sch-day-${index + 1}`}
                    type="checkbox"
                    aria-label={`Dia da semana: ${WEEKDAY_LONG[index]}`}
                    checked={fields.weekdays.includes(index + 1)}
                    aria-invalid={problemOf('trigger_config.weekdays') ? 'true' : undefined}
                    onChange={() => toggleDay(index + 1)}
                  />
                  <span className="v3-type-body-sm" aria-hidden="true">{label}</span>
                </label>
              ))}
            </div>
            <Button variant="text" size="sm" className="v3-auto-touch" onClick={() => onSchedule({ weekdays: WORKDAYS })}>Dias úteis</Button>
            <FieldError id="v3-auto-f-sch-days-error" message={problemOf('trigger_config.weekdays')} />
          </fieldset>
          <ClockField fields={fields} onSchedule={onSchedule} problem={problemOf('trigger_config.at')} />
        </div>
      ) : null}

      {kind === 'before_due' ? (
        <div className="v3-auto-schedule__row">
          <div className="v3-field">
            <label className="v3-field__label" htmlFor="v3-auto-f-sch-before">Dias antes do prazo</label>
            <input
              id="v3-auto-f-sch-before"
              className="v3-input v3-auto-schedule__number"
              inputMode="numeric"
              value={fields.daysBefore}
              aria-invalid={problemOf('trigger_config.days_before') ? 'true' : undefined}
              aria-describedby="v3-auto-f-sch-before-help"
              onChange={(event) => onSchedule({ daysBefore: event.target.value.trim() })}
            />
            <span id="v3-auto-f-sch-before-help" className={problemOf('trigger_config.days_before') ? 'v3-msg v3-msg--err' : 'v3-field__help'}>
              {problemOf('trigger_config.days_before') ?? `De ${limits.days_before.min} a ${limits.days_before.max}.`}
            </span>
          </div>
          <ClockField fields={fields} onSchedule={onSchedule} problem={problemOf('trigger_config.at')} required={false} />
          {daysBefore !== null ? (
            <p className="v3-type-body-sm">
              {daysBefore === 0
                ? `Dispara no dia do prazo de cada card, às ${at}.`
                : `Dispara ${daysBefore} ${daysBefore === 1 ? 'dia' : 'dias'} antes do prazo de cada card, às ${at}.`}
            </p>
          ) : null}
          <fieldset id="v3-auto-f-sch-columns" className="v3-auto-schedule__columns" tabIndex={-1}>
            <legend className="v3-field__label">Colunas (opcional)</legend>
            {columns.status === 'loading' ? <p className="v3-type-caption v3-auto-muted">Carregando as colunas…</p> : null}
            {columns.status === 'failed' ? <p className="v3-msg v3-msg--err" role="alert">Não consegui carregar as colunas do Board.</p> : null}
            {goneColumns.map((slug) => (
              <label key={slug} className="v3-auto-check">
                <input type="checkbox" checked onChange={() => toggleColumn(slug)} />
                <span className="v3-type-body-sm"><DialogIcon name="alert" size={12} />{` “${slug}” (não existe mais)`}</span>
              </label>
            ))}
            {filterable.map((column) => (
              <label key={column.slug} className="v3-auto-check">
                <input type="checkbox" checked={fields.columns.includes(column.slug)} onChange={() => toggleColumn(column.slug)} />
                <span className="v3-type-body-sm">{column.label}</span>
              </label>
            ))}
            <span className="v3-field__help">Sem nenhuma marcada, vale para todas as colunas, menos a concluída.</span>
            <FieldError id="v3-auto-f-sch-columns-error" message={problemOf('trigger_config.columns')} />
          </fieldset>
          <p className="v3-type-body-sm">
            {`${dueScope} que têm prazo e não estão na coluna concluída. Subcards não entram. Prazo vazio ou em formato que eu não entenda deixa o card de fora. Mudar o prazo muda o horário do disparo; apagar o prazo cancela; um prazo novo que já passou não dispara. Cada card dispara uma vez por prazo.`}
          </p>
          <div className="v3-callout v3-callout--warn" role="note">
            <DialogIcon name="alert" />
            <p>
              Esta automação dispara sozinha, até de madrugada, com o texto do card. Quem escreve o card pode, sem você olhar, tentar dar ordens
              ao agente. Use card.title e card.description só se confiar em quem edita o Board.
            </p>
          </div>
        </div>
      ) : null}

      {kindNeedsZone(kind) ? <TimezoneBlock scheduleInfo={scheduleInfo} toast={toast} buttonId={TIMEZONE_FIX_BUTTON_ID} /> : null}

      <SchedulePreview
        preview={preview}
        kind={kind}
        at={fields.at}
        onFixZone={() => document.getElementById(TIMEZONE_FIX_BUTTON_ID)?.click()}
        allProjects={Boolean(scope) && scope.mode !== 'fixed'}
        projectName={scope?.projectName ?? null}
      />

      <label className="v3-auto-check">
        <input type="checkbox" checked={fields.skipMissed} onChange={(event) => onSchedule({ skipMissed: event.target.checked })} />
        <span>
          <span className="v3-type-body-sm">Pular perdidos</span>
          <span className="v3-type-caption v3-auto-muted v3-auto-block">
            Se o servidor estiver desligado, ou o computador suspenso, na hora do disparo, o padrão é rodar <b>uma</b> vez quando ele voltar,
            se o atraso for de até 24 h (nunca várias). Marque para pular em vez disso.
            {kindHasCard(kind) ? ' Não vale para cards que esperam vaga na fila.' : ''}
          </span>
        </span>
      </label>

      <p className="v3-type-body-sm">O TaskNexus precisa estar ligado na hora. Disparo que venceu com ele desligado ou suspenso é tratado como perdido (acima).</p>
      {kindHasCard(kind) ? null : (
        <p className="v3-type-body-sm">
          Se a execução anterior ainda estiver na fila, rodando ou esperando para tentar de novo, o próximo disparo é pulado, para não rodar duas ao mesmo tempo.
        </p>
      )}

      <details className="v3-auto-trigger__more">
        <summary className="v3-type-body-sm v3-auto-touch">Como o horário é tratado</summary>
        <ul className="v3-type-body-sm">
          <li>Hora que não existe no dia da troca do horário de verão (por exemplo 02:30) dispara no primeiro instante válido (03:00). Hora que acontece duas vezes dispara na primeira.</li>
          <li>Atraso de mais de 24 h: o disparo não roda e aparece em Execuções como pulado, com o motivo.</li>
          <li>Não há limite de 20 disparos por hora para horários; o limite é a fila de 20 execuções e as execuções simultâneas.</li>
          <li>“Rodar agora” não muda o próximo disparo.</li>
        </ul>
      </details>
    </section>
  )
}
