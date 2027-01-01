import { DialogIcon } from '../../components/Dialog/Dialog.jsx'

const MOVE_CARD_TOOL = 'mcp__escritorio-cards__mover_card'

// Lot 3.5 F4 (Designer F4.2): a Claude agent may move the card itself when the list grants `mover_card` or "Aprovar
// tudo" is on (it already lets the product's card tools through).
function agentCanMoveCard(form, kind) {
  return kind === 'claude' && (form.permissionMode === 'approve_all' || form.allowedTools.includes(MOVE_CARD_TOOL))
}

function Step({ id, checked, label, help, onChange, children }) {
  return (
    <div className="v3-auto-onfinish__step">
      <label className="v3-auto-check">
        <input id={id} type="checkbox" checked={checked} onChange={(event) => onChange(event.target.checked)} />
        <span>
          <span className="v3-type-body-sm">{label}</span>
          {help ? <span className="v3-type-caption v3-auto-muted v3-auto-block">{help}</span> : null}
        </span>
      </label>
      {checked ? <div className="v3-auto-onfinish__control">{children}</div> : null}
    </div>
  )
}

// When each step runs: always on screen (a closed decision of the gate), as three lines of text, never as colour.
function WhenEachRuns() {
  return (
    <ul className="v3-auto-onfinish__when v3-type-caption" aria-label="Quando cada passo roda">
      <li><b>Concluída ou concluída com avisos:</b> avisa e move o card.</li>
      <li><b>Falhou (inclui tentativas esgotadas):</b> só avisa. Não move.</li>
      <li><b>Cancelada por você:</b> nada acontece.</li>
    </ul>
  )
}

// The card "Ao finalizar (opcional)": two steps, independent and combinable. `columns` is the Board
// ({ status, columns }); `problem(field)` is the message of a field (or undefined).
export default function OnFinishCard({ form, kind, columns, problem, onChange, hasCard = true }) {
  const finish = form.onFinish
  const set = (patch) => onChange({ onFinish: { ...finish, ...patch } })
  const boardColumns = columns?.columns ?? []
  const ownColumn = form.triggerEvent === 'entered_column' && finish.moveEnabled && finish.moveColumn && finish.moveColumn === form.triggerColumn
  const moveError = problem('on_finish.move_to_column')
  const columnLabelOf = (slug) => boardColumns.find((column) => column.slug === slug)?.label ?? slug

  return (
    <fieldset className="v3-auto-card v3-auto-onfinish" id="v3-auto-f-onfinish" tabIndex={-1}>
      <legend className="v3-type-label">Ao finalizar (opcional)</legend>

      <Step
        id="v3-auto-f-onfinish-notify"
        checked={finish.notify}
        label="Me avisar"
        help="Avisa no seu aparelho e marca a execução como “pede atenção” em Execuções, sem som novo. Só chega a aparelho que já recebe avisos do TaskNexus; o resultado fica sempre em Execuções."
        onChange={(checked) => set({ notify: checked })}
      />

      {hasCard ? (
      <Step
        id="v3-auto-f-onfinish-movebox"
        checked={finish.moveEnabled}
        label="Mover o card para"
        help="Só move se o card ainda estiver na coluna em que estava quando a execução abriu. Se o card saiu dessa coluna, o passo é pulado sem erro."
        onChange={(checked) => set({ moveEnabled: checked, moveColumn: checked ? finish.moveColumn : '' })}
      >
        <div className="v3-field">
          <label className="v3-field__label" htmlFor="v3-auto-f-onfinish-move">Coluna de destino</label>
          <select
            id="v3-auto-f-onfinish-move"
            className="v3-input"
            value={finish.moveColumn}
            aria-invalid={moveError ? 'true' : undefined}
            onChange={(event) => set({ moveColumn: event.target.value })}
          >
            <option value="">Escolha uma coluna</option>
            {finish.moveColumn && columns?.status === 'ready' && !boardColumns.some((column) => column.slug === finish.moveColumn) ? (
              <option value={finish.moveColumn}>{`${finish.moveColumn} (não existe mais)`}</option>
            ) : null}
            {boardColumns.map((column) => <option key={column.slug} value={column.slug}>{column.label}</option>)}
          </select>
          {moveError ? <span className="v3-msg v3-msg--err">{moveError}</span> : null}
        </div>
        {kind === 'codex' ? (
          <div className="v3-callout v3-callout--warn" role="note">
            <DialogIcon name="alert" />
            <p>No codex, as ferramentas de card do Escritório não funcionam dentro da automação. Para mover o card, use este passo.</p>
          </div>
        ) : null}
        {agentCanMoveCard(form, kind) ? (
          <div className="v3-callout v3-callout--warn" role="note">
            <DialogIcon name="alert" />
            <p>
              O agente também pode mover o card. Se ele tirar o card da coluna em que estava quando a execução abriu, este
              passo é pulado e a execução registra “Mover pulado”.
            </p>
          </div>
        ) : null}
        {ownColumn ? (
          <div className="v3-callout v3-callout--warn" role="note">
            <DialogIcon name="alert" />
            <p>
              Esta automação é disparada pela coluna que você escolheu para mover o card. Ela não dispara de novo por causa do
              próprio movimento, mas outras automações podem.
            </p>
          </div>
        ) : null}
      </Step>
      ) : (
        <div className="v3-auto-onfinish__step">
          <p className="v3-type-body-sm v3-auto-muted">Este gatilho não tem card, então não há card para mover.</p>
          {finish.moveEnabled && finish.moveColumn ? (
            <div className="v3-callout v3-callout--warn" role="note">
              <DialogIcon name="alert" />
              <p>{`O passo “Mover o card para ${columnLabelOf(finish.moveColumn)}” foi desmarcado porque este gatilho não tem card.`}</p>
            </div>
          ) : null}
        </div>
      )}

      <WhenEachRuns />
    </fieldset>
  )
}
