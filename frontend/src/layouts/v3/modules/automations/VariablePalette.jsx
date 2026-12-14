import { useState } from 'react'
import Button from '../../components/Button/Button.jsx'
import { variablesUsed } from './automationModel.js'
import { MAX_PARAMS, PARAM_NAME, PARAM_TYPES, paramValueId, slugifyParam, variableToken } from './editorModel.js'

const VALUE_COUNTER_FROM = 1800
const PREVIOUS_COLUMN = 'card.previous_column'

function NewParam({ existing, onAdd, onCancel }) {
  const [label, setLabel] = useState('')
  const [identifier, setIdentifier] = useState('')
  const [edited, setEdited] = useState(false)
  const [type, setType] = useState('column')
  const [error, setError] = useState(null)
  const shownId = edited ? identifier : slugifyParam(label)

  const submit = (event) => {
    event.preventDefault()
    if (!label.trim()) return setError('Dê um nome ao parâmetro.')
    if (!PARAM_NAME.test(shownId)) return setError('O identificador usa letras minúsculas, números e _, começando por uma letra (até 32).')
    if (existing.some((param) => param.name === shownId)) return setError('Já existe um parâmetro com esse identificador.')
    onAdd({ name: shownId, type, label: label.trim().slice(0, 80) })
    return undefined
  }

  return (
    <form className="v3-auto-newparam" onSubmit={submit} aria-label="Novo parâmetro">
      <div className="v3-field">
        <label className="v3-field__label" htmlFor="v3-auto-np-label">Nome (aparece para quem roda)</label>
        <input id="v3-auto-np-label" className="v3-input" value={label} maxLength={80} placeholder="Coluna de destino" onChange={(event) => setLabel(event.target.value)} />
      </div>
      <div className="v3-field">
        <label className="v3-field__label" htmlFor="v3-auto-np-id">Identificador</label>
        <input
          id="v3-auto-np-id"
          className="v3-input v3-input--mono"
          value={shownId}
          maxLength={32}
          spellCheck={false}
          onChange={(event) => { setEdited(true); setIdentifier(event.target.value) }}
        />
        <span className="v3-field__help">Vira {`{{param.${shownId || 'identificador'}}}`} no comando.</span>
      </div>
      <div className="v3-field">
        <label className="v3-field__label" htmlFor="v3-auto-np-type">Tipo</label>
        <select id="v3-auto-np-type" className="v3-input" value={type} onChange={(event) => setType(event.target.value)}>
          {PARAM_TYPES.map((item) => <option key={item.id} value={item.id}>{item.label}</option>)}
        </select>
        <span className="v3-field__help">O valor guardado é preenchido na hora de rodar e pode ser trocado só naquela execução.</span>
      </div>
      {error ? <p className="v3-msg v3-msg--err" role="alert">{error}</p> : null}
      <div className="v3-auto-inline-actions">
        <Button type="submit" variant="primary" size="sm">Adicionar parâmetro</Button>
        <Button variant="secondary" size="sm" onClick={onCancel}>Cancelar</Button>
      </div>
    </form>
  )
}

// The stored value of a parameter: the one an event run uses (nobody types it) and the one "Rodar agora" starts from.
// A column is stored by its slug. `error` is the message of the field (or undefined).
function ParamValue({ param, columns, projects, required, error, onChange }) {
  const id = paramValueId(param.name)
  const value = param.value ?? ''
  const columnList = columns?.columns ?? []
  const gone = param.type === 'column' && value && columns?.status === 'ready' && !columnList.some((column) => column.slug === value)
  let control
  if (param.type === 'column') {
    control = (
      <select id={id} className="v3-input" value={value} aria-invalid={error ? 'true' : undefined} onChange={(event) => onChange(event.target.value)}>
        <option value="">Escolha uma coluna</option>
        {gone ? <option value={value}>{`${value} (não existe mais)`}</option> : null}
        {columnList.map((column) => <option key={column.slug} value={column.slug}>{column.label}</option>)}
      </select>
    )
  } else if (param.type === 'project') {
    control = (
      <select id={id} className="v3-input" value={value} aria-invalid={error ? 'true' : undefined} onChange={(event) => onChange(event.target.value)}>
        <option value="">Escolha um projeto</option>
        {projects.map((project) => <option key={project.key} value={project.key}>{project.name}</option>)}
      </select>
    )
  } else {
    control = (
      <input
        id={id}
        className="v3-input"
        type="text"
        maxLength={2000}
        value={value}
        aria-invalid={error ? 'true' : undefined}
        onChange={(event) => onChange(event.target.value)}
      />
    )
  }
  return (
    <div className={`v3-field v3-auto-paramvalue${error ? ' v3-auto-paramvalue--missing' : ''}`}>
      <label className="v3-field__label" htmlFor={id}>{`Valor de ${param.label}${required ? ' (obrigatório)' : ''}`}</label>
      {control}
      {error ? <span className="v3-msg v3-msg--err">{error}</span> : null}
      {param.type === 'text' && value.length >= VALUE_COUNTER_FROM ? <span className="v3-type-caption v3-auto-muted">{value.length} de 2000 caracteres.</span> : null}
    </div>
  )
}

// The palette of the editor: the variables of the trigger (from the server), the parameters this automation declares
// and, for Claude, the ready-made commands of the project. Activating an item inserts its token at the cursor of the
// command field (`{{…}}` for an agent that gets the text inline, `$env:TN_…` for the terminal).
//   variables: GET /capabilities `variables`   kind: the agent kind   commands: [{ name, description }] | null
//   triggerVariables: the names the chosen trigger gives (null = no filter); eventTrigger: the automation fires by itself (an event or
//   the clock); hasCard: the trigger carries a card (the group of card variables is absent when it does not)
//   columns: { status, columns } of the Board; projects: [{ key, name }]; usedParams: names the command uses
//   problemOf(field): the message of a field; onParamValue(name, value)
export default function VariablePalette({
  variables, kind, params, command, commands, commandsStatus, showCommands, onInsert, onInsertCommand, onAddParam, onRemoveParam,
  triggerVariables = null, eventTrigger = false, hasCard = true, columns = null, projects = [], usedParams = [], problemOf = () => undefined, onParamValue = () => {},
}) {
  const [adding, setAdding] = useState(false)
  const [removing, setRemoving] = useState(null)
  const used = variablesUsed(command)
  const allowed = triggerVariables ? new Set(triggerVariables) : null
  const automatic = variables.filter((variable) => variable.source !== 'param' && (!allowed || allowed.has(variable.name)))
  const previousHidden = allowed && !allowed.has(PREVIOUS_COLUMN) && variables.some((variable) => variable.name === PREVIOUS_COLUMN)

  const askRemove = (param) => {
    if (used.includes(`param.${param.name}`)) setRemoving(param.name)
    else onRemoveParam(param.name)
  }

  return (
    <section className="v3-auto-card v3-auto-palette" aria-label="Paleta de variáveis">
      <h3 className="v3-type-label" id="v3-auto-palette-auto">Automáticas · vêm do disparo</h3>
      <ul className="v3-auto-chips" aria-labelledby="v3-auto-palette-auto">
        {automatic.map((variable) => (
          <li key={variable.name}>
            <button type="button" className="v3-auto-varchip" onClick={() => onInsert(variableToken(variable.name, kind))}>
              <span className="v3-type-body-sm">{variable.label}</span>
              <span className="v3-type-mono-sm v3-auto-muted">{kind === 'terminal' ? `$env:${variable.env}` : `{{${variable.name}}}`}</span>
            </button>
          </li>
        ))}
      </ul>
      {previousHidden && hasCard ? <p className="v3-type-caption v3-auto-muted">“Coluna anterior” só existe quando o gatilho é um movimento de card.</p> : null}
      {hasCard ? null : <p className="v3-type-caption v3-auto-muted">Este gatilho não tem card. Só estão disponíveis a data do disparo e o número da execução.</p>}

      <h3 className="v3-type-label" id="v3-auto-f-params">Parâmetros · você define aqui</h3>
      {params.length === 0 ? <p className="v3-type-caption v3-auto-muted">Nenhum parâmetro ainda.</p> : null}
      {params.length > 0 ? <p className="v3-type-caption v3-auto-muted">O valor fica guardado na automação. No “Rodar agora” ele já vem preenchido e dá para trocar só naquela execução.</p> : null}
      <ul className="v3-auto-chips" aria-labelledby="v3-auto-f-params">
        {params.map((param) => (
          <li key={param.name} className="v3-auto-param">
            <button type="button" className="v3-auto-varchip" onClick={() => onInsert(variableToken(`param.${param.name}`, kind))}>
              <span className="v3-type-body-sm">{param.label}</span>
              <span className="v3-type-mono-sm v3-auto-muted">{kind === 'terminal' ? `$env:TN_PARAM_${param.name.toUpperCase()}` : `{{param.${param.name}}}`}</span>
            </button>
            <ParamValue
              param={param}
              columns={columns}
              projects={projects}
              required={eventTrigger && usedParams.includes(param.name)}
              error={problemOf(`params.${param.name}`)}
              onChange={(value) => onParamValue(param.name, value)}
            />
            <button type="button" className="v3-auto-linkbtn v3-type-caption" aria-label={`Remover o parâmetro ${param.label}`} onClick={() => askRemove(param)}>Remover</button>
            {removing === param.name ? (
              <span className="v3-msg v3-msg--warn" role="alert">
                Este parâmetro está no comando. Remover mesmo assim?{' '}
                <button type="button" className="v3-auto-linkbtn" onClick={() => { setRemoving(null); onRemoveParam(param.name) }}>Remover mesmo assim</button>{' '}
                <button type="button" className="v3-auto-linkbtn" onClick={() => setRemoving(null)}>Manter</button>
              </span>
            ) : null}
          </li>
        ))}
      </ul>
      {adding ? (
        <NewParam existing={params} onCancel={() => setAdding(false)} onAdd={(param) => { onAddParam(param); setAdding(false) }} />
      ) : (
        <Button variant="secondary" size="sm" className="v3-auto-touch" disabled={params.length >= MAX_PARAMS} onClick={() => setAdding(true)}>Novo parâmetro</Button>
      )}

      {showCommands ? (
        <>
          <h3 className="v3-type-label" id="v3-auto-palette-cmds">Comandos prontos do produto</h3>
          {commandsStatus === 'loading' ? <p className="v3-type-caption v3-auto-muted">Carregando os comandos…</p> : null}
          {commandsStatus === 'failed' ? <p className="v3-type-caption v3-auto-muted">Não consegui ler os comandos deste projeto.</p> : null}
          {commandsStatus === 'idle' ? <p className="v3-type-caption v3-auto-muted">Escolha o projeto para ver os comandos prontos.</p> : null}
          {commandsStatus === 'ready' && (commands ?? []).length === 0 ? <p className="v3-type-caption v3-auto-muted">Este projeto não tem comandos prontos.</p> : null}
          <ul className="v3-auto-chips" aria-labelledby="v3-auto-palette-cmds">
            {(commands ?? []).map((item) => (
              <li key={item.name}>
                <button type="button" className="v3-auto-varchip" onClick={() => onInsertCommand(`/${item.name}`)}>
                  <span className="v3-type-mono-sm">/{item.name}</span>
                  {item.description ? <span className="v3-type-caption v3-auto-muted">{item.description}</span> : null}
                </button>
              </li>
            ))}
          </ul>
        </>
      ) : (
        <p className="v3-type-caption v3-auto-muted">Comandos prontos só valem para o Claude.</p>
      )}
    </section>
  )
}
