import { AGENT_KIND_LABELS, hasBrokenVariable, minutesToSeconds, paramNamesUsed, secondsToMinutes, variablesUsed } from './automationModel.js'

// The form of the editor as a plain object, and the pure rules around it: what to send, what is wrong, what a change
// of agent would drop. The server validates the same things (capabilities are the single source); these are the
// checks that need no round trip.

export const PARAM_NAME = /^[a-z][a-z0-9_]{0,31}$/
export const MAX_PARAMS = 10
export const PARAM_TYPES = [
  { id: 'column', label: 'Coluna do Board' },
  { id: 'project', label: 'Projeto' },
  { id: 'text', label: 'Texto' },
]

// Where the focus goes for a field of a problem (the ids of the controls of the editor).
export const FIELD_IDS = {
  name: 'v3-auto-f-name',
  agent_id: 'v3-auto-gap-agent',
  folder_ref: 'v3-auto-gap-project',
  command: 'v3-auto-f-command',
  allowed_tools: 'v3-auto-f-permissions',
  permission_mode: 'v3-auto-f-permissions',
  approve_all_confirmed: 'v3-auto-f-permissions',
  max_duration_seconds: 'v3-auto-f-time',
  idle_end_seconds: 'v3-auto-f-idle',
  params: 'v3-auto-f-params',
  trigger_config: 'v3-auto-gap-when',
  trigger_type: 'v3-auto-gap-when',
  'trigger_config.event': 'v3-auto-gap-when',
  'trigger_config.column': 'v3-auto-gap-column',
  'trigger_config.field': 'v3-auto-gap-field',
  on_finish: 'v3-auto-f-onfinish',
  'on_finish.notify': 'v3-auto-f-onfinish',
  'on_finish.move_to_column': 'v3-auto-f-onfinish-move',
  'on_finish.custom': 'v3-auto-f-onfinish-custom',
  retry_max: 'v3-auto-f-retry',
}

export const FIELD_LABELS = {
  name: 'Nome da automação',
  agent_id: 'Agente',
  folder_ref: 'Projeto',
  command: 'O que o agente executa',
  allowed_tools: 'Permissões do agente',
  permission_mode: 'Permissões do agente',
  approve_all_confirmed: 'Permissões do agente',
  max_duration_seconds: 'Tempo máximo',
  idle_end_seconds: 'Tempo parado sem avisar',
  params: 'Parâmetros',
  trigger_config: 'Quando dispara',
  trigger_type: 'Quando dispara',
  'trigger_config.event': 'Quando dispara',
  'trigger_config.column': 'Coluna do gatilho',
  'trigger_config.field': 'Campo do gatilho',
  on_finish: 'Ao finalizar',
  'on_finish.notify': 'Ao finalizar',
  'on_finish.move_to_column': 'Mover o card para',
  'on_finish.custom': 'Comando personalizado',
  retry_max: 'Tentativas extras',
}

// A field of the server can be dotted (`params.target`, `on_finish.custom`): the control and the name are found by the
// whole field, then by its first part.
export const paramValueId = (name) => `v3-auto-param-value-${name}`
export function fieldIdFor(field) {
  if (!field) return FIELD_IDS.name
  if (FIELD_IDS[field]) return FIELD_IDS[field]
  if (field.startsWith('params.')) return paramValueId(field.slice('params.'.length))
  return FIELD_IDS[field.split('.')[0]] ?? FIELD_IDS.name
}
export function fieldLabelFor(field) {
  if (FIELD_LABELS[field]) return FIELD_LABELS[field]
  if (field?.startsWith('params.')) return `Parâmetro ${field.slice('params.'.length)}`
  return FIELD_LABELS[String(field).split('.')[0]] ?? field
}

export function agentById(capabilities, agentId) {
  return capabilities?.agents?.find((agent) => agent.id === agentId) ?? null
}

export function capsOfAgent(capabilities, agentId) {
  const agent = agentById(capabilities, agentId)
  return agent ? capabilities.capabilities?.[agent.kind] ?? null : null
}

export function kindOfAgent(capabilities, agentId) {
  return agentById(capabilities, agentId)?.kind ?? null
}

const limitOf = (caps, key) => caps?.limits?.[key] ?? null

// -- the trigger and the phase 2 limits, all read from the capabilities the server answered -----------------------------

export const triggerMeta = (capabilities, event) => capabilities?.triggers?.find((item) => item.event === event) ?? null
export const isEventTrigger = (event) => Boolean(event) && event !== 'manual'

// {min, max, default} of the extra attempts; the server's own numbers, or the ones of the contract when it sent none.
export const retryLimits = (capabilities) => capabilities?.limits?.retry_max ?? { min: 0, max: 20, default: 6 }

// The most characters of the custom final step for a kind (the limit is per kind since the phase B), or null when the
// server did not say.
export function customMaxChars(capabilities, kind) {
  const limit = capabilities?.limits?.on_finish_custom_max_chars
  if (typeof limit === 'number') return limit
  return limit && typeof limit[kind] === 'number' ? limit[kind] : null
}

// A step that runs a second time in the same chat needs an agent that takes a follow-up (the terminal has none).
export const hasCustomStep = (caps) => Boolean(caps?.send_followup)

// The characters the codex loses when a step is typed into it (outside Latin-1): up to `limit` distinct ones, as the
// person sees them ("emoji" for a picture).
// Variation selectors, the joiners and the zero-width marks: the person sees nothing there, so the notice never lists them.
const INVISIBLE = /[\u200b-\u200f\u2060-\u2064\ufe00-\ufe0f\ufeff]/u
export function lossyChars(text, limit = 6) {
  const found = []
  for (const char of String(text ?? '')) {
    const code = char.codePointAt(0)
    if (code <= 0xff || INVISIBLE.test(char)) continue
    const shown = code >= 0x1f000 ? 'emoji' : char
    if (!found.includes(shown)) found.push(shown)
    if (found.length >= limit) break
  }
  return found
}

// The parameters the command really uses (`{{param.x}}`, or `$env:TN_PARAM_X` for the terminal).
export function usedParamNames(form, kind) {
  if (kind === 'terminal') return form.params.map((param) => param.name).filter((name) => new RegExp(`TN_PARAM_${name.toUpperCase().replace(/[^A-Z0-9_]/g, '\\$&')}(?![A-Za-z0-9_])`).test(form.command))
  return paramNamesUsed(form.command)
}

// The parameters that need a stored value for an event: the server asks it of every declared parameter of a terminal
// (the command is a script it cannot read), and of the ones the command uses for the other agents.
export const requiredParamNames = (form, kind) => (kind === 'terminal' ? form.params.map((param) => param.name) : usedParamNames(form, kind))

const usesPreviousColumn = (form, kind) => (kind === 'terminal' ? form.command.includes('TN_CARD_PREVIOUS_COLUMN') : variablesUsed(form.command).includes('card.previous_column'))

// A new automation: the first agent that can run (Claude, in practice), the default time of its kind.
export function emptyForm(capabilities) {
  const agent = capabilities?.agents?.find((item) => item.available) ?? capabilities?.agents?.[0] ?? null
  const form = {
    name: '',
    command: '',
    agentId: agent?.id ?? '',
    folderRef: '',
    useCardFolder: true,
    permissionMode: 'tool_list',
    allowedTools: [],
    approveAllConfirmed: false,
    model: null,
    maxMinutes: '',
    idleSeconds: '',
    params: [],
    enabled: true,
    triggerEvent: 'manual',
    triggerColumn: '',
    triggerField: '',
    onFinish: { notify: false, moveEnabled: false, moveColumn: '', customEnabled: false, custom: '' },
    retryMax: String(retryLimits(capabilities).default),
  }
  return withKindDefaults(form, capabilities)
}

// The time a kind needs from the start (required for codex and terminal): its default, unless one is already there.
export function withKindDefaults(form, capabilities) {
  const caps = capsOfAgent(capabilities, form.agentId)
  if (!caps) return form
  const duration = limitOf(caps, 'max_duration_seconds')
  const idle = limitOf(caps, 'idle_end_seconds')
  return {
    ...form,
    maxMinutes: form.maxMinutes === '' && caps.max_duration_required && duration ? String(secondsToMinutes(duration.default)) : form.maxMinutes,
    idleSeconds: caps.idle_end ? (form.idleSeconds === '' && idle ? String(idle.default) : form.idleSeconds) : '',
  }
}

export function formFromAutomation(automation) {
  return {
    name: automation.name,
    command: automation.command,
    agentId: automation.agent_id,
    folderRef: automation.folder_ref,
    useCardFolder: automation.use_card_folder,
    permissionMode: automation.permission_mode,
    allowedTools: [...(automation.allowed_tools ?? [])],
    approveAllConfirmed: Boolean(automation.approve_all_confirmed),
    model: automation.model ?? null,
    maxMinutes: automation.max_duration_seconds ? String(secondsToMinutes(automation.max_duration_seconds)) : '',
    idleSeconds: automation.idle_end_seconds ? String(automation.idle_end_seconds) : '',
    params: (automation.params ?? []).map((param) => ({ ...param, value: param.value ?? '' })),
    enabled: automation.enabled,
    triggerEvent: automation.trigger_type === 'card_event' ? (automation.trigger_config?.event ?? 'manual') : 'manual',
    triggerColumn: automation.trigger_config?.column ?? '',
    triggerField: automation.trigger_config?.field ?? '',
    onFinish: {
      notify: Boolean(automation.on_finish?.notify),
      moveEnabled: Boolean(automation.on_finish?.move_to_column),
      moveColumn: automation.on_finish?.move_to_column ?? '',
      customEnabled: Boolean(automation.on_finish?.custom),
      custom: automation.on_finish?.custom ?? '',
    },
    // An automation of the phase 1 has no `retry_max` of its own: it never tries again (the server migrated it to 0).
    retryMax: String(automation.retry_max ?? 0),
  }
}

// A trigger picked on the gap "Quando": what the new event does not need is cleared (nothing stays hidden), and a NEW
// automation of an event starts switched off (it must not fire before the person says so).
export function applyTrigger(form, event, { isNew = false } = {}) {
  const next = { ...form, triggerEvent: event, triggerColumn: '', triggerField: '' }
  if (isNew) next.enabled = !isEventTrigger(event)
  return next
}

// The body of POST/PUT. A time left empty (Claude) is sent as null: the server stores the default of the kind.
export function toInput(form, capabilities) {
  const caps = capsOfAgent(capabilities, form.agentId)
  const approveAll = form.permissionMode === 'approve_all'
  return {
    name: form.name.trim(),
    product: 'board',
    trigger_type: isEventTrigger(form.triggerEvent) ? 'card_event' : 'manual',
    trigger_config: isEventTrigger(form.triggerEvent) ? triggerConfigOf(form) : null,
    command: form.command,
    params: form.params.map(({ name, type, label, value }) => (value ? { name, type, label, value } : { name, type, label })),
    agent_id: form.agentId,
    folder_ref: form.folderRef,
    use_card_folder: form.useCardFolder,
    permission_mode: caps?.tool_allowlist === false && !caps?.approve_all ? 'tool_list' : form.permissionMode,
    allowed_tools: caps?.tool_allowlist === false || approveAll ? [] : form.allowedTools,
    approve_all_confirmed: approveAll && caps?.approve_all ? form.approveAllConfirmed : false,
    model: form.model || null,
    max_duration_seconds: form.maxMinutes === '' ? null : minutesToSeconds(form.maxMinutes),
    idle_end_seconds: caps?.idle_end && form.idleSeconds !== '' ? Math.round(Number(form.idleSeconds)) : null,
    enabled: form.enabled,
    on_finish: onFinishOf(form, caps),
    retry_max: form.retryMax === '' ? retryLimits(capabilities).default : Number(form.retryMax),
  }
}

// {event, column?, field?}: only what the event asks for travels (the server keeps nothing else).
function triggerConfigOf(form) {
  const config = { event: form.triggerEvent }
  if (form.triggerColumn) config.column = form.triggerColumn
  if (form.triggerField) config.field = form.triggerField
  return config
}

// The steps of "Ao finalizar" that are marked and that the agent can run; {} is no step.
function onFinishOf(form, caps) {
  const finish = {}
  if (form.onFinish.notify) finish.notify = true
  if (form.onFinish.moveEnabled && form.onFinish.moveColumn) finish.move_to_column = form.onFinish.moveColumn
  if (form.onFinish.customEnabled && hasCustomStep(caps) && form.onFinish.custom.trim()) finish.custom = form.onFinish.custom
  return finish
}

export function isDirty(form, initial) {
  return JSON.stringify(form) !== JSON.stringify(initial)
}

// "O parâmetro vira {{param.x}}": the identifier proposed from a name typed in Portuguese (ascii, lower, underscores).
export function slugifyParam(label) {
  const slug = label
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 32)
  return /^[a-z]/.test(slug) ? slug : slug ? `p_${slug}`.slice(0, 32) : ''
}

export function variableToken(name, kind) {
  if (kind === 'terminal') return `$env:TN_${name.replace(/\./g, '_').toUpperCase()}`
  return `{{${name}}}`
}

// What leaves the form when the agent changes to `nextKind` (null when nothing).
export function lossesOnAgentChange(form, capabilities, nextAgentId) {
  const next = capsOfAgent(capabilities, nextAgentId)
  if (!next) return []
  const lost = []
  if (form.permissionMode === 'tool_list' && form.allowedTools.length > 0 && !next.tool_allowlist) {
    lost.push(`a lista de ${form.allowedTools.length} ${form.allowedTools.length === 1 ? 'ferramenta' : 'ferramentas'}`)
  }
  if (form.permissionMode === 'approve_all' && !next.approve_all) lost.push('o Aprovar tudo')
  const first = form.command.trimStart().split(/\s+/, 1)[0]
  if (first.startsWith('/') && !next.slash_commands) lost.push(`o comando pronto ${first}`)
  if (form.onFinish.customEnabled && form.onFinish.custom.trim() && !hasCustomStep(next)) lost.push('o comando personalizado do ao finalizar')
  return lost
}

export function applyAgentChange(form, capabilities, nextAgentId) {
  const next = capsOfAgent(capabilities, nextAgentId)
  let changed = { ...form, agentId: nextAgentId }
  if (next && !next.tool_allowlist) changed = { ...changed, allowedTools: [] }
  if (next && !next.approve_all) changed = { ...changed, permissionMode: 'tool_list', approveAllConfirmed: false }
  if (next && !next.slash_commands && changed.command.trimStart().startsWith('/')) {
    changed = { ...changed, command: changed.command.trimStart().replace(/^\S+\s*/, '') }
  }
  if (next && !next.idle_end) changed = { ...changed, idleSeconds: '' }
  if (next && !hasCustomStep(next)) changed = { ...changed, onFinish: { ...changed.onFinish, customEnabled: false, custom: '' } }
  return withKindDefaults(changed, capabilities)
}

// The message of a ready-made command (`/name`) that does not exist in the fixed project, or null.
function missingSlashCommand(text, caps, form, commands) {
  const first = text.trimStart().split(/\s+/, 1)[0]
  if (!(caps && first.startsWith('/') && caps.slash_commands && !form.useCardFolder && commands)) return null
  const wanted = first.slice(1).toLowerCase()
  return commands.some((item) => String(item.name).toLowerCase() === wanted)
    ? null
    : `O comando ${first} não existe neste projeto ou não é um que o TaskNexus executa.`
}

// The problems the editor can see without the server: [{ field, message }]. `commands` is the list of ready-made
// commands of the fixed project (null while unknown).
//   `columns` is the list of the Board ([{ slug, label }], null while unknown): a column that is gone is a problem.
export function validateForm(form, capabilities, { commands = null, columns = null } = {}) {
  const problems = []
  const caps = capsOfAgent(capabilities, form.agentId)
  const kind = kindOfAgent(capabilities, form.agentId)
  const agent = agentById(capabilities, form.agentId)
  const add = (field, message) => problems.push({ field, message })

  if (!form.name.trim()) add('name', 'Dê um nome à automação.')
  if (!agent) add('agent_id', 'Escolha o agente.')
  else if (!agent.available) add('agent_id', `O agente ${agent.name} não está disponível.`)
  if (!form.folderRef) add('folder_ref', 'Escolha o projeto.')
  if (!form.command.trim()) add('command', 'Escreva o que o agente executa.')

  const command = form.command
  if (command.trim()) {
    if (caps?.template_mode === 'env') {
      if (command.includes('{{')) add('command', 'Variáveis {{…}} não valem no terminal. Use $env:TN_…')
    } else if (hasBrokenVariable(command)) {
      add('command', 'Há um {{ no comando que não é uma variável válida.')
    } else {
      const known = new Set((capabilities?.variables ?? []).map((variable) => variable.name))
      for (const param of form.params) known.add(`param.${param.name}`)
      for (const name of variablesUsed(command)) {
        if (!known.has(name)) add('command', `Variável desconhecida: ${name}.`)
      }
    }
    const missingCommand = missingSlashCommand(command, caps, form, commands)
    if (missingCommand) add('command', missingCommand)
  }

  const slugs = columns ? new Set(columns.map((column) => column.slug)) : null
  const event = form.triggerEvent
  if (isEventTrigger(event)) {
    const meta = triggerMeta(capabilities, event)
    if (meta?.needs === 'column') {
      if (!form.triggerColumn && meta.required) add('trigger_config.column', 'Escolha a coluna do gatilho.')
      else if (form.triggerColumn && slugs && !slugs.has(form.triggerColumn)) {
        add('trigger_config.column', 'A coluna do gatilho foi apagada. A automação não dispara até você escolher outra.')
      }
    }
    if (meta?.needs === 'field' && !form.triggerField) add('trigger_config.field', 'Escolha o campo do gatilho.')
    if (meta && !meta.variables.includes('card.previous_column') && usesPreviousColumn(form, kind)) {
      add('command', 'A variável “Coluna anterior” não existe neste gatilho. Remova-a do comando ou escolha um gatilho de movimento.')
    }
    // Nobody types a value when an event fires: every parameter the command uses needs the one stored here.
    for (const name of requiredParamNames(form, kind)) {
      const param = form.params.find((item) => item.name === name)
      if (!param) continue
      if (!String(param.value ?? '').trim()) {
        add(`params.${name}`, `O parâmetro “${param.label}” precisa de um valor: a automação dispara sozinha e ninguém vai digitá-lo.`)
      } else if (param.type === 'column' && slugs && !slugs.has(param.value)) {
        add(`params.${name}`, `A coluna “${param.value}” do parâmetro “${param.label}” não existe mais.`)
      }
    }
  }

  const finish = form.onFinish
  if (finish.moveEnabled) {
    if (!finish.moveColumn) add('on_finish.move_to_column', 'Escolha a coluna para onde o card vai.')
    else if (slugs && !slugs.has(finish.moveColumn)) add('on_finish.move_to_column', 'A coluna de destino não existe mais. Escolha outra.')
  }
  if (finish.customEnabled && hasCustomStep(caps)) {
    const text = finish.custom
    const max = customMaxChars(capabilities, kind)
    if (!text.trim()) add('on_finish.custom', 'Escreva o comando personalizado ou desmarque o passo.')
    else if (max && text.length > max) add('on_finish.custom', `O comando personalizado vai até ${max.toLocaleString('pt-BR')} caracteres.`)
    else {
      const missingCustom = missingSlashCommand(text, caps, form, commands)
      if (missingCustom) add('on_finish.custom', missingCustom)
    }
  }

  const retry = retryLimits(capabilities)
  const retryNumber = Number(form.retryMax)
  if (!/^\d+$/.test(String(form.retryMax).trim()) || !Number.isInteger(retryNumber) || retryNumber < retry.min || retryNumber > retry.max) {
    add('retry_max', `De ${retry.min} a ${retry.max}.`)
  }

  if (caps?.tool_allowlist && form.permissionMode === 'tool_list' && form.allowedTools.length === 0) {
    add('allowed_tools', 'Marque ao menos uma ferramenta, ou o agente não consegue fazer nada.')
  }
  if (form.permissionMode === 'approve_all' && !form.approveAllConfirmed) {
    add('approve_all_confirmed', 'Confirme o Aprovar tudo.')
  }

  const duration = limitOf(caps, 'max_duration_seconds')
  if (caps) {
    if (form.maxMinutes === '') {
      if (caps.max_duration_required) add('max_duration_seconds', 'O tempo máximo é obrigatório para este agente.')
    } else {
      const minutes = Number(form.maxMinutes)
      if (!Number.isFinite(minutes) || !Number.isInteger(minutes)) add('max_duration_seconds', 'Use um número inteiro de minutos.')
      else if (duration && (minutes * 60 < duration.min || minutes * 60 > duration.max)) {
        add('max_duration_seconds', `O tempo máximo vai de ${secondsToMinutes(duration.min)} a ${secondsToMinutes(duration.max)} minutos.`)
      }
    }
    const idle = limitOf(caps, 'idle_end_seconds')
    if (caps.idle_end && idle && form.idleSeconds !== '') {
      const seconds = Number(form.idleSeconds)
      if (!Number.isInteger(seconds) || seconds < idle.min || seconds > idle.max) {
        add('idle_end_seconds', `O tempo parado vai de ${idle.min} a ${idle.max} segundos.`)
      }
    }
  }
  return problems
}

export function agentChoiceReason(agent) {
  if (agent.available) return null
  if (agent.reason === 'agent_kind_unsupported') {
    return AGENT_KIND_LABELS[agent.kind]
      ? 'Ainda não disponível: chega na próxima etapa.'
      : 'Indisponível: não avisa quando termina.'
  }
  if (agent.reason === 'codex_cmd_not_configured') {
    return 'Configure o agente codex na tela de Agentes: o comando precisa ser o caminho completo do node.exe seguido do caminho do codex.js.'
  }
  return 'Indisponível agora.'
}
