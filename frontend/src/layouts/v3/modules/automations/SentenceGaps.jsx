import { useEffect, useRef, useState } from 'react'
import { DialogIcon } from '../../components/Dialog/Dialog.jsx'
import { AGENT_KIND_LABELS } from './automationModel.js'
import { agentById, agentChoiceReason, capsOfAgent, kindOfAgent } from './editorModel.js'

const WHEN_SOON = [
  'Um card for criado', 'Um card for movido', 'Um card entrar numa coluna', 'Um card sair de uma coluna',
  'Todo dia, num horário', 'A cada N horas', 'N dias antes do prazo do card',
]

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
//   form, capabilities, projects [{ key, name }], onChange(patch), onAgentPick(agentId), onFocusCommand, onFocusField(id)
export default function SentenceGaps({ form, capabilities, projects, problems, onChange, onAgentPick, onFocusField }) {
  const [openGap, setOpenGap] = useState(null)
  const gapRefs = useRef({})
  const panelRef = useRef(null)
  const caps = capsOfAgent(capabilities, form.agentId)
  const agent = agentById(capabilities, form.agentId)
  const kind = kindOfAgent(capabilities, form.agentId)
  const agentName = agent ? (AGENT_KIND_LABELS[kind] ?? agent.name) : null
  const project = projects.find((item) => item.key === form.folderRef)
  const approveAll = form.permissionMode === 'approve_all'
  const flagged = new Set(problems.map((problem) => problem.field))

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
      : !caps.tool_allowlist ? 'numa área restrita fixa'
        : approveAll ? 'com Aprovar tudo'
          : `com ${form.allowedTools.length} ${form.allowedTools.length === 1 ? 'ferramenta permitida' : 'ferramentas permitidas'}`
  const timeValue = form.maxMinutes === '' ? (caps?.max_duration_required ? 'escolher…' : 'sem tempo definido') : `${form.maxMinutes} min`
  const verb = kind === 'terminal' ? 'rodar o comando abaixo' : 'executar o comando abaixo'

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
        <span>Quando</span>{gap('when', 'Quando', 'eu clicar em “Rodar agora”')}
        <span>, no</span>{gap('product', 'Produto', 'Board')}
        <span>, o</span>{gap('agent', 'Agente', agentName ?? 'escolher…', { danger: !agent || flagged.has('agent_id') })}
        <span>vai, no projeto</span>
        {gap('project', 'Projeto', !form.folderRef ? 'escolher…' : form.useCardFolder ? 'do card' : (project?.name ?? form.folderRef), { danger: !form.folderRef })}
        <span>,</span>
        <button type="button" className="v3-auto-gap v3-type-body-sm" aria-label={`Comando: ${verb}. Ir para o campo`} onClick={() => onFocusField('v3-auto-f-command')}>
          <span aria-hidden="true">{verb}</span>
        </button>
        <span>,</span>
        {gap('permissions', 'Permissões', permissionValue, { warn: approveAll && caps?.approve_all, danger: flagged.has('allowed_tools') })}
        <span>, por até</span>
        {gap('time', 'Tempo máximo', timeValue, { danger: flagged.has('max_duration_seconds') })}
        <span>.</span>
      </div>

      {openGap ? (
        <div id="v3-auto-gap-panel" className="v3-auto-gap-panel" ref={panelRef} role="group" aria-label="Escolha">
          {openGap === 'when' ? (
            <div role="radiogroup" aria-label="Quando">
              <Choice name="when" checked label="Eu clicar em “Rodar agora”" onChange={() => close()} />
              {WHEN_SOON.map((label) => <Choice key={label} name="when" disabled label={label} note="em breve" onChange={() => {}} />)}
            </div>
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
                  label={`${AGENT_KIND_LABELS[item.kind] ?? item.name}${item.name && AGENT_KIND_LABELS[item.kind] !== item.name ? ` (${item.name})` : ''}`}
                  note={agentChoiceReason(item) ?? (item.kind === 'claude' ? 'Via chat do TaskNexus' : 'Via terminal')}
                  onChange={() => { onAgentPick(item.id); close() }}
                />
              ))}
            </div>
          ) : null}
          {openGap === 'project' ? (
            <div>
              <div role="radiogroup" aria-label="Projeto">
                <Choice name="project-mode" checked={form.useCardFolder} label="O projeto do card" note="Dentro do mesmo workspace do projeto abaixo." onChange={() => onChange({ useCardFolder: true })} />
                <Choice name="project-mode" checked={!form.useCardFolder} label="Sempre o projeto escolhido abaixo" onChange={() => onChange({ useCardFolder: false })} />
              </div>
              <div className="v3-field">
                <label className="v3-field__label" htmlFor="v3-auto-f-project">{form.useCardFolder ? 'Projeto base' : 'Projeto'}</label>
                <select id="v3-auto-f-project" className="v3-input" value={form.folderRef} onChange={(event) => onChange({ folderRef: event.target.value })}>
                  <option value="">Escolha um projeto</option>
                  {projects.map((item) => <option key={item.key} value={item.key}>{item.name}</option>)}
                </select>
                <span className="v3-field__help">
                  {form.useCardFolder ? 'Onde o comando é conferido e o limite de onde o card pode estar.' : 'O agente trabalha nas pastas deste projeto.'}
                </span>
              </div>
            </div>
          ) : null}
          {openGap === 'permissions' ? (
            <p className="v3-type-body-sm">
              {kind === 'terminal' ? 'Sem restrições. O comando roda cru.'
                : !caps?.tool_allowlist ? 'Área restrita fixa. O codex escreve só na pasta do projeto e não pede aprovação. Você não escolhe ferramentas.'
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
