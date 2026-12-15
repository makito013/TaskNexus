import { forwardRef } from 'react'
import { DialogIcon } from '../../components/Dialog/Dialog.jsx'
import SlashCommandInput from './SlashCommandInput.jsx'

const BRACED = /\{\{\s*([A-Za-z0-9_.]+)\s*\}\}/g
const ENVVAR = /\$env:(TN_[A-Z0-9_]+)/g

// The command in Portuguese: each variable is replaced by its label (a chip) so the text reads like a sentence. An
// unknown one stays visible as a problem chip. `variables` is the server's list, `params` the ones declared here.
export function readingParts(command, kind, variables, params) {
  const labels = new Map()
  for (const variable of variables) labels.set(kind === 'terminal' ? variable.env : variable.name, variable.label)
  for (const param of params) labels.set(kind === 'terminal' ? `TN_PARAM_${param.name.toUpperCase()}` : `param.${param.name}`, param.label)
  const pattern = kind === 'terminal' ? ENVVAR : BRACED
  const parts = []
  let last = 0
  for (const match of command.matchAll(pattern)) {
    if (match.index > last) parts.push({ type: 'text', text: command.slice(last, match.index) })
    const key = match[1]
    const label = labels.get(key)
    parts.push(label ? { type: 'chip', text: label } : { type: 'unknown', text: key })
    last = match.index + match[0].length
  }
  if (last < command.length) parts.push({ type: 'text', text: command.slice(last) })
  return parts
}

const PREVIOUS_COLUMN = 'card.previous_column'
const PREVIOUS_COLUMN_EXAMPLE = 'example-previous-column'

// The environment the terminal receives, as the server rendered it with example values, matched to the trigger (the
// same rule as the palette): `card.previous_column` only exists for the move triggers, and the server renders the
// preview without knowing the trigger, so its example line is added here for those triggers and dropped otherwise.
//   triggerVariables: the names the chosen trigger gives (null = no filter)
export function previewEnvEntries(env, variables, triggerVariables) {
  const previousEnv = variables.find((variable) => variable.name === PREVIOUS_COLUMN)?.env ?? 'TN_CARD_PREVIOUS_COLUMN'
  const entries = Object.entries(env).filter(([name]) => name !== previousEnv)
  const given = triggerVariables ? triggerVariables.includes(PREVIOUS_COLUMN) : false
  if (given) entries.push([previousEnv, env[previousEnv] ?? PREVIOUS_COLUMN_EXAMPLE])
  return entries
}

// The field "O que o agente executa": a textarea (not a contenteditable with chips: that fails with the virtual keyboard
// and with screen readers), the reading in Portuguese and "Como o agente recebe" (rendered by the server).
//   preview: { status, preview } of useCommandPreview     error: the problem text of the field, if any
//   slash: the "/" menu of the field (see SlashCommandInput); absent = no menu
const CommandField = forwardRef(function CommandField(
  { value, onChange, kind, variables, params, preview, error, slash = null, hasDescription, triggerVariables = null },
  ref,
) {
  const parts = readingParts(value, kind, variables, params)
  const hasVariable = parts.some((part) => part.type !== 'text')
  const problems = preview?.preview?.problems ?? []

  return (
    <section className="v3-auto-card v3-auto-command">
      <label className="v3-field__label" htmlFor="v3-auto-f-command">O que o agente executa</label>
      <p className="v3-field__help" id="v3-auto-command-help">
        Texto livre{kind === 'claude' ? ' ou comando pronto (/…)' : ''}. Use a paleta ao lado para inserir variáveis no ponto do cursor.
      </p>
      <SlashCommandInput
        id="v3-auto-f-command"
        ref={ref}
        className="v3-input v3-auto-textarea v3-type-body-lg"
        rows={5}
        spellCheck={false}
        value={value}
        onChange={onChange}
        slash={slash}
        idPrefix="v3-auto-slash-cmd"
        error={Boolean(error)}
        describedBy={`v3-auto-command-help${error ? ' v3-auto-command-error' : ''}`}
      />
      {error ? <p id="v3-auto-command-error" className="v3-msg v3-msg--err">{error}</p> : null}
      {hasDescription ? (
        <p className="v3-callout v3-callout--warn" role="note">
          <DialogIcon name="alert" />
          <span>
            A descrição do card vem de quem escreveu o card. Ela entra no comando como dado, mas pode tentar dar ordens ao agente.
          </span>
        </p>
      ) : null}

      {hasVariable ? (
        <div role="group" aria-label="Leitura em português" className="v3-auto-reading v3-type-body-sm">
          <span className="v3-type-eyebrow">Leitura em português</span>
          <p>
            {parts.map((part, index) => {
              if (part.type === 'text') return <span key={index}>{part.text}</span>
              if (part.type === 'chip') return <span key={index} className="v3-auto-readchip">{part.text}</span>
              return <span key={index} className="v3-auto-readchip v3-auto-readchip--unknown">Variável desconhecida: {part.text}</span>
            })}
          </p>
        </div>
      ) : null}

      <div className="v3-auto-asreceived" aria-label="Como o agente recebe">
        <span className="v3-type-eyebrow">Como o agente recebe</span>
        {!preview || preview.status === 'idle' ? <p className="v3-type-caption v3-auto-muted">Escreva o comando para ver como o agente o recebe.</p> : null}
        {preview?.status === 'failed' ? <p className="v3-type-caption v3-auto-muted">Não consegui montar a prévia agora.</p> : null}
        {preview?.preview?.text ? <pre className="v3-auto-pre v3-type-mono-sm">{preview.preview.text}</pre> : null}
        {preview?.preview?.env ? (
          <ul className="v3-auto-pre v3-type-mono-sm" aria-label="Variáveis de ambiente">
            {previewEnvEntries(preview.preview.env, variables, triggerVariables).map(([name, text]) => (
              <li key={name}>{name}={String(text).length > 120 ? `${String(text).slice(0, 119)}…` : String(text)}</li>
            ))}
          </ul>
        ) : null}
        {problems.length > 0 ? (
          <p className="v3-type-caption v3-auto-muted">A prévia usa valores de exemplo. Falta: {problems.map((problem) => problem.field ?? problem.code).join(', ')}.</p>
        ) : null}
      </div>
    </section>
  )
})

export default CommandField
