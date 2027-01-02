// Pure helpers of the module: what an automation says in one sentence, which variables a command uses, how a time is
// shown. No React, no I/O.
import { serverNow } from './serverClock.js'
import { schedulePhrase } from './scheduleModel.js'

// `gemini` is the kind of the Antigravity CLI (`agy`) since lot 3.5 F5: the server normalizes `antigravity`/`agy` to it.
export const AGENT_KIND_LABELS = { claude: 'Claude', codex: 'codex', terminal: 'terminal', gemini: 'Antigravity' }

export function agentLabel(kind, agentName) {
  return AGENT_KIND_LABELS[kind] ?? agentName ?? kind ?? 'agente'
}

// "Antigravity (agy-shim)": the label of the kind with the registered name between parentheses only when it is another
// name (never "Antigravity (antigravity)" nor "cursor-agent (cursor-agent)", Designer F5.1).
export function agentChoiceLabel(kind, agentName) {
  const label = agentLabel(kind, agentName)
  const differs = agentName && label.toLocaleLowerCase('pt-BR') !== String(agentName).toLocaleLowerCase('pt-BR')
  return differs ? `${label} (${agentName})` : label
}

const VARIABLE = /\{\{\s*([A-Za-z0-9_.]+)\s*\}\}/g

// The names between {{ and }} in a command, in order, without repeats.
export function variablesUsed(command) {
  const names = []
  for (const match of String(command ?? '').matchAll(VARIABLE)) {
    if (!names.includes(match[1])) names.push(match[1])
  }
  return names
}

export const usesCardVariable = (command) => variablesUsed(command).some((name) => name.startsWith('card.'))
export const paramNamesUsed = (command) => variablesUsed(command).filter((name) => name.startsWith('param.')).map((name) => name.slice('param.'.length))

// Any `{{` that is not a well-formed variable ("{{ card.title" or "{{}}"): the server refuses it as variable_unknown.
export function hasBrokenVariable(command) {
  const text = String(command ?? '')
  const opened = (text.match(/\{\{/g) ?? []).length
  return opened !== [...text.matchAll(VARIABLE)].length
}

export function permissionChip(automation) {
  if (automation.agent_kind === 'terminal') return { text: 'Sem restrições', tone: 'neutral' }
  if (automation.agent_kind === 'codex') return { text: 'Área restrita fixa', tone: 'neutral' }
  // The Antigravity always runs without asking (Designer F5.2): no list, the same neutral tone as the terminal.
  if (automation.agent_kind === 'gemini') return { text: 'Permissão total', tone: 'neutral' }
  if (automation.permission_mode === 'approve_all') return { text: 'Aprovar tudo', tone: 'warn' }
  const count = automation.allowed_tools?.length ?? 0
  return { text: `Lista: ${count} ${count === 1 ? 'ferramenta' : 'ferramentas'}`, tone: 'neutral' }
}

// -- the trigger, in words ------------------------------------------------------------------------------------

export const TRIGGER_FIELD_LABELS = {
  titulo: 'Título', descricao: 'Descrição', tipo: 'Tipo', prioridade: 'Prioridade', prazo: 'Prazo', projeto_id: 'Pasta',
}
export const fieldLabel = (field) => TRIGGER_FIELD_LABELS[field] ?? field

// The options of the radio group "Quando" (the server owns the list of events, the screen only owns the words).
export const TRIGGER_OPTION_LABELS = {
  manual: 'Eu clicar em “Rodar agora”',
  created: 'Um card for criado',
  moved: 'Um card for movido',
  entered_column: 'Um card entrar numa coluna',
  left_column: 'Um card sair de uma coluna',
  field_changed: 'Um campo de um card mudar',
}

// The words of the gap "Quando" and what follows it: { lead, connector, needs }. `connector` is the text before the
// gap of the column or the field.
const TRIGGER_WORDS = {
  manual: { lead: 'eu clicar em “Rodar agora”', connector: null },
  created: { lead: 'um card for criado', connector: null },
  moved: { lead: 'um card for movido', connector: null },
  entered_column: { lead: 'um card entrar', connector: 'na coluna' },
  left_column: { lead: 'um card sair', connector: 'da coluna' },
  field_changed: { lead: 'um card mudar o campo', connector: null },
}
export const triggerWords = (event) => TRIGGER_WORDS[event] ?? { lead: event, connector: null }

// "Um card entrar na coluna Review": the whole trigger as one phrase (the list and the notices use it).
export function triggerPhrase(automation, columnLabel = (slug) => slug) {
  const event = automation.trigger_config?.event
  if (automation.trigger_type !== 'card_event' || !event) return 'eu clicar em Rodar agora'
  const column = automation.trigger_config.column
  if (event === 'created') return column ? `um card for criado na coluna ${columnLabel(column)}` : 'um card for criado em qualquer coluna'
  if (event === 'moved') return 'um card for movido'
  if (event === 'entered_column') return `um card entrar na coluna ${columnLabel(column ?? '')}`
  if (event === 'left_column') return `um card sair da coluna ${columnLabel(column ?? '')}`
  if (event === 'field_changed') return `o campo ${fieldLabel(automation.trigger_config.field ?? '')} de um card mudar`
  return triggerWords(event).lead
}

// Where a run of an event came from ("Card movido para Review"), from its `trigger_detail`; null when it says nothing.
export function describeTrigger(detail, columnLabel = (slug) => slug) {
  const event = detail?.event
  if (event === 'created') return 'Card criado'
  if (event === 'moved') return detail.to_column ? `Card movido para ${columnLabel(detail.to_column)}` : 'Card movido'
  if (event === 'entered_column') return `Entrou na coluna ${columnLabel(detail.to_column ?? '')}`
  if (event === 'left_column') return `Saiu da coluna ${columnLabel(detail.from_column ?? '')}`
  if (event === 'field_changed') return `Campo ${fieldLabel(detail.field ?? '')} mudou`
  return null
}

// The two destinations that depend on the questions of the card, in words.
function byQuestionsPhrase({ open, none }, columnLabel) {
  const withQuestion = open ? `para ${columnLabel(open)} se houver pergunta sem resposta` : null
  const withoutQuestion = none ? `para ${columnLabel(none)} se não houver${open ? '' : ' pergunta sem resposta'}` : null
  return `mover o card ${[withQuestion, withoutQuestion].filter(Boolean).join(' ou ')}`
}

// What "Ao finalizar" does, in words ("avisar e mover o card para Teste"), or null for no step.
export function onFinishPhrase(onFinish, columnLabel = (slug) => slug) {
  const steps = []
  if (onFinish?.pause_on_questions) steps.push('pausar enquanto houver pergunta sem resposta')
  if (onFinish?.notify) steps.push('avisar')
  if (onFinish?.move_to_column) steps.push(`mover o card para ${columnLabel(onFinish.move_to_column)}`)
  if (onFinish?.move_by_questions) steps.push(byQuestionsPhrase(onFinish.move_by_questions, columnLabel))
  if (onFinish?.move_on_failure) steps.push(`mover o card para ${columnLabel(onFinish.move_on_failure)} se falhar`)
  if (steps.length === 0) return null
  return steps.length === 1 ? steps[0] : `${steps.slice(0, -1).join(', ')} e ${steps.at(-1)}`
}

// "Quando um card entrar na coluna Review, o Claude executa /comando… e, ao terminar, avisa" (the sentence of the list;
// the editor builds the same one with gaps).
export function summarySentence(automation, columnLabel = (slug) => slug) {
  const who = agentLabel(automation.agent_kind)
  const verb = automation.agent_kind === 'terminal' ? 'roda' : 'executa'
  const finish = onFinishPhrase(automation.on_finish, columnLabel)
  const startColumn = automation.on_start?.move_to_column
  // Its own sentence, after the rest: the automation moves the card, not the agent.
  const start = startColumn ? `. Ao começar, a automação move o card para ${columnLabel(startColumn)}` : ''
  // A time trigger is the whole opening oration ("Todo dia às 09:00, no Board, …"); only the event ones start with "Quando".
  const opening = automation.trigger_type === 'schedule'
    ? (schedulePhrase(automation.trigger_config) ?? 'Horário incompleto')
    : `Quando ${triggerPhrase(automation, columnLabel)}`
  return `${opening}, no Board, o ${who} ${verb} ${automation.command}${finish ? ` e, ao terminar, ${finish}` : ''}${start}`
}

const MINUTE = 60
const HOUR = 3600
const DAY = 86400

export function formatAgo(epochSeconds, nowSeconds = serverNow()) {
  if (typeof epochSeconds !== 'number') return null
  const diff = Math.max(0, nowSeconds - epochSeconds)
  if (diff < 45) return 'agora há pouco'
  if (diff < HOUR) return `há ${Math.max(1, Math.round(diff / MINUTE))} min`
  if (diff < DAY) return `há ${Math.round(diff / HOUR)} h`
  return `há ${Math.round(diff / DAY)} d`
}

// "em 12 min" / "em 1 h 5 min" / "em menos de 1 min": how long until `epochSeconds` (never a negative time).
export function formatIn(epochSeconds, nowSeconds = serverNow()) {
  if (typeof epochSeconds !== 'number' || !Number.isFinite(epochSeconds)) return null
  const minutes = Math.ceil(Math.max(0, epochSeconds - nowSeconds) / MINUTE)
  if (minutes < 1) return 'em menos de 1 min'
  if (minutes < 60) return `em ${minutes} min`
  const rest = minutes % 60
  return rest ? `em ${Math.floor(minutes / 60)} h ${rest} min` : `em ${minutes / 60} h`
}

export function formatDuration(seconds) {
  if (typeof seconds !== 'number' || seconds < 0) return null
  const total = Math.round(seconds)
  if (total < MINUTE) return `${total} s`
  const minutes = Math.floor(total / MINUTE)
  const rest = total % MINUTE
  if (minutes < 60) return rest ? `${minutes} min ${rest} s` : `${minutes} min`
  const hours = Math.floor(minutes / 60)
  return minutes % 60 ? `${hours} h ${minutes % 60} min` : `${hours} h`
}

export const secondsToMinutes = (seconds) => (typeof seconds === 'number' ? Math.round(seconds / 60) : null)
export const minutesToSeconds = (minutes) => Math.round(Number(minutes) * 60)

export function cardLabel(run) {
  if (!run?.card) return null
  const title = run.card.title ? ` · ${run.card.title}` : ''
  return `#${run.card.id}${title}`
}
