import { AGENT_KIND_LABELS, hasBrokenVariable, minutesToSeconds, secondsToMinutes, variablesUsed } from './automationModel.js'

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
  shell_confirmed: 'v3-auto-f-permissions',
  max_duration_seconds: 'v3-auto-f-time',
  idle_end_seconds: 'v3-auto-f-idle',
  params: 'v3-auto-f-params',
}

export const FIELD_LABELS = {
  name: 'Nome da automação',
  agent_id: 'Agente',
  folder_ref: 'Projeto',
  command: 'O que o agente executa',
  allowed_tools: 'Permissões do agente',
  permission_mode: 'Permissões do agente',
  approve_all_confirmed: 'Permissões do agente',
  shell_confirmed: 'Permissões do agente',
  max_duration_seconds: 'Tempo máximo',
  idle_end_seconds: 'Tempo parado sem avisar',
  params: 'Parâmetros',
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

// The shells of the list that need the same confirmation as "Aprovar tudo" (the server flags them in `tools`).
export function shellToolsIn(allowedTools, tools) {
  const shells = new Set((tools ?? []).filter((tool) => tool.needs_shell_confirmation).map((tool) => tool.name))
  return allowedTools.filter((name) => shells.has(name))
}

// Saving a tool list with a shell asks the confirmation first, unless this form already has it.
export function needsShellConfirmation(form, capabilities) {
  const caps = capsOfAgent(capabilities, form.agentId)
  return Boolean(caps?.tool_allowlist)
    && form.permissionMode === 'tool_list'
    && !form.shellConfirmed
    && shellToolsIn(form.allowedTools, capabilities?.tools).length > 0
}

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
    shellConfirmed: false,
    model: null,
    maxMinutes: '',
    idleSeconds: '',
    params: [],
    enabled: true,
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

// A saved list with a shell was confirmed when it was saved (the server refuses it otherwise): no new question.
export function formFromAutomation(automation, capabilities) {
  const allowedTools = [...(automation.allowed_tools ?? [])]
  return {
    name: automation.name,
    command: automation.command,
    agentId: automation.agent_id,
    folderRef: automation.folder_ref,
    useCardFolder: automation.use_card_folder,
    permissionMode: automation.permission_mode,
    allowedTools,
    approveAllConfirmed: Boolean(automation.approve_all_confirmed),
    shellConfirmed: automation.permission_mode === 'tool_list' && shellToolsIn(allowedTools, capabilities?.tools).length > 0,
    model: automation.model ?? null,
    maxMinutes: automation.max_duration_seconds ? String(secondsToMinutes(automation.max_duration_seconds)) : '',
    idleSeconds: automation.idle_end_seconds ? String(automation.idle_end_seconds) : '',
    params: (automation.params ?? []).map((param) => ({ ...param })),
    enabled: automation.enabled,
  }
}

// The body of POST/PUT. A time left empty (Claude) is sent as null: the server stores the default of the kind.
export function toInput(form, capabilities) {
  const caps = capsOfAgent(capabilities, form.agentId)
  const approveAll = form.permissionMode === 'approve_all'
  return {
    name: form.name.trim(),
    product: 'board',
    trigger_type: 'manual',
    command: form.command,
    params: form.params.map(({ name, type, label }) => ({ name, type, label })),
    agent_id: form.agentId,
    folder_ref: form.folderRef,
    use_card_folder: form.useCardFolder,
    permission_mode: caps?.tool_allowlist === false && !caps?.approve_all ? 'tool_list' : form.permissionMode,
    allowed_tools: caps?.tool_allowlist === false || approveAll ? [] : form.allowedTools,
    approve_all_confirmed: approveAll && caps?.approve_all ? form.approveAllConfirmed : false,
    shell_confirmed: !approveAll && Boolean(form.shellConfirmed),
    model: form.model || null,
    max_duration_seconds: form.maxMinutes === '' ? null : minutesToSeconds(form.maxMinutes),
    idle_end_seconds: caps?.idle_end && form.idleSeconds !== '' ? Math.round(Number(form.idleSeconds)) : null,
    enabled: form.enabled,
  }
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
  return lost
}

export function applyAgentChange(form, capabilities, nextAgentId) {
  const next = capsOfAgent(capabilities, nextAgentId)
  let changed = { ...form, agentId: nextAgentId }
  if (next && !next.tool_allowlist) changed = { ...changed, allowedTools: [], shellConfirmed: false }
  if (next && !next.approve_all) changed = { ...changed, permissionMode: 'tool_list', approveAllConfirmed: false }
  if (next && !next.slash_commands && changed.command.trimStart().startsWith('/')) {
    changed = { ...changed, command: changed.command.trimStart().replace(/^\S+\s*/, '') }
  }
  if (next && !next.idle_end) changed = { ...changed, idleSeconds: '' }
  return withKindDefaults(changed, capabilities)
}

// The problems the editor can see without the server: [{ field, message }]. `commands` is the list of ready-made
// commands of the fixed project (null while unknown).
export function validateForm(form, capabilities, { commands = null } = {}) {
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
    const first = command.trimStart().split(/\s+/, 1)[0]
    if (caps && first.startsWith('/') && caps.slash_commands && !form.useCardFolder && commands) {
      const wanted = first.slice(1).toLowerCase()
      if (!commands.some((item) => String(item.name).toLowerCase() === wanted)) {
        add('command', `O comando ${first} não existe neste projeto ou não é um que o TaskNexus executa.`)
      }
    }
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
