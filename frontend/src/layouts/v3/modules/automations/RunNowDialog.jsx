import { useMemo, useState } from 'react'
import Button from '../../components/Button/Button.jsx'
import Dialog, { DialogIcon } from '../../components/Dialog/Dialog.jsx'
import { useWorkspaceRegistry } from '../projects/useWorkspaceRegistry.js'
import { useAutomationsData } from './AutomationsContext.jsx'
import CardSearchSelect from './CardSearchSelect.jsx'
import { paramNamesUsed, usesCardVariable, variablesUsed } from './automationModel.js'
import { savedTriggerHasCard } from './editorModel.js'
import { describeRefusal } from './runErrors.js'
import { useBoardColumns } from './useBoardColumns.js'
import { useCommandPreview } from './useCommandPreview.js'
import { useRunById } from './useRuns.js'

const TITLE_ID = 'v3-auto-runnow-title'

function ParamField({ spec, value, onChange, columns, projects, invalid }) {
  const id = `v3-auto-param-${spec.name}`
  let control
  if (spec.type === 'column') {
    control = (
      <select id={id} className="v3-input" value={value} aria-invalid={invalid || undefined} onChange={(event) => onChange(event.target.value)}>
        <option value="">Escolha uma coluna</option>
        {value && !columns.some((column) => column.slug === value || column.label === value) ? <option value={value}>{value}</option> : null}
        {columns.map((column) => <option key={column.slug} value={column.slug}>{column.label}</option>)}
      </select>
    )
  } else if (spec.type === 'project') {
    control = (
      <select id={id} className="v3-input" value={value} aria-invalid={invalid || undefined} onChange={(event) => onChange(event.target.value)}>
        <option value="">Escolha uma pasta</option>
        {projects.map((project) => <option key={project.key} value={project.key}>{project.name}</option>)}
      </select>
    )
  } else {
    control = <input id={id} className="v3-input" type="text" value={value} aria-invalid={invalid || undefined} onChange={(event) => onChange(event.target.value)} />
  }
  return (
    <div className="v3-field">
      <label className="v3-field__label" htmlFor={id}>{spec.label}</label>
      {control}
    </div>
  )
}

function Resolved({ command, card, values, specs }) {
  const labels = new Map(specs.map((spec) => [`param.${spec.name}`, spec.label]))
  const known = {
    'card.title': card?.title, 'card.id': card ? String(card.id) : null, 'card.column': card?.column, 'card.project': card?.project_ref,
  }
  const rows = variablesUsed(command).map((name) => {
    if (name.startsWith('param.')) return [labels.get(name) ?? name, values[name.slice(6)] || null]
    if (name === 'trigger.date' || name === 'run.id') return [name === 'run.id' ? 'Id da execução' : 'Data do disparo', 'preenchido ao rodar']
    return [name, known[name] ?? (card ? 'valor do card, conferido ao rodar' : null)]
  })
  if (rows.length === 0) return null
  return (
    <dl className="v3-auto-resolved v3-type-body-sm" aria-label="Valores usados">
      {rows.map(([label, value]) => (
        <div key={label}>
          <dt className="v3-auto-muted">{label}</dt>
          <dd>{value ?? <span className="v3-auto-missing">sem valor</span>}</dd>
        </div>
      ))}
    </dl>
  )
}

// "Rodar agora": picks the card (when the command uses one, or when the run opens in the card's folder and there is no
// saved project to fall back to), asks the value of each parameter the command uses, shows what the agent will receive
// (rendered by the server) and creates the run.
export default function RunNowDialog({ automation, initialCard = null, onClose, onCreated, onViewRun }) {
  const { automations, runs, projectName } = useAutomationsData()
  const usesCard = usesCardVariable(automation.command)
  // Lot 3.5 (contract C19.3): "the card's folder" without a saved folder has nowhere to open without a card.
  const cardFolder = Boolean(automation.use_card_folder) && savedTriggerHasCard(automation)
  const folderNeedsCard = cardFolder && !automation.folder_ref
  const needsCard = usesCard || folderNeedsCard
  const fallbackName = cardFolder && automation.folder_ref && !usesCard
    ? (projectName?.(automation.folder_ref) || automation.folder_ref) : null
  // "Coluna anterior" only exists when a card really moved: a manual run has nothing to put there.
  const usesPreviousColumn = variablesUsed(automation.command).includes('card.previous_column') || automation.command.includes('TN_CARD_PREVIOUS_COLUMN')
  const byEvent = automation.trigger_type === 'card_event'
  const usedParams = useMemo(() => new Set(paramNamesUsed(automation.command)), [automation.command])
  const specs = useMemo(() => (automation.params ?? []).filter((spec) => usedParams.has(spec.name)), [automation.params, usedParams])
  const [card, setCard] = useState(initialCard)
  // The value stored on the automation starts each parameter; changing it here only counts for this run.
  const [values, setValues] = useState(() => Object.fromEntries((automation.params ?? []).filter((spec) => spec.value).map((spec) => [spec.name, spec.value])))
  const [busy, setBusy] = useState(false)
  const [refusal, setRefusal] = useState(null)
  const [cancelFailed, setCancelFailed] = useState(false)
  // The run that holds the card: a long pause may have left the loaded page, so it is then read by its id.
  const listedHolder = refusal?.runId ? runs?.runs?.find((item) => item.id === refusal.runId) ?? null : null
  const fetched = useRunById(listedHolder ? null : refusal?.runId ?? null)
  const holder = listedHolder ?? fetched.run
  const holderPaused = holder?.status === 'waiting_answers'
  const registry = useWorkspaceRegistry()
  const columns = useBoardColumns({ enabled: specs.some((spec) => spec.type === 'column') })
  const needsProjects = specs.some((spec) => spec.type === 'project')
  const projects = useMemo(() => (registry.index?.projects ?? []).filter((project) => !project.archived), [registry.index])

  const params = useMemo(
    () => Object.fromEntries(specs.map((spec) => [spec.name, (values[spec.name] ?? '').trim()]).filter(([, value]) => value)),
    [specs, values],
  )
  const missing = specs.filter((spec) => !params[spec.name])
  const blocked = (needsCard && !card) || missing.length > 0 || usesPreviousColumn
  const preview = useCommandPreview({ agentId: automation.agent_id, command: automation.command, params, cardId: card?.id, enabled: !blocked })

  const submit = async () => {
    if (blocked || busy) return
    setBusy(true)
    setRefusal(null)
    const body = { params }
    if (needsCard && card) body.card_id = card.id
    try {
      onCreated(await automations.runNow(automation.id, body))
    } catch (error) {
      setBusy(false)
      setCancelFailed(false)
      setRefusal({
        // The text of an active run depends on its state, so it is written at render time.
        text: error?.code === 'run_already_active' ? null : describeRefusal(error, { projectName }),
        cardId: card?.id ?? null,
        runId: error?.code === 'run_already_active' ? error.body?.run_id ?? null : null,
        field: error?.field ?? null,
      })
    }
  }

  const holderText = () => {
    const subject = `Já existe uma execução desta automação${refusal.cardId != null ? ` para o card #${refusal.cardId}` : ''}`
    if (holderPaused) return `${subject}, esperando a sua resposta no card. Responda para ela continuar, ou cancele a execução.`
    return `${subject}, ${holder?.status === 'waiting_retry' ? 'em espera' : 'em andamento'}.`
  }
  const cancelHolder = async () => {
    setCancelFailed(false)
    try {
      await runs.cancel(holder.id)
      setRefusal(null)
    } catch {
      setCancelFailed(true)
    }
  }

  const problems = preview.preview?.problems ?? []
  return (
    <Dialog
      open
      size="md"
      title="Rodar agora"
      titleId={TITLE_ID}
      onClose={busy ? () => {} : onClose}
      footer={(
        <>
          <span className="v3-dialog__footer-spacer" />
          <Button variant="secondary" onClick={onClose} disabled={busy}>Cancelar</Button>
          <Button variant="primary" className="v3-auto-runbtn" aria-disabled={blocked || undefined} disabled={busy} onClick={submit}>
            <svg viewBox="0 0 20 20" width="14" height="14" fill="currentColor" aria-hidden="true" focusable="false"><path d="M6 4l10 6-10 6z" /></svg>
            {busy ? 'Criando…' : 'Rodar agora'}
          </Button>
        </>
      )}
    >
      <p className="v3-type-body-sm v3-auto-muted">{automation.name}</p>

      {needsCard ? (
        <>
          {!usesCard ? <p className="v3-type-body-sm" id="v3-auto-runnow-card-why">Qual card usar? A execução abre na pasta dele.</p> : null}
          <CardSearchSelect value={card} onChange={setCard} invalid={refusal?.field === 'card_id'} />
        </>
      ) : (
        <p className="v3-type-body-sm v3-auto-muted">Este comando só usa variáveis que o app preenche sozinho. Pode rodar direto.</p>
      )}
      {fallbackName ? <p className="v3-type-caption v3-auto-muted">Sem card, roda na pasta {fallbackName}.</p> : null}

      {specs.some((spec) => spec.value) ? (
        <p className="v3-type-caption v3-auto-muted">Valor guardado na automação. Mudar aqui vale só para esta execução.</p>
      ) : null}
      {specs.map((spec) => (
        <ParamField
          key={spec.name}
          spec={spec}
          value={values[spec.name] ?? ''}
          onChange={(value) => setValues((current) => ({ ...current, [spec.name]: value }))}
          columns={columns.columns}
          projects={projects}
          invalid={refusal?.field === `params.${spec.name}`}
        />
      ))}

      {columns.status === 'failed' ? (
        <p className="v3-msg v3-msg--err" role="alert">
          Não consegui carregar as colunas do Board.{' '}
          <Button variant="text" size="sm" onClick={columns.retry}>Tentar de novo</Button>
        </p>
      ) : null}
      {needsProjects && registry.status === 'failed' ? (
        <p className="v3-msg v3-msg--err" role="alert">
          Não consegui carregar as pastas.{' '}
          <Button variant="text" size="sm" onClick={() => registry.refetch().catch(() => {})}>Tentar de novo</Button>
        </p>
      ) : null}

      {usesPreviousColumn ? (
        <p className="v3-callout v3-callout--warn v3-auto-missingnote" role="alert">
          <DialogIcon name="alert" />
          <span>Este comando usa a “Coluna anterior”, que só existe quando um card é movido de verdade. “Rodar agora” não tem essa informação.</span>
        </p>
      ) : null}

      {byEvent ? <p className="v3-type-caption v3-auto-muted">“Rodar agora” não conta no limite de 3 por hora.</p> : null}
      {automation.trigger_type === 'schedule' ? <p className="v3-type-caption v3-auto-muted">“Rodar agora” não muda o próximo disparo.</p> : null}

      {missing.length > 0 && (needsCard ? Boolean(card) : true) ? (
        <p className="v3-callout v3-callout--warn" role="alert">
          <DialogIcon name="alert" />
          <span>
            {missing.length === 1 ? `O parâmetro “${missing[0].label}” está sem valor.` : `Faltam os valores de: ${missing.map((spec) => `“${spec.label}”`).join(', ')}.`}
            {' '}A execução falharia antes de abrir o chat.
          </span>
        </p>
      ) : null}

      <Resolved command={automation.command} card={card} values={values} specs={automation.params ?? []} />

      {automation.permission_mode === 'approve_all' ? (
        <p className="v3-callout v3-callout--warn" role="note">
          <DialogIcon name="alert" />
          <span>Esta automação roda com Aprovar tudo. O agente não fica preso à pasta.</span>
        </p>
      ) : null}

      <section aria-label="O agente vai receber" className="v3-auto-preview">
        <h3 className="v3-type-eyebrow">O agente vai receber</h3>
        {blocked ? <p className="v3-type-caption v3-auto-muted">Preencha o que falta para ver o texto.</p> : null}
        {!blocked && preview.status === 'loading' && !preview.preview ? <p className="v3-type-caption v3-auto-muted" aria-live="polite">Preparando…</p> : null}
        {!blocked && preview.status === 'failed' ? <p className="v3-type-caption v3-auto-muted">Não consegui montar a prévia. Você ainda pode rodar.</p> : null}
        {!blocked && preview.preview?.text ? <pre className="v3-auto-pre v3-type-mono-sm">{preview.preview.text}</pre> : null}
        {!blocked && preview.preview?.env ? (
          <ul className="v3-auto-pre v3-type-mono-sm" aria-label="Variáveis de ambiente">
            {Object.entries(preview.preview.env).map(([name, value]) => (
              <li key={name}>{name}={String(value).length > 200 ? `${String(value).slice(0, 199)}…` : String(value)}</li>
            ))}
          </ul>
        ) : null}
        {!blocked && problems.length > 0 ? (
          <p className="v3-msg v3-msg--warn" role="status">A execução será recusada: {problems.map((problem) => problem.field ?? problem.code).join(', ')}.</p>
        ) : null}
      </section>

      {refusal ? (
        <p className="v3-callout v3-callout--warn" role="alert">
          <DialogIcon name="alert" />
          <span>
            {refusal.text ?? holderText()}
            {holderPaused ? (
              <>
                {' '}
                <Button variant="text" size="sm" onClick={cancelHolder}>Cancelar a execução</Button>
              </>
            ) : null}
            {cancelFailed ? ' Não consegui cancelar.' : null}
            {refusal.runId ? (
              <>
                {' '}
                <Button variant="text" size="sm" onClick={() => onViewRun(refusal.runId)}>Ver a execução</Button>
              </>
            ) : null}
          </span>
        </p>
      ) : null}
    </Dialog>
  )
}
