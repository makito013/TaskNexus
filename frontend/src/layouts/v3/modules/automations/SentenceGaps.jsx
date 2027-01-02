import { useEffect, useRef, useState } from 'react'
import { DialogIcon } from '../../components/Dialog/Dialog.jsx'
import { AGENT_KIND_LABELS, TRIGGER_OPTION_LABELS, agentChoiceLabel, fieldLabel, onFinishPhrase, triggerWords, usesCardVariable } from './automationModel.js'
import {
  agentById, agentChoiceReason, applyProjectMode, capsOfAgent, cardFilterOf, fallbackFolderOf, fallbackRemoved, finishConfigOf, fullPermissionText, isFilterable, joinNames, kindOfAgent, needsFolder, startConfigOf, triggerHasCard, triggerMeta,
} from './editorModel.js'
import { SCHEDULE_OPTION_LABELS, formSchedulePhrase, isScheduleKind, offeredKinds, scheduleLimits } from './scheduleModel.js'

// Where the focus goes when a kind of time trigger is picked: its first field that needs an answer (nothing is dropped silently).
const FIRST_SCHEDULE_FIELD = {
  once: 'v3-auto-f-sch-date', interval: 'v3-auto-f-sch-every', daily: 'v3-auto-f-sch-at', weekly: 'v3-auto-f-sch-day-1', before_due: 'v3-auto-f-sch-before',
}
// The entries of `capabilities.triggers` that are not events of a card (they only carry the variables of the time kinds).
const isTimeEntry = (event) => event === 'schedule' || event === 'before_due'

function Gap({ id, field, value, danger, warn, expanded, controls, onClick, innerRef }) {
  return (
    <button
      id={id}
      ref={innerRef}
      type="button"
      className={`v3-auto-gap v3-type-body-sm${danger ? ' v3-auto-gap--missing' : ''}${warn ? ' v3-auto-gap--warn' : ''}`}
      aria-label={`${field}: ${value}. Alterar`}
      aria-expanded={expanded}
      aria-controls={expanded ? controls : undefined}
      onClick={onClick}
    >
      {warn ? <DialogIcon name="alert" size={14} /> : null}
      <span aria-hidden="true">{value}</span>
      <svg viewBox="0 0 20 20" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false"><path d="M5 8l5 5 5-5" /></svg>
    </button>
  )
}

// The saved folder of a manual "Na pasta do card" (lot 3.5, Designer F1.1): the folder of a run without a card.
// Removing it is undone here until the automation is saved; the focus goes to "Desfazer".
//   usesCard: the command uses a card variable, so "Rodar agora" always asks for a card (and opens in its folder); without
//   one it runs straight in the fallback folder and offers no card (Designer, assumption 4).
function FallbackFolder({ usesCard = false, name, removed, onRemove, onUndo }) {
  const undoRef = useRef(null)
  const wasRemoved = useRef(removed)
  useEffect(() => {
    if (removed && !wasRemoved.current) undoRef.current?.focus()
    wasRemoved.current = removed
  }, [removed])
  if (removed) {
    return (
      <div className="v3-auto-legacy">
        <p id="v3-auto-legacy-removed" className="v3-type-caption">Depois de salvar, “Rodar agora” passa a pedir um card.</p>
        <button ref={undoRef} type="button" className="v3-auto-linkbtn v3-auto-touch" aria-describedby="v3-auto-legacy-removed" onClick={onUndo}>Desfazer</button>
      </div>
    )
  }
  return (
    <div className="v3-auto-legacy">
      <p className="v3-type-caption">
        <strong>{usesCard ? `Pasta reserva: ${name}` : `Sem card, roda na pasta ${name}`}</strong>
      </p>
      <p className="v3-type-caption v3-auto-muted">
        {usesCard ? 'O comando usa dados do card: o “Rodar agora” pede um card e roda na pasta dele.' : 'O “Rodar agora” não pede card.'}
      </p>
      <button type="button" className="v3-auto-linkbtn v3-auto-touch" onClick={onRemove}>Remover pasta reserva</button>
    </div>
  )
}

// The checkboxes of the filter: groups [{ key, label, options: [{ key, name }] }]; a group without a label is flat.
function FilterList({ legend, groups, selected, onToggle }) {
  return (
    <fieldset className="v3-auto-filter">
      <legend className="v3-type-caption v3-auto-muted">{legend}</legend>
      {groups.map((group) => (
        <div key={group.key} role="group" aria-label={group.label ?? undefined} className="v3-auto-filter__group">
          {group.label ? <span className="v3-type-caption v3-auto-muted v3-auto-filter__heading">{group.label}</span> : null}
          {group.options.map((option) => (
            <label key={option.key} className="v3-auto-check">
              <input type="checkbox" checked={selected.includes(option.key)} onChange={() => onToggle(option.key)} />
              <span className="v3-type-body-sm">{option.name}</span>
            </label>
          ))}
        </div>
      ))}
    </fieldset>
  )
}

// The groups of the two filters, from the workspaces of the registry ([{ key, name, folders: [{ key, name }] }]). A saved
// key the registry no longer has stays listed by its key, so it can be unchecked.
function filterGroups(workspaces, kind, selected) {
  const groups = kind === 'workspaces'
    ? [{ key: 'workspaces', label: null, options: workspaces.map(({ key, name }) => ({ key, name })) }]
    : workspaces.filter((workspace) => workspace.folders.length > 0).map((workspace) => ({ key: workspace.key, label: workspace.name, options: workspace.folders }))
  const known = new Set(groups.flatMap((group) => group.options.map((option) => option.key)))
  const gone = selected.filter((key) => !known.has(key))
  if (gone.length) groups.push({ key: 'gone', label: null, options: gone.map((key) => ({ key, name: key })) })
  return groups
}

function Choice({ name, checked, disabled, label, note, onChange }) {
  return (
    <label className={`v3-auto-choice${disabled ? ' v3-auto-choice--disabled' : ''}`}>
      <input type="radio" name={name} checked={checked} disabled={disabled} onChange={onChange} />
      <span>
        <span className="v3-type-body-sm">{label}</span>
        {note ? <span className="v3-type-caption v3-auto-muted v3-auto-block">{note}</span> : null}
      </span>
    </label>
  )
}

// "A regra, em uma frase": the sentence of the automation with its gaps as buttons. A gap opens its choice INLINE,
// right below the card (it pushes the content; nothing floats), one at a time; Esc closes it and the focus goes back
// to the gap. The gaps are the fields of the form, so this component writes through `onChange`.
//   form, capabilities, projects [{ key, name }] (the folders), workspaces [{ key, name, folders }], onChange(patch),
//   onAgentPick(agentId), onFocusCommand, onFocusField(id)
//   columns: { status, columns: [{ slug, label }] } of the Board; onTrigger(event): the person chose another trigger
export default function SentenceGaps({ form, capabilities, projects, workspaces = [], columns, problems, onChange, onAgentPick, onTrigger, onFocusField }) {
  const [openGap, setOpenGap] = useState(null)
  const gapRefs = useRef({})
  const panelRef = useRef(null)
  const caps = capsOfAgent(capabilities, form.agentId)
  const agent = agentById(capabilities, form.agentId)
  const kind = kindOfAgent(capabilities, form.agentId)
  const agentName = agent ? (AGENT_KIND_LABELS[kind] ?? agent.name) : null
  const project = projects.find((item) => item.key === form.folderRef)
  const projectNameOf = (key) => projects.find((item) => item.key === key)?.name ?? key
  const workspaceNameOf = (key) => workspaces.find((item) => item.key === key)?.name ?? key
  const approveAll = form.permissionMode === 'approve_all'
  const flagged = new Set(problems.map((problem) => problem.field))
  const event = form.triggerEvent
  const meta = triggerMeta(capabilities, event)
  const timed = isScheduleKind(event)
  const hasCard = triggerHasCard(event)
  const words = triggerWords(event)
  const timePhrase = timed ? formSchedulePhrase(event, form.schedule, { defaultAt: scheduleLimits(capabilities).default_at }) : null
  const boardColumns = columns?.columns ?? []
  const columnLabel = (slug) => boardColumns.find((column) => column.slug === slug)?.label ?? slug
  const columnGone = Boolean(form.triggerColumn) && columns?.status === 'ready' && !boardColumns.some((column) => column.slug === form.triggerColumn)
  const finishText = onFinishPhrase(finishConfigOf(form, caps), columnLabel) ?? 'não fazer nada'
  const startColumn = startConfigOf(form).move_to_column

  useEffect(() => {
    if (openGap) panelRef.current?.querySelector('input:not([disabled]), select')?.focus()
  }, [openGap])

  const close = (restoreFocus = true) => {
    const gap = openGap
    setOpenGap(null)
    if (restoreFocus && gap) window.setTimeout(() => gapRefs.current[gap]?.focus(), 0)
  }
  const toggle = (gap) => setOpenGap((current) => (current === gap ? null : gap))
  const onKeyDown = (event) => {
    if (event.key === 'Escape' && openGap) {
      event.preventDefault()
      event.stopPropagation()
      close()
    }
  }

  const permissionValue = !caps ? 'sem agente'
    : kind === 'terminal' ? 'sem restrições do TaskNexus'
      : caps.approve_all_required ? 'com permissão total'
        : !caps.tool_allowlist ? 'numa área restrita fixa'
        : approveAll ? 'com Aprovar tudo'
          : `com ${form.allowedTools.length} ${form.allowedTools.length === 1 ? 'ferramenta permitida' : 'ferramentas permitidas'}`
  const timeValue = form.maxMinutes === '' ? (caps?.max_duration_required ? 'escolher…' : 'sem tempo definido') : `${form.maxMinutes} min`
  const verb = kind === 'terminal' ? 'rodar o comando abaixo' : 'executar o comando abaixo'
  // Lot 3.5 (contract C19.2): the gap carries the whole clause of where the run opens.
  const cardFolder = form.useCardFolder && hasCard
  const filterable = isFilterable(form)
  const filterKind = filterable ? form.cardFilterKind : ''
  const filterKeys = cardFilterOf(form)?.keys ?? []
  const toggleFilterKey = (key) => {
    const field = form.cardFilterKind === 'workspaces' ? 'workspaceKeys' : 'folderKeys'
    onChange({ [field]: form[field].includes(key) ? form[field].filter((item) => item !== key) : [...form[field], key] })
  }
  const pickCardMode = (kind) => onChange({ ...applyProjectMode(form, true), cardFilterKind: kind })
  const fallback = fallbackFolderOf(form)
  const fallbackGone = fallbackRemoved(form)
  const folderMissing = needsFolder(form) && !form.folderRef
  // Two names fit the sentence; more than that is a count.
  const filterValue = () => {
    const byWorkspace = filterKind === 'workspaces'
    if (filterKeys.length === 0) return byWorkspace ? 'escolher os workspaces…' : 'escolher as pastas…'
    if (filterKeys.length > 2) return `só cards de ${filterKeys.length} ${byWorkspace ? 'workspaces' : 'pastas'}`
    const names = joinNames(filterKeys.map(byWorkspace ? workspaceNameOf : projectNameOf))
    if (byWorkspace) return `só cards ${filterKeys.length > 1 ? 'dos workspaces' : 'do workspace'} ${names}`
    return `só cards ${filterKeys.length > 1 ? 'das pastas' : 'da pasta'} ${names}`
  }
  const projectValue = cardFolder
    ? (filterKind ? `na pasta do card, ${filterValue()}` : 'na pasta do card')
    : form.folderRef ? `na pasta ${project?.name ?? form.folderRef}` : 'escolher a pasta…'

  const pickTrigger = (next) => {
    onTrigger(next)
    setOpenGap(null)
    const needs = isScheduleKind(next) ? null : triggerMeta(capabilities, next)?.needs
    // The old choice of the column, field or schedule fields was dropped: the focus goes to what now asks for an answer.
    if (needs === 'column' || needs === 'field') window.setTimeout(() => document.getElementById(`v3-auto-gap-${needs}`)?.focus(), 0)
    else if (isScheduleKind(next)) window.setTimeout(() => document.getElementById(FIRST_SCHEDULE_FIELD[next])?.focus(), 0)
    else window.setTimeout(() => gapRefs.current.when?.focus(), 0)
  }
  const columnValue = columnGone ? `“${form.triggerColumn}” (não existe mais)`
    : event === 'created' ? (form.triggerColumn ? `na coluna ${columnLabel(form.triggerColumn)}` : 'em qualquer coluna')
      : (form.triggerColumn ? columnLabel(form.triggerColumn) : 'escolher…')

  const gap = (key, field, value, extra = {}) => (
    <Gap
      id={`v3-auto-gap-${key}`}
      innerRef={(node) => { gapRefs.current[key] = node }}
      field={field}
      value={value}
      expanded={openGap === key}
      controls="v3-auto-gap-panel"
      onClick={() => toggle(key)}
      {...extra}
    />
  )

  return (
    <section className="v3-auto-card v3-auto-sentence" onKeyDown={onKeyDown}>
      <span className="v3-type-eyebrow">A regra, em uma frase</span>
      <div role="group" aria-label="A regra, em uma frase" className="v3-auto-sentence__text v3-type-body-lg">
        {timed ? null : <span>Quando</span>}
        {gap('when', 'Quando', timed ? (timePhrase ?? 'escolher o horário…') : words.lead, {
          danger: flagged.has('trigger_config') || flagged.has('trigger_type') || flagged.has('trigger_config.kind') || (timed && !timePhrase),
        })}
        {!timed && meta?.needs === 'column' ? (
          <>
            {words.connector ? <span>{words.connector}</span> : null}
            {gap('column', 'Coluna', columnValue, { danger: flagged.has('trigger_config.column') || (meta.required && !form.triggerColumn), warn: columnGone })}
          </>
        ) : null}
        {!timed && meta?.needs === 'field' ? gap('field', 'Campo', form.triggerField ? fieldLabel(form.triggerField) : 'escolher…', { danger: flagged.has('trigger_config.field') || !form.triggerField }) : null}
        <span>, no</span>{gap('product', 'Produto', 'Board')}
        <span>, o</span>{gap('agent', 'Agente', agentName ?? 'escolher…', { danger: !agent || flagged.has('agent_id') })}
        <span>vai,</span>
        {gap('project', 'Pasta', projectValue, {
          danger: folderMissing || flagged.has('folder_ref') || flagged.has('card_filter') || (Boolean(filterKind) && filterKeys.length === 0),
        })}
        <span>,</span>
        <button type="button" className="v3-auto-gap v3-type-body-sm" aria-label={`Comando: ${verb}. Ir para o campo`} onClick={() => onFocusField('v3-auto-f-command')}>
          <span aria-hidden="true">{verb}</span>
        </button>
        <span>,</span>
        {gap('permissions', 'Permissões', permissionValue, { warn: approveAll && caps?.approve_all, danger: flagged.has('allowed_tools') })}
        <span>, por até</span>
        {gap('time', 'Tempo máximo', timeValue, { danger: flagged.has('max_duration_seconds') })}
        <span>, e, ao terminar,</span>
        {gap('finish', 'Ao terminar', finishText, { danger: [...flagged].some((field) => field.startsWith('on_finish.')) })}
        <span>.</span>
        {startColumn ? (
          <>
            <span>Ao começar, a automação move o card</span>
            {gap('start', 'Ao iniciar', `para ${columnLabel(startColumn)}`, { danger: flagged.has('on_start.move_to_column') })}
            <span>.</span>
          </>
        ) : null}
      </div>
      {cardFolder && event === 'manual' && !form.folderRef && !form.savedFolderRef ? (
        <p className="v3-type-caption v3-auto-muted">
          “Rodar agora” vai pedir um card: a execução abre na pasta dele. Para rodar sem card, escolha uma pasta fixa na lacuna da pasta.
        </p>
      ) : null}

      {openGap ? (
        <div id="v3-auto-gap-panel" className="v3-auto-gap-panel" ref={panelRef} role="group" aria-label="Escolha">
          {openGap === 'when' ? (
            <div role="radiogroup" aria-label="Quando">
              <div role="group" aria-label="Por evento do card">
                {(capabilities.triggers?.length ? capabilities.triggers.map((item) => item.event).filter((item) => !isTimeEntry(item)) : ['manual']).map((item) => (
                  <Choice
                    key={item}
                    name="when"
                    checked={item === event}
                    label={TRIGGER_OPTION_LABELS[item] ?? item}
                    onChange={() => pickTrigger(item)}
                  />
                ))}
              </div>
              {offeredKinds(capabilities).length > 0 ? (
                <div role="group" aria-label="Por horário">
                  {offeredKinds(capabilities).map((item) => (
                    <Choice key={item} name="when" checked={item === event} label={SCHEDULE_OPTION_LABELS[item]} onChange={() => pickTrigger(item)} />
                  ))}
                </div>
              ) : null}
              {timed ? (
                <p className="v3-type-caption">
                  <button type="button" className="v3-auto-linkbtn" onClick={() => { close(false); onFocusField(FIRST_SCHEDULE_FIELD[event]) }}>Ir para o horário</button>
                </p>
              ) : null}
            </div>
          ) : null}
          {openGap === 'column' ? (
            <div role="radiogroup" aria-label="Coluna">
              {columns?.status === 'loading' ? <p className="v3-type-caption v3-auto-muted">Carregando as colunas…</p> : null}
              {columns?.status === 'failed' ? <p className="v3-msg v3-msg--err" role="alert">Não consegui carregar as colunas do Board.</p> : null}
              {event === 'created' ? (
                <Choice name="trigger-column" checked={!form.triggerColumn} label="Qualquer coluna" onChange={() => { onChange({ triggerColumn: '' }); close() }} />
              ) : null}
              {columnGone ? (
                <Choice name="trigger-column" checked label={`“${form.triggerColumn}” (não existe mais)`} note="Escolha outra coluna." onChange={() => {}} />
              ) : null}
              {boardColumns.map((column) => (
                <Choice
                  key={column.slug}
                  name="trigger-column"
                  checked={form.triggerColumn === column.slug}
                  label={column.label}
                  note={column.slug}
                  onChange={() => { onChange({ triggerColumn: column.slug }); close() }}
                />
              ))}
            </div>
          ) : null}
          {openGap === 'field' ? (
            <div>
              <div role="radiogroup" aria-label="Campo">
                {(capabilities.trigger_fields ?? []).map((field) => (
                  <Choice key={field} name="trigger-field" checked={form.triggerField === field} label={fieldLabel(field)} onChange={() => { onChange({ triggerField: field }); close() }} />
                ))}
              </div>
              <p className="v3-type-caption v3-auto-muted">Para mudança de coluna, use “Um card entrar numa coluna”.</p>
            </div>
          ) : null}
          {openGap === 'start' ? (
            <p className="v3-type-body-sm">
              O movimento do início fica no cartão “Ao iniciar”.{' '}
              <button type="button" className="v3-auto-linkbtn" onClick={() => { close(false); onFocusField('v3-auto-f-onstart-move') }}>Ir para o ao iniciar</button>
            </p>
          ) : null}
          {openGap === 'finish' ? (
            <p className="v3-type-body-sm">
              Os passos do ao finalizar ficam no cartão “Ao finalizar”.{' '}
              <button type="button" className="v3-auto-linkbtn" onClick={() => { close(false); onFocusField('v3-auto-f-onfinish') }}>Ir para o ao finalizar</button>
            </p>
          ) : null}
          {openGap === 'product' ? (
            <div role="radiogroup" aria-label="Produto">
              <Choice name="product" checked label="Board (cards)" onChange={() => close()} />
              <Choice name="product" disabled label="Tarefas" note="em breve" onChange={() => {}} />
              <Choice name="product" disabled label="Finanças" note="em breve" onChange={() => {}} />
            </div>
          ) : null}
          {openGap === 'agent' ? (
            <div role="radiogroup" aria-label="Agente">
              {capabilities.agents.map((item) => (
                <Choice
                  key={item.id}
                  name="agent"
                  checked={item.id === form.agentId}
                  disabled={!item.available}
                  label={agentChoiceLabel(item.kind, item.name)}
                  note={agentChoiceReason(item) ?? (item.kind === 'claude' ? 'Via chat do TaskNexus' : 'Via terminal')}
                  onChange={() => { onAgentPick(item.id); close() }}
                />
              ))}
            </div>
          ) : null}
          {openGap === 'project' ? (
            <div>
              <div role="radiogroup" aria-label="Pasta">
                {hasCard ? (
                  <Choice
                    name="project-mode"
                    checked={cardFolder && !filterKind}
                    label="Na pasta do card"
                    note="Cada execução abre na pasta do card, como um chat novo aberto nela."
                    onChange={() => pickCardMode('')}
                  />
                ) : null}
                {hasCard && event !== 'manual' ? (
                  <>
                    <Choice
                      name="project-mode"
                      checked={filterKind === 'workspaces'}
                      label="Só cards dos workspaces escolhidos"
                      note="Qualquer pasta deles. A execução abre na pasta do card."
                      onChange={() => pickCardMode('workspaces')}
                    />
                    <Choice
                      name="project-mode"
                      checked={filterKind === 'folders'}
                      label="Só cards das pastas escolhidas"
                      note="A execução abre na pasta do card."
                      onChange={() => pickCardMode('folders')}
                    />
                  </>
                ) : null}
                <Choice name="project-mode" checked={!cardFolder} label="Sempre a pasta escolhida abaixo" onChange={() => onChange(applyProjectMode(form, false))} />
              </div>
              {filterKind ? (
                <FilterList
                  legend={filterKind === 'workspaces' ? 'Workspaces que disparam' : 'Pastas que disparam'}
                  groups={filterGroups(workspaces, filterKind, filterKeys)}
                  selected={filterKeys}
                  onToggle={toggleFilterKey}
                />
              ) : null}
              {fallback || fallbackGone ? (
                <FallbackFolder
                  usesCard={usesCardVariable(form.command)}
                  name={projectNameOf(fallback || form.savedFolderRef)}
                  removed={fallbackGone}
                  onRemove={() => onChange({ folderRef: '' })}
                  onUndo={() => onChange({ folderRef: form.savedFolderRef })}
                />
              ) : null}
              {cardFolder ? null : (
                <div className="v3-field">
                  <label className="v3-field__label" htmlFor="v3-auto-f-project">Pasta</label>
                  <select id="v3-auto-f-project" className="v3-input" value={form.folderRef} onChange={(event) => onChange({ folderRef: event.target.value })}>
                    <option value="">Escolha uma pasta</option>
                    {projects.map((item) => <option key={item.key} value={item.key}>{item.name}</option>)}
                  </select>
                  <span className="v3-field__help">O agente trabalha nesta pasta.</span>
                </div>
              )}
            </div>
          ) : null}
          {openGap === 'permissions' && caps?.approve_all_required ? (
            <p className="v3-callout v3-callout--warn v3-type-body-sm">
              {fullPermissionText(agentName)}{' '}
              <button type="button" className="v3-auto-linkbtn" onClick={() => { close(false); onFocusField('v3-auto-f-permissions') }}>Ir para as permissões</button>
            </p>
          ) : openGap === 'permissions' ? (
            <p className="v3-type-body-sm">
              {kind === 'terminal' ? 'Sem restrições. O comando roda cru.'
                : !caps?.tool_allowlist ? 'Área restrita fixa. O codex escreve só na pasta da execução e não pede aprovação. Você não escolhe ferramentas.'
                  : 'As ferramentas e o Aprovar tudo ficam no cartão “Permissões do agente”, logo abaixo.'}{' '}
              {caps?.tool_allowlist ? (
                <button type="button" className="v3-auto-linkbtn" onClick={() => { close(false); onFocusField('v3-auto-f-permissions') }}>Ir para as permissões</button>
              ) : null}
            </p>
          ) : null}
          {openGap === 'time' ? (
            <p className="v3-type-body-sm">
              O tempo máximo fica no cartão “Tempo máximo”.{' '}
              <button type="button" className="v3-auto-linkbtn" onClick={() => { close(false); onFocusField('v3-auto-f-time') }}>Ir para o tempo máximo</button>
            </p>
          ) : null}
          <button type="button" className="v3-auto-linkbtn v3-type-caption" onClick={() => close()}>Fechar</button>
        </div>
      ) : null}
    </section>
  )
}
