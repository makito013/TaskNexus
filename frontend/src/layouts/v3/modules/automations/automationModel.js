// Pure helpers of the module: what an automation says in one sentence, which variables a command uses, how a time is
// shown. No React, no I/O.

export const AGENT_KIND_LABELS = { claude: 'Claude', codex: 'codex', terminal: 'terminal' }

export function agentLabel(kind, agentName) {
  return AGENT_KIND_LABELS[kind] ?? agentName ?? kind ?? 'agente'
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
  if (automation.permission_mode === 'approve_all') return { text: 'Aprovar tudo', tone: 'warn' }
  const count = automation.allowed_tools?.length ?? 0
  return { text: `Lista: ${count} ${count === 1 ? 'ferramenta' : 'ferramentas'}`, tone: 'neutral' }
}

// "Quando eu clicar em Rodar agora, no Board, o Claude executa /comando…" (the sentence of the list; the editor builds
// the same one with gaps).
export function summarySentence(automation) {
  const who = agentLabel(automation.agent_kind)
  const verb = automation.agent_kind === 'terminal' ? 'roda' : 'executa'
  return `Quando eu clicar em Rodar agora, no Board, o ${who} ${verb} ${automation.command}`
}

const MINUTE = 60
const HOUR = 3600
const DAY = 86400

export function formatAgo(epochSeconds, nowSeconds = Date.now() / 1000) {
  if (typeof epochSeconds !== 'number') return null
  const diff = Math.max(0, nowSeconds - epochSeconds)
  if (diff < 45) return 'agora há pouco'
  if (diff < HOUR) return `há ${Math.max(1, Math.round(diff / MINUTE))} min`
  if (diff < DAY) return `há ${Math.round(diff / HOUR)} h`
  return `há ${Math.round(diff / DAY)} d`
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
