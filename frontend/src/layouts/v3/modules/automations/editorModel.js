import { AGENT_KIND_LABELS, hasBrokenVariable, minutesToSeconds, paramNamesUsed, secondsToMinutes, variablesUsed } from './automationModel.js'
import {
  emptySchedule, intervalMinutes, isScheduleKind, isValidClock, kindHasCard, scheduleConfigOf, scheduleFromConfig, scheduleLimits, triggerKeyOfKind,
} from './scheduleModel.js'

// The form of the editor as a plain object, and the pure rules around it: what to send, what is wrong, what a change
// of agent would drop. The server validates the same things (capabilities are the single source); these are the
// checks that need no round trip.

export const PARAM_NAME = /^[a-z][a-z0-9_]{0,31}$/
export const MAX_PARAMS = 10
export const PARAM_TYPES = [
  { id: 'column', label: 'Coluna do Board' },
  { id: 'project', label: 'Pasta' },
  { id: 'text', label: 'Texto' },
]

// Where the focus goes for a field of a problem (the ids of the controls of the editor).
export const FIELD_IDS = {
  name: 'v3-auto-f-name',
  agent_id: 'v3-auto-gap-agent',
  folder_ref: 'v3-auto-gap-project',
  card_filter: 'v3-auto-gap-project',
  command: 'v3-auto-f-command',
  allowed_tools: 'v3-auto-f-permissions',
  permission_mode: 'v3-auto-f-permissions',
  approve_all_confirmed: 'v3-auto-f-permissions',
  model: 'v3-auto-f-model',
  max_duration_seconds: 'v3-auto-f-time',
  idle_end_seconds: 'v3-auto-f-idle',
  params: 'v3-auto-f-params',
  trigger_config: 'v3-auto-gap-when',
  trigger_type: 'v3-auto-gap-when',
  'trigger_config.event': 'v3-auto-gap-when',
  'trigger_config.column': 'v3-auto-gap-column',
  'trigger_config.field': 'v3-auto-gap-field',
  'trigger_config.kind': 'v3-auto-gap-when',
  'trigger_config.date': 'v3-auto-f-sch-date',
  'trigger_config.at': 'v3-auto-f-sch-at',
  'trigger_config.every_minutes': 'v3-auto-f-sch-every',
  'trigger_config.weekdays': 'v3-auto-f-sch-day-1',
  'trigger_config.days_before': 'v3-auto-f-sch-before',
  'trigger_config.columns': 'v3-auto-f-sch-columns',
  on_finish: 'v3-auto-f-onfinish',
  'on_finish.notify': 'v3-auto-f-onfinish',
  'on_finish.move_to_column': 'v3-auto-f-onfinish-move',
  'on_finish.move_by_questions': 'v3-auto-f-onfinish-mode',
  'on_finish.move_by_questions.open': 'v3-auto-f-onfinish-open',
  'on_finish.move_by_questions.none': 'v3-auto-f-onfinish-none',
  'on_finish.move_on_failure': 'v3-auto-f-onfinish-failure',
  'on_finish.pause_on_questions': 'v3-auto-f-onfinish-pause',
  on_start: 'v3-auto-f-onstart-move',
  'on_start.move_to_column': 'v3-auto-f-onstart-move',
  retry_max: 'v3-auto-f-retry',
  max_concurrent_runs: 'v3-auto-f-concurrency',
}

export const FIELD_LABELS = {
  name: 'Nome da automação',
  agent_id: 'Agente',
  folder_ref: 'Pasta',
  card_filter: 'Pasta',
  command: 'O que o agente executa',
  allowed_tools: 'Permissões do agente',
  permission_mode: 'Permissões do agente',
  approve_all_confirmed: 'Permissões do agente',
  model: 'Modelo',
  max_duration_seconds: 'Tempo máximo',
  idle_end_seconds: 'Tempo parado sem avisar',
  params: 'Parâmetros',
  trigger_config: 'Quando dispara',
  trigger_type: 'Quando dispara',
  'trigger_config.event': 'Quando dispara',
  'trigger_config.column': 'Coluna do gatilho',
  'trigger_config.field': 'Campo do gatilho',
  'trigger_config.kind': 'Quando dispara',
  'trigger_config.date': 'Data',
  'trigger_config.at': 'Hora',
  'trigger_config.every_minutes': 'Intervalo',
  'trigger_config.weekdays': 'Dias da semana',
  'trigger_config.days_before': 'Dias antes do prazo',
  'trigger_config.columns': 'Colunas do filtro',
  on_finish: 'Ao finalizar',
  'on_finish.notify': 'Ao finalizar',
  'on_finish.move_to_column': 'Destino ao terminar',
  'on_finish.move_by_questions': 'Destino conforme as perguntas',
  'on_finish.move_by_questions.open': 'Se há pergunta sem resposta',
  'on_finish.move_by_questions.none': 'Se não há pergunta sem resposta',
  'on_finish.move_on_failure': 'Se falhar',
  'on_finish.pause_on_questions': 'Pausar com perguntas',
  on_start: 'Ao iniciar',
  'on_start.move_to_column': 'Ao iniciar',
  retry_max: 'Tentativas extras',
  max_concurrent_runs: 'Execuções simultâneas',
}

// A field of the server can be dotted (`params.target`, `on_finish.move_to_column`): the control and the name are found by the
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

// -- the model of a Claude agent (lot 3.5, ADR-AUT-33) -----------------------------------------------------------------

// The enabled models of the chat catalog, [{ value, display_name }]; null when the server could not read the catalog (or
// is older than this screen): the saved value is then kept and nothing is flagged.
export const modelsOf = (capabilities) => (Array.isArray(capabilities?.models) ? capabilities.models : null)
export const modelLabel = (capabilities, value) => modelsOf(capabilities)?.find((item) => item.value === value)?.display_name || value
// A saved model that left the catalog or was disabled. Never for an empty model ("Padrão do agente") or an unknown catalog.
export const modelUnavailable = (form, capabilities) => {
  const models = modelsOf(capabilities)
  return Boolean(form.model) && models !== null && !models.some((item) => item.value === form.model)
}
export const MODEL_UNAVAILABLE_MESSAGE = 'Este modelo não está mais liberado. A execução falha antes de abrir o chat. Escolha outro ou “Padrão do agente” para salvar.'

const limitOf = (caps, key) => caps?.limits?.[key] ?? null

// -- the trigger and the phase 2 limits, all read from the capabilities the server answered -----------------------------

// `event` is an event of the card or a kind of time trigger; a kind reads the variables of its entry (`before_due`, or the
// shared `schedule`).
export const triggerMeta = (capabilities, event) => {
  const key = isScheduleKind(event) ? triggerKeyOfKind(event) : event
  return capabilities?.triggers?.find((item) => item.event === key) ?? null
}
// An event of a card (not "Rodar agora", not a time trigger).
export const isEventTrigger = (event) => Boolean(event) && event !== 'manual' && !isScheduleKind(event)
// Anything that fires by itself: an event or time. Nobody is there to type a value, so the stored ones are required.
export const firesByItself = (event) => Boolean(event) && event !== 'manual'
// Does the trigger carry a card (the final move, the card variables and "a pasta do card" need one)? The same rule as
// `catalog.trigger_has_card` of the server (contract C19.1).
export const triggerHasCard = (event) => !isScheduleKind(event) || kindHasCard(event)
// The same, for an automation as the server answered it (`trigger_type` + `trigger_config`).
export const savedTriggerHasCard = (automation) => (automation?.trigger_type === 'schedule'
  ? kindHasCard(automation?.trigger_config?.kind) : true)

// Lot 3.5 (contract C19.2): the project is required unless the run opens in the card's folder and the trigger has a card.
// In that mode a saved project is the legacy filter (event, "N dias antes") or the fallback without a card (manual).
export const needsFolder = (form) => !(form.useCardFolder && triggerHasCard(form.triggerEvent))
export const opensInCardFolder = (form) => Boolean(form.useCardFolder) && triggerHasCard(form.triggerEvent)
// The automation fires by itself and opens in the card's folder: it can watch only some workspaces or folders.
export const isFilterable = (form) => opensInCardFolder(form) && form.triggerEvent !== 'manual'
// -> { kind: 'workspaces' | 'folders', keys } of the cards that fire, or null (every card, or a filter does not apply).
export const cardFilterOf = (form) => (isFilterable(form) && form.cardFilterKind
  ? { kind: form.cardFilterKind, keys: form.cardFilterKind === 'workspaces' ? form.workspaceKeys : form.folderKeys }
  : null)
// The saved folder kept as the fallback of "Rodar agora" in "Na pasta do card"; '' when there is none.
export const fallbackFolderOf = (form) => (opensInCardFolder(form) && form.triggerEvent === 'manual' ? form.folderRef : '')
// The fallback was removed in this edit and not saved yet: the warning with "Desfazer".
export const fallbackRemoved = (form) => opensInCardFolder(form) && form.triggerEvent === 'manual' && !form.folderRef && Boolean(form.savedFolderRef)

// Which cards fire and where the run opens, for the texts of "Quando dispara" (Designer F1.2):
//   { mode: 'all' (card's folder, every card) | 'workspaces' | 'folders' (card's folder, filtered) | 'fixed', name, names, projectName }
//   nameOf(key) names a folder; workspaceNameOf(key) names a workspace.
export function projectScope(form, { nameOf = (key) => key, workspaceNameOf = (key) => key } = {}) {
  if (opensInCardFolder(form)) {
    const filter = cardFilterOf(form)
    if (!filter?.keys.length) return { mode: 'all', name: null, names: [], projectName: nameOf }
    const names = filter.keys.map(filter.kind === 'workspaces' ? workspaceNameOf : nameOf)
    return { mode: filter.kind, name: joinNames(names), names, projectName: nameOf }
  }
  return { mode: 'fixed', name: form.folderRef ? nameOf(form.folderRef) : null, names: [], projectName: nameOf }
}

// "A", "A e B", "A, B e C".
export const joinNames = (names) => (names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} e ${names[names.length - 1]}`)

// "do workspace A" / "dos workspaces A e B" / "da pasta C" / "das pastas C e D" of a filtered scope.
export function filterPhrase(scope) {
  const many = scope.names.length > 1
  if (scope.mode === 'workspaces') return `${many ? 'dos workspaces' : 'do workspace'} ${scope.name}`
  return `${many ? 'das pastas' : 'da pasta'} ${scope.name}`
}

// The person picked a mode on the gap "Pasta". "Na pasta do card" takes back the saved folder as the fallback of "Rodar
// agora", and a new automation never gains one (Designer F1.1); "Sempre a pasta escolhida" keeps the folder of the form.
export function applyProjectMode(form, useCardFolder) {
  if (!useCardFolder) return { ...form, useCardFolder: false }
  return { ...form, useCardFolder: true, folderRef: form.savedFolderRef ?? '' }
}

// {min, max, default} of the extra attempts; the server's own numbers, or the ones of the contract when it sent none.
export const retryLimits = (capabilities) => capabilities?.limits?.retry_max ?? { min: 0, max: 20, default: 6 }

// {min, max} of the runs of one automation at once; max is the server's global ceiling.
export const concurrencyLimits = (capabilities) => capabilities?.limits?.max_concurrent_runs ?? { min: 1, max: 3 }

// The parameters the command really uses (`{{param.x}}`, or `$env:TN_PARAM_X` for the terminal).
export function usedParamNames(form, kind) {
  if (kind === 'terminal') return form.params.map((param) => param.name).filter((name) => new RegExp(`TN_PARAM_${name.toUpperCase().replace(/[^A-Z0-9_]/g, '\\$&')}(?![A-Za-z0-9_])`).test(form.command))
  return paramNamesUsed(form.command)
}

// The parameters that need a stored value for an event: the server asks it of every declared parameter of a terminal
// (the command is a script it cannot read), and of the ones the command uses for the other agents.
export const requiredParamNames = (form, kind) => (kind === 'terminal' ? form.params.map((param) => param.name) : usedParamNames(form, kind))

const usesPreviousColumn = (form, kind) => (kind === 'terminal' ? form.command.includes('TN_CARD_PREVIOUS_COLUMN') : variablesUsed(form.command).includes('card.previous_column'))

// The card moves of the form. `openColumn` is null while nobody chose it (the editor asks) and '' when the choice is
// to leave the card where it is; the columns of the mode that is not selected are kept, and not sent.
const emptyFinish = () => ({ notify: false, pause: false, finishMode: 'always', alwaysColumn: '', openColumn: null, noneColumn: '', failureColumn: '' })

function finishFromAutomation(onFinish) {
  const byQuestions = onFinish?.move_by_questions
  return {
    notify: Boolean(onFinish?.notify),
    pause: Boolean(onFinish?.pause_on_questions),
    finishMode: byQuestions ? 'by_questions' : 'always',
    alwaysColumn: onFinish?.move_to_column ?? '',
    // A paused automation never stored this destination: it is still to be chosen if the pause is turned off.
    openColumn: byQuestions ? (byQuestions.open ?? (onFinish.pause_on_questions ? null : '')) : null,
    noneColumn: byQuestions?.none ?? '',
    failureColumn: onFinish?.move_on_failure ?? '',
  }
}

// A new automation: the first agent that can run (Claude, in practice), the default time of its kind.
export function emptyForm(capabilities) {
  const agent = capabilities?.agents?.find((item) => item.available) ?? capabilities?.agents?.[0] ?? null
  const form = {
    name: '',
    command: '',
    agentId: agent?.id ?? '',
    folderRef: '',
    // The `folder_ref` the server has (lot 3.5): what "Na pasta do card" takes back as the filter; '' for a new one.
    savedFolderRef: '',
    useCardFolder: true,
    // The filter of the cards that fire: '' (every card), 'workspaces' or 'folders'; both lists stay while editing.
    cardFilterKind: '',
    workspaceKeys: [],
    folderKeys: [],
    permissionMode: 'tool_list',
    allowedTools: [],
    approveAllConfirmed: false,
    model: null,
    maxMinutes: '',
    idleSeconds: '',
    params: [],
    enabled: true,
    triggerEvent: 'manual',
    unknownTrigger: null,
    triggerColumn: '',
    triggerField: '',
    schedule: emptySchedule(capabilities),
    startColumn: '',
    onFinish: emptyFinish(),
    retryMax: String(retryLimits(capabilities).default),
    maxConcurrentRuns: '',
  }
  return withKindDefaults(form, capabilities)
}

// The time a kind needs from the start (required for codex and terminal): its default, unless one is already there.
// A kind that only runs with "Aprovar tudo" (the Antigravity, C23.3) starts in that mode, still to be confirmed.
export function withKindDefaults(form, capabilities) {
  const caps = capsOfAgent(capabilities, form.agentId)
  if (!caps) return form
  const duration = limitOf(caps, 'max_duration_seconds')
  const idle = limitOf(caps, 'idle_end_seconds')
  const forced = caps.approve_all_required && form.permissionMode !== 'approve_all'
    ? { permissionMode: 'approve_all', approveAllConfirmed: false, allowedTools: [] } : {}
  return {
    ...form,
    ...forced,
    maxMinutes: form.maxMinutes === '' && caps.max_duration_required && duration ? String(secondsToMinutes(duration.default)) : form.maxMinutes,
    idleSeconds: caps.idle_end ? (form.idleSeconds === '' && idle ? String(idle.default) : form.idleSeconds) : '',
  }
}

// An automation saved before the filters kept a folder that filtered by its whole workspace: it opens as that filter.
function cardFilterFields(automation) {
  const filter = automation.card_filter
    ?? (automation.folder_filter_workspace ? { kind: 'workspaces', keys: [automation.folder_filter_workspace] } : null)
  return {
    cardFilterKind: filter?.kind ?? '',
    workspaceKeys: filter?.kind === 'workspaces' ? [...filter.keys] : [],
    folderKeys: filter?.kind === 'folders' ? [...filter.keys] : [],
  }
}

export function formFromAutomation(automation, capabilities = null) {
  return {
    ...cardFilterFields(automation),
    name: automation.name,
    command: automation.command,
    agentId: automation.agent_id,
    // null since lot 3.5 when "the card's folder" has no saved project (C95): the form keeps '' for "none".
    folderRef: automation.folder_ref ?? '',
    savedFolderRef: automation.folder_ref ?? '',
    useCardFolder: automation.use_card_folder,
    permissionMode: automation.permission_mode,
    allowedTools: [...(automation.allowed_tools ?? [])],
    approveAllConfirmed: Boolean(automation.approve_all_confirmed),
    model: automation.model ?? null,
    maxMinutes: automation.max_duration_seconds ? String(secondsToMinutes(automation.max_duration_seconds)) : '',
    idleSeconds: automation.idle_end_seconds ? String(automation.idle_end_seconds) : '',
    params: (automation.params ?? []).map((param) => ({ ...param, value: param.value ?? '' })),
    enabled: automation.enabled,
    triggerEvent: automation.trigger_type === 'card_event' ? (automation.trigger_config?.event ?? 'manual')
      : automation.trigger_type === 'schedule' && isScheduleKind(automation.trigger_config?.kind) ? automation.trigger_config.kind : 'manual',
    // A schedule of a kind this screen does not know (a newer server) is kept as received until the person picks another trigger.
    unknownTrigger: automation.trigger_type === 'schedule' && !isScheduleKind(automation.trigger_config?.kind)
      ? { trigger_type: automation.trigger_type, trigger_config: automation.trigger_config ?? null } : null,
    triggerColumn: automation.trigger_config?.column ?? '',
    triggerField: automation.trigger_config?.field ?? '',
    schedule: scheduleFromConfig(automation.trigger_type === 'schedule' ? automation.trigger_config : null, capabilities),
    startColumn: automation.on_start?.move_to_column ?? '',
    onFinish: finishFromAutomation(automation.on_finish),
    // An automation of the phase 1 has no `retry_max` of its own: it never tries again (the server migrated it to 0).
    retryMax: String(automation.retry_max ?? 0),
    maxConcurrentRuns: automation.max_concurrent_runs ? String(automation.max_concurrent_runs) : '',
  }
}

// -- the copy of an automation (card 410) ------------------------------------------------------------------------------

const MAX_NAME_CHARS = 80
// Cut by code point, as the server counts, so an emoji is never split.
export const cloneName = (name) => Array.from(`Cópia de ${name}`).slice(0, MAX_NAME_CHARS).join('').trimEnd()

// The form a copy starts from: the source, switched on only when it never fires by itself (decided by the saved trigger
// type, so a trigger this screen cannot read stays off too) and with "Aprovar tudo" still to be confirmed.
export function cloneForm(automation, capabilities) {
  return {
    ...formFromAutomation(automation, capabilities),
    name: cloneName(automation.name),
    enabled: automation.trigger_type === 'manual',
    approveAllConfirmed: false,
  }
}

// What a copy may inherit already broken from its source (a column deleted since, an agent that is gone...), shown as soon
// as it opens. Parameter values (`params.*`) are included too.
export const CLONE_OPEN_FIELDS = [
  'agent_id', 'trigger_config.column', 'trigger_config.columns', 'on_start.move_to_column', 'on_finish.move_to_column',
  'on_finish.move_by_questions.open', 'on_finish.move_by_questions.none', 'on_finish.move_on_failure',
  'max_duration_seconds', 'idle_end_seconds', 'max_concurrent_runs',
]
export const isCloneOpenField = (field) => CLONE_OPEN_FIELDS.includes(field) || field.startsWith('params.')

// A trigger picked on the gap "Quando": what the new trigger does not need is cleared (nothing stays hidden: the old
// column, field or schedule fields go, without a dialog), and a NEW automation that fires by itself starts switched off
// (it must not fire before the person says so). A trigger without a card cannot use "a pasta do card".
export function applyTrigger(form, event, { isNew = false, capabilities = null } = {}) {
  const next = { ...form, triggerEvent: event, unknownTrigger: null, triggerColumn: '', triggerField: '', schedule: emptySchedule(capabilities) }
  if (isNew) next.enabled = !firesByItself(event)
  if (!triggerHasCard(event)) next.useCardFolder = false
  return next
}

// The body of POST/PUT. A time left empty (Claude) is sent as null: the server stores the default of the kind.
export function toInput(form, capabilities) {
  const caps = capsOfAgent(capabilities, form.agentId)
  const approveAll = form.permissionMode === 'approve_all'
  return {
    name: form.name.trim(),
    product: 'board',
    ...(form.unknownTrigger && form.triggerEvent === 'manual' ? form.unknownTrigger : {
      trigger_type: isScheduleKind(form.triggerEvent) ? 'schedule' : isEventTrigger(form.triggerEvent) ? 'card_event' : 'manual',
      trigger_config: isScheduleKind(form.triggerEvent) ? scheduleConfigOf(form.triggerEvent, form.schedule)
        : isEventTrigger(form.triggerEvent) ? triggerConfigOf(form) : null,
    }),
    command: form.command,
    params: form.params.map(({ name, type, label, value }) => (value ? { name, type, label, value } : { name, type, label })),
    agent_id: form.agentId,
    // A filterable automation never saves a folder: without a control for it, it would filter by itself.
    folder_ref: isFilterable(form) ? null : form.folderRef || null,
    card_filter: cardFilterOf(form),
    use_card_folder: triggerHasCard(form.triggerEvent) ? form.useCardFolder : false,
    permission_mode: caps?.tool_allowlist === false && !caps?.approve_all ? 'tool_list' : form.permissionMode,
    allowed_tools: caps?.tool_allowlist === false || approveAll ? [] : form.allowedTools,
    approve_all_confirmed: approveAll && caps?.approve_all ? form.approveAllConfirmed : false,
    model: form.model || null,
    max_duration_seconds: form.maxMinutes === '' ? null : minutesToSeconds(form.maxMinutes),
    idle_end_seconds: caps?.idle_end && form.idleSeconds !== '' ? Math.round(Number(form.idleSeconds)) : null,
    enabled: form.enabled,
    // Always sent: the server keeps the stored step when the field is missing, and {} clears it.
    on_start: startConfigOf(form),
    on_finish: finishConfigOf(form, caps),
    retry_max: form.retryMax === '' ? retryLimits(capabilities).default : Number(form.retryMax),
    max_concurrent_runs: form.maxConcurrentRuns === '' ? null : Number(form.maxConcurrentRuns),
  }
}

// {event, column?, field?}: only what the event asks for travels (the server keeps nothing else).
function triggerConfigOf(form) {
  const config = { event: form.triggerEvent }
  if (form.triggerColumn) config.column = form.triggerColumn
  if (form.triggerField) config.field = form.triggerField
  return config
}

// The step of "Ao iniciar" as the server takes it; {} is no step.
export function startConfigOf(form) {
  return triggerHasCard(form.triggerEvent) && form.startColumn ? { move_to_column: form.startColumn } : {}
}

// Card 465: the kill switch of "Pausar enquanto houver pergunta sem resposta". `false` takes the switch off the editor
// and stops sending the field.
export const FEATURES = { pauseOnQuestions: true }

// Whether the pause is in force: switched on, for an agent that can go on with the answers and a trigger with a card.
export const pauseOn = (form, agentCaps) => FEATURES.pauseOnQuestions && Boolean(form.onFinish.pause)
  && Boolean(agentCaps?.answer_pause) && triggerHasCard(form.triggerEvent)

// The steps of "Ao finalizar" as the server takes them; {} is no step. Only the destinations of the selected mode go,
// and without a card none does (the form keeps them, so going back to a trigger with a card restores them).
export function finishConfigOf(form, agentCaps = null) {
  const { notify, finishMode, alwaysColumn, openColumn, noneColumn, failureColumn } = form.onFinish
  const finish = {}
  if (notify) finish.notify = true
  if (!triggerHasCard(form.triggerEvent)) return finish
  const paused = pauseOn(form, agentCaps)
  if (paused) finish.pause_on_questions = true
  if (finishMode === 'by_questions') {
    const byQuestions = {}
    // A run that pauses never ends with an open question.
    if (openColumn && !paused) byQuestions.open = openColumn
    if (noneColumn) byQuestions.none = noneColumn
    if (Object.keys(byQuestions).length > 0) finish.move_by_questions = byQuestions
  } else if (alwaysColumn) {
    finish.move_to_column = alwaysColumn
  }
  if (failureColumn) finish.move_on_failure = failureColumn
  return finish
}

// [{ field, column }] of every move the form would save, with the field as the server names it.
export function cardMoves(form, agentCaps = null) {
  const start = startConfigOf(form)
  const finish = finishConfigOf(form, agentCaps)
  return [
    ['on_start.move_to_column', start.move_to_column],
    ['on_finish.move_to_column', finish.move_to_column],
    ['on_finish.move_by_questions.open', finish.move_by_questions?.open],
    ['on_finish.move_by_questions.none', finish.move_by_questions?.none],
    ['on_finish.move_on_failure', finish.move_on_failure],
  ].filter(([, column]) => column).map(([field, column]) => ({ field, column }))
}

// The tools that let a Claude agent act on the cards; "Aprovar tudo" already lets both through.
const MOVE_CARD_TOOL = 'mcp__escritorio-cards__mover_card'
export const ASK_CARD_TOOL = 'mcp__escritorio-cards__perguntar_card'
const agentMayUse = (form, tool) => form.permissionMode === 'approve_all' || form.allowedTools.includes(tool)

// What the person should know about the card moves, as data: [{ code, field, params }]. None of it blocks saving.
export function flowWarnings(form, { kind = null, agentCaps = null } = {}) {
  const warnings = []
  const add = (code, field, params = {}) => warnings.push({ code, field, params })
  const byQuestions = form.onFinish.finishMode === 'by_questions'
  if (!triggerHasCard(form.triggerEvent)) {
    const kept = [form.startColumn, byQuestions ? form.onFinish.openColumn : form.onFinish.alwaysColumn,
      byQuestions ? form.onFinish.noneColumn : null, form.onFinish.failureColumn]
    if (kept.some(Boolean)) add('moves_need_card', 'on_start.move_to_column')
    return warnings
  }
  const moves = cardMoves(form, agentCaps)
  const paused = pauseOn(form, agentCaps)
  if (byQuestions || paused) {
    const askField = paused ? 'on_finish.pause_on_questions' : 'on_finish.move_by_questions.open'
    if (byQuestions && !paused && form.onFinish.openColumn === null) add('open_destination_missing', 'on_finish.move_by_questions.open')
    if (kind === 'claude' && !agentMayUse(form, ASK_CARD_TOOL)) add('ask_not_allowed', askField)
    if (byQuestions && kind && kind !== 'claude') add('agent_cannot_ask', 'on_finish.move_by_questions.open', { kind })
  }
  const namesColumn = ['entered_column', 'created', 'left_column'].includes(form.triggerEvent) && form.triggerColumn
  for (const { field, column } of namesColumn ? moves.filter((move) => move.column === form.triggerColumn) : []) {
    if (field !== 'on_start.move_to_column') add('destination_is_trigger', field, { event: form.triggerEvent })
    // The card already left that column when a `left_column` run starts: moving it back there does have an effect.
    else if (form.triggerEvent !== 'left_column') add('start_is_trigger', field)
  }
  if (moves.length > 0) {
    if (kind === 'claude' && agentMayUse(form, MOVE_CARD_TOOL)) add('agent_can_move', 'on_finish')
    if (kind === 'codex') add('codex_card_tools', 'on_finish')
    add('command_need_not_move', 'on_start.move_to_column')
    add('other_automations', 'on_finish')
  }
  return warnings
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
  // Only a Claude agent takes a model: the choice goes with a switch to codex, the terminal or another tool.
  if (form.model && kindOfAgent(capabilities, nextAgentId) !== 'claude') lost.push(`o modelo ${modelLabel(capabilities, form.model)}`)
  return lost
}

export function applyAgentChange(form, capabilities, nextAgentId) {
  const next = capsOfAgent(capabilities, nextAgentId)
  let changed = { ...form, agentId: nextAgentId }
  if (kindOfAgent(capabilities, nextAgentId) !== 'claude') changed = { ...changed, model: null }
  if (next && !next.tool_allowlist) changed = { ...changed, allowedTools: [] }
  if (next && !next.approve_all) changed = { ...changed, permissionMode: 'tool_list', approveAllConfirmed: false }
  // A confirmation is worded for one agent: a different kind that demands full permission asks again (finding R13).
  if (next?.approve_all_required && kindOfAgent(capabilities, form.agentId) !== kindOfAgent(capabilities, nextAgentId)) {
    changed = { ...changed, approveAllConfirmed: false }
  }
  if (next && !next.slash_commands && changed.command.trimStart().startsWith('/')) {
    changed = { ...changed, command: changed.command.trimStart().replace(/^\S+\s*/, '') }
  }
  if (next && !next.idle_end) changed = { ...changed, idleSeconds: '' }
  return withKindDefaults(changed, capabilities)
}

// -- the ready-made command of a text (lot 3.5, contract C19.7) -----------------------------------------------------------

const firstTokenOf = (text) => String(text ?? '').trimStart().split(/\s+/, 1)[0]
const findCommand = (commands, token) => {
  const wanted = token.slice(1).toLowerCase()
  return (commands ?? []).find((item) => String(item?.name ?? '').toLowerCase() === wanted) ?? null
}

// Where the "/" list of the editor comes from: 'card' (the run opens in the card's folder: only the global commands are
// known here), 'fixed' (a chosen project: its commands and the global ones) or 'unpicked' (a fixed project not chosen yet).
export function slashCommandMode(form) {
  if (opensInCardFolder(form)) return 'card'
  return form.folderRef ? 'fixed' : 'unpicked'
}
// The folder whose commands the list reads: '' (only the global ones) unless a fixed project is chosen.
export const slashCommandFolder = (form) => (slashCommandMode(form) === 'fixed' ? form.folderRef : '')

// What still blocks saving a text that starts with "/" (the server refuses the same): a variable as the name, or a
// command that exists but the app does not run (`ui`, `terminal_only`). An unknown name never blocks.
//   commands: every command the server listed ([{ name, handling }]), null while unknown.
export function slashCommandError(text, caps, commands) {
  const first = firstTokenOf(text)
  if (!caps || !first.startsWith('/') || caps.template_mode === 'env') return null
  if (first.includes('{{')) return 'O nome do comando não pode ser uma variável.'
  if (!caps.slash_commands) return null
  const item = findCommand(commands, first)
  return item && (item.handling ?? 'dispatch') !== 'dispatch' ? 'Esse comando não é um que o TaskNexus executa.' : null
}

// The notice of a name the list does not have (Designer F2.1): never an error, and only when the list is ready and the name
// was finished (`settled`: a space or a line break after it, or the field was left), so a name being typed is no notice.
//   -> null | { tone: 'warn' (a fixed project) | 'note' (the card's folder: checked when it runs), text }
export function slashCommandNotice(text, { caps, mode, status, commands, settled }) {
  const first = firstTokenOf(text)
  if (!settled || !caps?.slash_commands || first.length < 2 || !first.startsWith('/') || first.includes('{{')) return null
  if (status !== 'ready' || mode === 'unpicked' || findCommand(commands, first)) return null
  return mode === 'card'
    ? { tone: 'note', text: `${first} não está entre os comandos globais; será conferido na pasta do card ao rodar.` }
    : { tone: 'warn', text: 'Não encontrei este comando; o agente recebe o texto como está.' }
}

const CARD_ENV = /TN_CARD_[A-Z_]+/g

// The card variables the command uses that the trigger does not give, as the person reads them ("Título do card").
function unavailableCardVariables(form, capabilities, kind, meta) {
  if (!meta) return []
  const allowed = new Set(meta.variables ?? [])
  const known = capabilities?.variables ?? []
  const names = kind === 'terminal'
    ? [...new Set(form.command.match(CARD_ENV) ?? [])].map((token) => known.find((variable) => variable.env === token)?.name).filter(Boolean)
    : variablesUsed(form.command).filter((name) => name.startsWith('card.'))
  return names.filter((name) => !allowed.has(name)).map((name) => known.find((variable) => variable.name === name)?.label ?? name)
}

// The rules of a time trigger that need no round trip (the server validates the same, with the same limits).
function validateSchedule(form, capabilities, kind, slugs, add) {
  const event = form.triggerEvent
  const fields = form.schedule
  const limits = scheduleLimits(capabilities)
  const needsAt = event !== 'interval' && event !== 'before_due'
  if (event === 'once' && !/^\d{4}-\d{2}-\d{2}$/.test(fields.date)) add('trigger_config.date', 'Informe uma data e uma hora válidas.')
  if ((needsAt || (event === 'before_due' && fields.at)) && !isValidClock(fields.at)) add('trigger_config.at', 'Informe uma hora válida.')
  if (event === 'interval') {
    const minutes = intervalMinutes(fields.everyValue, fields.everyUnit)
    const { min, max } = limits.interval_minutes
    if (minutes === null) add('trigger_config.every_minutes', 'Informe o intervalo.')
    else if (minutes < min) add('trigger_config.every_minutes', `O intervalo mínimo é de ${min} minutos.`)
    else if (minutes > max) add('trigger_config.every_minutes', `O intervalo máximo é de ${Math.round(max / 1440)} dias.`)
  }
  if (event === 'weekly' && fields.weekdays.length === 0) add('trigger_config.weekdays', 'Marque pelo menos um dia.')
  if (event === 'before_due') {
    const { min, max } = limits.days_before
    const days = /^\d+$/.test(String(fields.daysBefore).trim()) ? Number(fields.daysBefore) : null
    if (days === null || days < min || days > max) add('trigger_config.days_before', `Informe de ${min} a ${max} dias antes do prazo.`)
    if (slugs && fields.columns.some((slug) => !slugs.has(slug))) {
      add('trigger_config.columns', 'Uma coluna do filtro foi apagada. A automação não dispara até você ajustar o filtro.')
    }
  }
  const missing = unavailableCardVariables(form, capabilities, kind, triggerMeta(capabilities, event))
  if (missing.length > 0) {
    add('command', kindHasCard(event)
      ? `A variável “${missing[0]}” não existe neste gatilho. Remova-a do comando.`
      : `A variável “${missing[0]}” não existe neste gatilho: ele não tem card. Remova-a do comando ou escolha “N dias antes do prazo do card”.`)
  }
}

// The problems the editor can see without the server: [{ field, message }]. `commands` is every command the server
// listed for the "/" menu, with its `handling` (null while unknown): an unknown name is a notice, never a problem.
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
  if (!form.folderRef && needsFolder(form)) add('folder_ref', 'Escolha a pasta.')
  if (cardFilterOf(form)?.keys.length === 0) {
    add('card_filter', form.cardFilterKind === 'workspaces' ? 'Marque pelo menos um workspace.' : 'Marque pelo menos uma pasta.')
  }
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
    const commandError = slashCommandError(command, caps, commands)
    if (commandError) add('command', commandError)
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
  }
  if (isScheduleKind(event)) validateSchedule(form, capabilities, kind, slugs, add)
  // Nobody types a value when it fires by itself (an event or the clock): every parameter the command uses needs the one stored here.
  if (firesByItself(event)) {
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

  for (const { field, column } of slugs ? cardMoves(form, caps) : []) {
    if (!slugs.has(column)) add(field, 'A coluna de destino não existe mais. Escolha outra.')
    else if (field === 'on_start.move_to_column' && columns.find((item) => item.slug === column).isDone) {
      add(field, 'O card não pode ir para a coluna de concluídos ao iniciar. Escolha outra.')
    }
  }
  if (kind === 'claude' && modelUnavailable(form, capabilities)) add('model', MODEL_UNAVAILABLE_MESSAGE)

  const retry = retryLimits(capabilities)
  const retryNumber = Number(form.retryMax)
  if (!/^\d+$/.test(String(form.retryMax).trim()) || !Number.isInteger(retryNumber) || retryNumber < retry.min || retryNumber > retry.max) {
    add('retry_max', `De ${retry.min} a ${retry.max}.`)
  }

  const concurrency = concurrencyLimits(capabilities)
  const concurrent = String(form.maxConcurrentRuns).trim()
  if (concurrent !== '' && (!/^\d+$/.test(concurrent) || Number(concurrent) < concurrency.min || Number(concurrent) > concurrency.max)) {
    add('max_concurrent_runs', `Use de ${concurrency.min} a ${concurrency.max}, o teto do servidor, ou deixe vazio.`)
  }

  if (caps?.tool_allowlist && form.permissionMode === 'tool_list' && form.allowedTools.length === 0) {
    add('allowed_tools', 'Marque ao menos uma ferramenta, ou o agente não consegue fazer nada.')
  }
  if (form.permissionMode === 'approve_all' && !form.approveAllConfirmed) {
    add('approve_all_confirmed', caps?.approve_all_required ? 'Confirme a permissão total deste agente.' : 'Confirme o Aprovar tudo.')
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

// The text of an agent that only runs without asking (the Antigravity, Designer F5.2 with C23.3).
export const fullPermissionText = (agentName) => `Permissão total. O ${agentName ?? 'agente'} roda sem pedir confirmação e pode agir fora da pasta da execução. Você não escolhe ferramentas.`

// The text of an agent of "Agente executor" that runs one task and ends when its process exits (Designer F5.2).
export const ONE_SHOT_NOTICE = 'Roda uma tarefa só e termina quando o processo sai. Sem comandos prontos, sem escolha de modelo.'

export function agentChoiceReason(agent) {
  if (agent.available) return null
  if (agent.reason === 'agent_kind_unsupported') {
    return AGENT_KIND_LABELS[agent.kind]
      ? 'Indisponível: este agente não roda automações nesta versão.'
      : 'Indisponível: não avisa quando termina.'
  }
  if (agent.reason === 'codex_cmd_not_configured') {
    return 'Configure o agente codex na tela de Agentes: o comando precisa ser o caminho completo do node.exe seguido do caminho do codex.js.'
  }
  // Lot 3.5 F5 (C23.4, ADR-AUT-36): the Antigravity needs the real executable; the cursor-agent was not measured.
  if (agent.reason === 'agy_cmd_unsupported') {
    return 'Indisponível: o Antigravity precisa apontar para o agy.exe na tela de Agentes (não um .cmd, .bat ou .ps1).'
  }
  if (agent.reason === 'cursor_not_verified') {
    return 'Indisponível: não deu para testar o cursor-agent nesta máquina (CLI sem login).'
  }
  return 'Indisponível agora.'
}
