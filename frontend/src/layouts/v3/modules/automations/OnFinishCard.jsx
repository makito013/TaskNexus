import Button from '../../components/Button/Button.jsx'
import { DialogIcon } from '../../components/Dialog/Dialog.jsx'
import { AGENT_KIND_LABELS } from './automationModel.js'
import { FEATURES, cardMoves, fieldIdFor, flowWarnings, pauseOn } from './editorModel.js'

const STAY_LABEL = 'deixar o card onde está'
const STAY_PHRASE = 'o card fica onde está'
const OTHER_AUTOMATIONS = 'Mover também pode disparar outras automações dessa coluna, e uma automação que espera o card na coluna de onde ele saiu pode ser pulada.'
// Notes that only inform: they are shown, and never counted as something to check.
const NOTES = new Set(['command_need_not_move', 'other_automations'])

const WARNING_TEXTS = {
  open_destination_missing: () => 'Escolha o destino para quando houver pergunta. Até lá, nesse caso o card fica onde está.',
  ask_not_allowed: () => 'O agente não tem permissão para perguntar no card. A condição só vale para perguntas que já estavam lá.',
  agent_cannot_ask: ({ kind }) => `Com o ${AGENT_KIND_LABELS[kind] ?? kind} o agente não consegue perguntar no card. A condição só vale para perguntas que já estavam lá.`,
  start_is_trigger: () => 'A coluna de início é a mesma do gatilho: o movimento não tem efeito.',
  destination_is_trigger: ({ event }) => (event === 'entered_column'
    ? 'Esta automação é disparada pela coluna que você escolheu para mover o card. Ela não dispara de novo por causa do próprio movimento, mas outras automações podem.'
    : 'Este destino é a coluna do gatilho: o card volta para ela. Esta automação não dispara de novo por causa do próprio movimento, mas outras podem.'),
  agent_can_move: () => 'O agente também pode mover o card. Se ele tirar o card da coluna onde a automação o espera, o movimento seguinte é pulado e a execução registra “Mover pulado”.',
  codex_card_tools: () => 'No codex, as ferramentas de card do Escritório não funcionam dentro da automação. Para mover o card, use estes passos.',
  command_need_not_move: () => 'O comando não precisa mais pedir para o agente mover o card: se pedir, ele ainda pode mover por conta própria.',
  other_automations: () => OTHER_AUTOMATIONS,
}
const focusById = (id) => document.getElementById(id)?.focus()

const columnLabelIn = (columns) => (slug) => columns?.columns?.find((column) => column.slug === slug)?.label ?? slug

function Warning({ warning }) {
  const text = WARNING_TEXTS[warning.code](warning.params)
  if (NOTES.has(warning.code)) return <p className="v3-type-caption v3-auto-muted">{text}</p>
  return (
    <div className="v3-callout v3-callout--warn" role="note">
      <DialogIcon name="alert" />
      <div>
        <p>{text}</p>
        {warning.code === 'ask_not_allowed' ? (
          <button type="button" className="v3-auto-linkbtn v3-auto-touch" onClick={() => focusById('v3-auto-f-permissions')}>Ir para as permissões</button>
        ) : null}
      </div>
    </div>
  )
}

const warningList = (warnings) => warnings.map((warning) => <Warning key={`${warning.code}:${warning.field}`} warning={warning} />)

// A gap of a sentence: where the card goes. `value` null is "not chosen yet", '' is "stays where it is".
function ColumnSelect({ id, label, value, columns, error, hideDone = false, onChange }) {
  const all = columns?.columns ?? []
  const gone = value && columns?.status === 'ready' && !all.some((column) => column.slug === value)
  return (
    <>
      <select
        id={id}
        className="v3-input v3-auto-move"
        aria-label={label}
        aria-invalid={error ? 'true' : undefined}
        aria-describedby={error ? `${id}-error` : undefined}
        value={value ?? '?'}
        onChange={(event) => onChange(event.target.value)}
      >
        {value === null ? <option value="?" disabled>escolher o destino</option> : null}
        <option value="">{STAY_LABEL}</option>
        {gone ? <option value={value}>{`${value} (não existe mais)`}</option> : null}
        {all.filter((column) => !hideDone || !column.isDone || column.slug === value).map((column) => (
          <option key={column.slug} value={column.slug}>{`mover para ${column.label}`}</option>
        ))}
      </select>
      {error ? <span id={`${id}-error`} className="v3-msg v3-msg--err">{error}</span> : null}
    </>
  )
}

function Outcome({ tag, text, children }) {
  return (
    <div className="v3-auto-outcome">
      <p className="v3-auto-outcome__tag">
        <b className="v3-type-body-sm">{tag}</b>
        <span className="v3-type-caption v3-auto-muted">{text}</span>
      </p>
      <div className="v3-auto-outcome__control">{children}</div>
    </div>
  )
}

// When each step runs: always on screen (a closed decision of the gate), as three lines of text, never as colour.
function WhenEachRuns({ paused }) {
  return (
    <ul className="v3-auto-onfinish__when v3-type-caption" aria-label="Quando cada passo roda">
      {paused ? <li><b>Com pergunta sem resposta:</b> pausa e espera você; os passos abaixo só rodam quando terminar de verdade.</li> : null}
      <li><b>Concluída ou concluída com avisos:</b> avisa e move o card para o destino escolhido.</li>
      <li><b>Falhou (inclui tentativas esgotadas):</b> avisa, e só move o card se houver destino em “Se falhar”.</li>
      <li><b>Cancelada por você:</b> nada acontece.</li>
    </ul>
  )
}

// The switch of the pause (card 465). An agent that cannot go on with the answers sees it off, with the reason.
function PauseSwitch({ checked, supported, error, warnings, onChange }) {
  return (
    <div className="v3-auto-pause">
      <label className="v3-auto-check">
        <input
          id="v3-auto-f-onfinish-pause"
          type="checkbox"
          checked={supported && checked}
          disabled={!supported}
          aria-invalid={error ? 'true' : undefined}
          onChange={(event) => onChange(event.target.checked)}
        />
        <span>
          <span className="v3-type-body-sm">Pausar enquanto houver pergunta sem resposta</span>
          {supported ? null : <span className="v3-type-caption v3-auto-muted v3-auto-block">Indisponível para este agente.</span>}
        </span>
      </label>
      {error ? <span className="v3-msg v3-msg--err">{error}</span> : null}
      {supported && checked ? (
        <>
          <p className="v3-type-caption v3-auto-muted">Enquanto espera, o card não muda de coluna. Ele ganha a marcação de pergunta e o assistente avisa você.</p>
          <p className="v3-type-caption v3-auto-muted">Sem prazo. A vaga é liberada, e ao responder ela vira a próxima da fila.</p>
          <p className="v3-type-caption v3-auto-muted">Quando todas forem respondidas, ela espera 90 segundos e continua no mesmo chat.</p>
          <p className="v3-type-caption v3-auto-muted">Para rodar um card por vez, use Execuções simultâneas = 1.</p>
        </>
      ) : null}
      {warningList(warnings)}
    </div>
  )
}

const MODES = [['by_questions', 'depende das perguntas'], ['always', 'é sempre o mesmo']]

// The card moves of the editor: "Ao iniciar" (only with a card) and "Ao finalizar (opcional)", each destination in a
// sentence or a fixed line, and each warning next to what caused it. `columns` is the Board ({ status, columns });
// `problem(field)` is the message of a field (or undefined).
export default function OnFinishCard({ form, kind, agentCaps = null, columns, problem, onChange, hasCard = true }) {
  const finish = form.onFinish
  const set = (patch) => onChange({ onFinish: { ...finish, ...patch } })
  const warnings = flowWarnings(form, { kind, agentCaps })
  const paused = pauseOn(form, agentCaps)
  const at = (...fields) => warnings.filter((warning) => fields.includes(warning.field) && !NOTES.has(warning.code)
    && warning.code !== 'agent_can_move' && warning.code !== 'codex_card_tools' && warning.code !== 'moves_need_card')
  const general = warnings.filter((warning) => NOTES.has(warning.code) || warning.code === 'agent_can_move' || warning.code === 'codex_card_tools')
  const byQuestions = finish.finishMode === 'by_questions'
  const columnLabel = columnLabelIn(columns)

  return (
    <div className="v3-auto-flow">
      {hasCard ? (
        <fieldset className="v3-auto-card v3-auto-onfinish">
          <legend className="v3-type-label">Ao iniciar</legend>
          <div className="v3-auto-phrase">
            <span className="v3-type-body">Ao iniciar,</span>
            <ColumnSelect
              id="v3-auto-f-onstart-move"
              label="Ao iniciar"
              value={form.startColumn}
              columns={columns}
              hideDone
              error={problem('on_start.move_to_column')}
              onChange={(startColumn) => onChange({ startColumn })}
            />
          </div>
          <p className="v3-type-caption v3-auto-muted">Quem move é a automação, assim que o trabalho começa, sem gastar tokens.</p>
          {warningList(at('on_start.move_to_column'))}
        </fieldset>
      ) : null}

      <fieldset className="v3-auto-card v3-auto-onfinish" id="v3-auto-f-onfinish" tabIndex={-1}>
        <legend className="v3-type-label">Ao finalizar (opcional)</legend>

        {hasCard ? (
          <>
            {FEATURES.pauseOnQuestions && agentCaps ? (
              <PauseSwitch
                checked={finish.pause}
                supported={Boolean(agentCaps.answer_pause)}
                error={problem('on_finish.pause_on_questions')}
                warnings={at('on_finish.pause_on_questions')}
                onChange={(pause) => set({ pause })}
              />
            ) : null}
            <div className="v3-auto-mode" id="v3-auto-f-onfinish-mode" tabIndex={-1} role="group" aria-label="Quando termina bem, o destino do card">
              <span className="v3-type-body-sm">Quando termina bem, o destino do card</span>
              <div className="v3-auto-inline-actions">
                {MODES.map(([mode, label]) => (
                  <Button key={mode} variant="secondary" size="sm" className="v3-auto-touch" aria-pressed={finish.finishMode === mode} onClick={() => set({ finishMode: mode })}>{label}</Button>
                ))}
              </div>
              {problem('on_finish.move_by_questions') ? <span className="v3-msg v3-msg--err">{problem('on_finish.move_by_questions')}</span> : null}
            </div>
            {byQuestions ? (
              <>
                <Outcome tag="Se sim" text="há pergunta sem resposta">
                  {paused ? <p className="v3-type-body-sm">o card fica onde está e a execução espera você responder</p> : (
                    <>
                      <ColumnSelect
                        id="v3-auto-f-onfinish-open"
                        label="Se há pergunta sem resposta"
                        value={finish.openColumn}
                        columns={columns}
                        error={problem('on_finish.move_by_questions.open')}
                        onChange={(openColumn) => set({ openColumn })}
                      />
                      {warningList(at('on_finish.move_by_questions.open'))}
                    </>
                  )}
                </Outcome>
                <p className="v3-type-caption v3-auto-muted">Conta qualquer pergunta sem resposta no card, mesmo antiga ou de outra execução.</p>
                <Outcome tag="Se não" text="nenhuma pendente">
                  <ColumnSelect
                    id="v3-auto-f-onfinish-none"
                    label="Se não há pergunta sem resposta"
                    value={finish.noneColumn}
                    columns={columns}
                    error={problem('on_finish.move_by_questions.none')}
                    onChange={(noneColumn) => set({ noneColumn })}
                  />
                  {warningList(at('on_finish.move_by_questions.none'))}
                </Outcome>
              </>
            ) : (
              <Outcome tag="Sempre" text={paused ? 'depois que não houver pergunta pendente' : 'haja pergunta ou não'}>
                <ColumnSelect
                  id="v3-auto-f-onfinish-move"
                  label="Ao terminar"
                  value={finish.alwaysColumn}
                  columns={columns}
                  error={problem('on_finish.move_to_column')}
                  onChange={(alwaysColumn) => set({ alwaysColumn })}
                />
                {warningList(at('on_finish.move_to_column'))}
              </Outcome>
            )}
            <Outcome tag="Se falhar" text="esgotadas as tentativas">
              <ColumnSelect
                id="v3-auto-f-onfinish-failure"
                label="Se falhar"
                value={finish.failureColumn}
                columns={columns}
                error={problem('on_finish.move_on_failure')}
                onChange={(failureColumn) => set({ failureColumn })}
              />
              {form.startColumn && !finish.failureColumn ? (
                <span className="v3-type-caption v3-auto-muted">{`O card fica parado em ${columnLabel(form.startColumn)} até você mover.`}</span>
              ) : null}
              {warningList(at('on_finish.move_on_failure'))}
            </Outcome>
            <p className="v3-type-caption v3-auto-muted">Cancelar não move nada. Se alguém mover o card no meio, a automação não mexe mais nele.</p>
            {warningList(general)}
          </>
        ) : (
          <>
            <p className="v3-type-body-sm v3-auto-muted">Este gatilho não tem card, então não há card para mover.</p>
            {warnings.some((warning) => warning.code === 'moves_need_card') ? (
              <div className="v3-callout v3-callout--warn" role="note">
                <DialogIcon name="alert" />
                <p>Os movimentos de card escolhidos não vão ser salvos porque este gatilho não tem card.</p>
              </div>
            ) : null}
          </>
        )}

        <label className="v3-auto-check">
          <input id="v3-auto-f-onfinish-notify" type="checkbox" checked={finish.notify} onChange={(event) => set({ notify: event.target.checked })} />
          <span>
            <span className="v3-type-body-sm">Me avisar</span>
            <span className="v3-type-caption v3-auto-muted v3-auto-block">Avisa no seu aparelho e marca a execução como “pede atenção” em Execuções, sem som novo. Só chega a aparelho que já recebe avisos do TaskNexus; o resultado fica sempre em Execuções.</span>
          </span>
        </label>

        <WhenEachRuns paused={paused} />
      </fieldset>
    </div>
  )
}

function readback(form, columnLabel, paused) {
  const { finishMode, alwaysColumn, openColumn, noneColumn, failureColumn } = form.onFinish
  const goes = (column) => (column ? `o card vai para ${columnLabel(column)}` : STAY_PHRASE)
  const lines = [form.startColumn ? `Ao começar, a automação move o card para ${columnLabel(form.startColumn)}.` : `Ao começar, ${STAY_PHRASE}.`]
  if (paused) {
    lines.push('Se sobrar pergunta sem resposta, o card fica onde está e a execução pausa, sem prazo, liberando a vaga. Respondeu tudo, ela vira a próxima da fila, espera 90 segundos e continua no mesmo chat.',
      `Sem pergunta pendente, ${goes(finishMode === 'by_questions' ? noneColumn : alwaysColumn)}.`)
  } else if (finishMode === 'by_questions') {
    lines.push(`Se sobrar pergunta sem resposta, ${goes(openColumn)}.`, `Sem pergunta pendente, ${goes(noneColumn)}.`)
  } else {
    lines.push(`Ao terminar, haja pergunta ou não, ${goes(alwaysColumn)}.`)
  }
  const parked = form.startColumn && !failureColumn ? ` (parado em ${columnLabel(form.startColumn)})` : ''
  lines.push(`Se falhar, ${goes(failureColumn)}${parked}. Se você cancelar, nada mais é movido.`)
  return lines
}

function trail(form, columnLabel, paused) {
  const { finishMode, alwaysColumn, openColumn, noneColumn, failureColumn } = form.onFinish
  const to = (column) => (column ? columnLabel(column) : 'não move')
  return [
    `início: ${to(form.startColumn)}`,
    ...(paused ? ['com pergunta: fica onde está (pausa)'] : []),
    ...(finishMode === 'by_questions'
      ? [...(paused ? [] : [`com pergunta: ${to(openColumn)}`]), `sem pergunta: ${to(noneColumn)}`]
      : [`${paused ? 'sem pergunta' : 'fim'}: ${to(alwaysColumn)}`]),
    `falha: ${to(failureColumn)}`,
  ]
}

// The summary at the top of the editor: where the card goes in each case, and how many points ask for a look. Only for
// an automation that moves a card or pauses on its questions.
export function CardFlowSummary({ form, kind, agentCaps = null, columns }) {
  const paused = pauseOn(form, agentCaps)
  if (cardMoves(form, agentCaps).length === 0 && !paused) return null
  const columnLabel = columnLabelIn(columns)
  const points = flowWarnings(form, { kind, agentCaps }).filter((warning) => !NOTES.has(warning.code))
  return (
    <section className="v3-auto-card" aria-label="Resumo do card">
      <h2 className="v3-type-label">Resumo do card</h2>
      <ul className="v3-auto-trail v3-type-caption" aria-label="Caminho do card">
        {trail(form, columnLabel, paused).map((step) => <li key={step}>{step}</li>)}
      </ul>
      <ol className="v3-auto-readback v3-type-body-sm">
        {readback(form, columnLabel, paused).map((line) => <li key={line}>{line}</li>)}
      </ol>
      {points.length > 0 ? (
        <p className="v3-msg v3-msg--warn v3-auto-points">
          <DialogIcon name="alert" size={14} />
          <button type="button" className="v3-auto-linkbtn v3-auto-touch" onClick={() => focusById(fieldIdFor(points[0].field))}>
            {points.length === 1 ? '1 ponto para conferir' : `${points.length} pontos para conferir`}
          </button>
        </p>
      ) : null}
    </section>
  )
}
