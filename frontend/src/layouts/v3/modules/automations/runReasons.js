// The one table of the reasons a run failed or could not start: the server answers a stable `failure_kind` (the
// closed list REASON_CODES of backend/app/automation/errors.py) and this file owns the text. A code that is not here
// shows the `unknown` text. runReasons.test.js reads the backend list and fails when a code has no text.

import { questionsText } from '../board/CardSignals.jsx'
import { formatServerClock, formatServerDay, formatServerWhen } from './serverClock.js'

// "14:30" in the zone of the SERVER (the device's while the zone is unknown), never the device's own: the times of the
// waits and of the limits are the server's. `withSuffix` adds "(hora do servidor)" when the device's offset differs.
export function formatClock(epochSeconds, options = {}) {
  return formatServerClock(epochSeconds, options)
}

// A skip of a run that had already tried (`attempt_count > 0`) never says it did not open nor that nothing was done.
const notResumed = (what) => ({ text: `${what} antes da nova tentativa, e a execução não foi retomada.`, hint: 'O que ela já tinha feito não é desfeito.' })
const skippedOnOpen = (run, what, hint = 'Nada foi feito.') => (run?.attempt_count > 0
  ? notResumed(what)
  : { text: `${what} antes de a execução abrir.`, hint })

// The last attempt that reached the agent: an `abandoned` one could not go into its conversation and says nothing about
// how the run failed or is waiting.
export function lastCountedAttempt(run) {
  return [...(run?.attempts ?? [])].reverse().find((attempt) => attempt.status !== 'abandoned') ?? null
}

// The tries the server says were spent (a wait for the usage limit is not one).
export const triesUsed = (run) => run?.tries_used ?? run?.attempt_count

const minutesOf = (seconds) => (typeof seconds === 'number' && seconds > 0 ? Math.max(1, Math.round(seconds / 60)) : null)

// Each entry: (context) => { text, hint?, action? }.
//   context: { run, attempt, automation, project }  (attempt = the last one; automation may be undefined; project = the
//   name of the run's project in the registry, its key without a name, null without a key)
//   action: 'view_run' | 'view_parent' | 'view_waiting' | 'edit_automation' | 'open_chat' | 'codex_setup' (the row decides
//           how to render it)
//   tone: 'limit' for a limit of the event triggers (shown with the alert glyph), absent for routine
const REASONS = {
  rate_limited: ({ attempt }) => {
    const at = formatClock(attempt?.resets_at)
    return {
      text: at ? `Limite de uso do Claude atingido. Volta a funcionar às ${at}.` : 'Limite de uso do Claude atingido.',
      hint: at ? 'Rode de novo depois desse horário.' : 'Rode de novo mais tarde.',
    }
  },
  timeout: ({ automation, run }) => {
    const minutes = minutesOf(automation?.max_duration_seconds ?? run?.max_duration_seconds)
    return {
      text: minutes ? `Passou do tempo máximo (${minutes} min) e foi encerrada.` : 'Passou do tempo máximo e foi encerrada.',
      hint: 'Aumente o tempo máximo ou revise o comando.',
      action: 'edit_automation',
    }
  },
  no_turn_end: () => ({ text: 'O agente parou sem avisar que terminou e foi encerrado.', hint: 'Abra o chat para ver o que aconteceu.', action: 'open_chat' }),
  process_exited: () => ({ text: 'O processo do agente terminou antes da hora.', hint: 'Abra o chat para ver o que aconteceu.', action: 'open_chat' }),
  nonzero_exit: ({ attempt }) => ({
    text: typeof attempt?.exit_code === 'number' ? `Terminou com código ${attempt.exit_code}.` : 'Terminou com erro.',
    hint: 'Veja a saída no painel.',
  }),
  spawn_failed: ({ run }) => ({ text: `Não consegui abrir o chat${run?.failure_detail ? `: ${shortDetail(run.failure_detail)}` : ''}.` }),
  capacity: () => ({ text: 'Não havia vaga para abrir o chat agora.', hint: 'Rode de novo em instantes.' }),
  server_restart: ({ run }) => (run?.status === 'waiting_retry'
    ? { text: 'O servidor reiniciou durante a execução.' }
    : { text: 'O servidor reiniciou durante a execução. Ela não foi retomada.', hint: 'Rode de novo se ainda for preciso.' }),
  limit_wait_expired: () => ({
    text: 'Espera pelo limite de uso do Claude encerrada: o prazo é de 8 dias.',
    hint: 'O que já foi feito não é desfeito.',
    action: 'open_chat',
  }),
  chat_busy_expired: () => ({
    text: 'Espera encerrada: o prazo de 8 dias venceu com a conversa ainda ocupada.',
    hint: 'O que já foi feito não é desfeito.',
    action: 'open_chat',
  }),
  user_cancelled: ({ run }) => {
    const at = formatClock(run?.cancel_requested_at ?? run?.ended_at)
    return { text: at ? `Cancelada por você às ${at}.` : 'Cancelada por você.' }
  },
  command_not_found: ({ run }) => ({ text: `O comando ${commandName(run)} não existe nesta pasta.`, hint: 'Corrija o comando na automação.', action: 'edit_automation' }),
  command_not_dispatchable: ({ run }) => ({ text: `O comando ${commandName(run)} não é um que o TaskNexus executa.`, hint: 'Corrija o comando na automação.', action: 'edit_automation' }),
  variable_missing: ({ run }) => ({ text: `${variableName(run)} ficou sem valor.`, hint: 'Preencha o valor e rode de novo.' }),
  column_not_found: ({ run }) => ({ text: `${columnName(run)} não existe mais no Board.`, hint: 'Escolha outra coluna na automação.', action: 'edit_automation' }),
  card_not_found: () => ({ text: 'O card desta execução não existe mais.', hint: 'Escolha outro card e rode de novo.' }),
  // Kept for the runs written up to phase 3: since lot 3.5 a card of another workspace opens in its own folder.
  card_out_of_scope: () => ({ text: 'O card está fora do escopo desta automação.', hint: 'Escolha um card do mesmo workspace.' }),
  folder_unavailable: () => ({ text: 'A pasta não está disponível.', hint: 'Confira a pasta na tela Projetos.' }),
  // Lot 3.5 (contract C19): the project is named by the registry (by its key), never by a local path.
  card_folder_unavailable: ({ project }) => ({
    text: 'O card não tem pasta.',
    hint: project
      ? `Confira na tela Projetos se a pasta “${project}” existe e rode de novo.`
      : 'Confira na tela Projetos se a pasta do card existe.',
    tone: 'limit',
  }),
  card_outside_filter: () => ({
    text: 'O card não passa mais no filtro desta automação.',
    hint: 'Se quiser que ele dispare, ajuste o filtro na lacuna da pasta.',
    tone: 'limit',
  }),
  codex_project_not_trusted: ({ project }) => (project
    ? {
      text: `O codex ainda não confia na pasta “${project}”.`,
      hint: 'Abra o codex nessa pasta uma vez, aceite a confiança e rode de novo.',
      tone: 'limit',
    }
    : {
      text: 'O codex ainda não confia nesta pasta.',
      hint: 'Abra o codex nessa pasta uma vez, aceite a confiança e rode de novo.',
    }),
  codex_cmd_not_configured: () => ({
    text: 'Faltam os caminhos do node.exe e do codex.js.',
    hint: 'Configure o agente codex na tela de Agentes: o comando precisa ser o caminho completo do node.exe seguido do caminho do codex.js.',
  }),
  terminal_shell_unsupported: () => ({ text: 'Este terminal não aceita o script da automação.', hint: 'Escolha outro terminal na automação.', action: 'edit_automation' }),
  prompt_too_long: () => ({ text: 'O texto que o agente receberia é grande demais.', hint: 'Encurte o comando ou use um card com menos texto.', action: 'edit_automation' }),
  run_already_active: ({ run }) => ({
    text: run?.card_id != null ? `Já existe uma execução ativa desta automação para o card #${run.card_id}.` : 'Já existe uma execução ativa desta automação.',
    action: 'view_run',
  }),
  model_not_allowed: () => ({ text: 'O modelo escolhido não está liberado.', hint: 'Escolha outro modelo na automação.', action: 'edit_automation' }),
  agent_unavailable: () => ({ text: 'O agente desta automação não está mais cadastrado.', hint: 'Escolha outro agente na automação.', action: 'edit_automation' }),
  turn_failed: () => ({ text: 'O agente terminou a conversa com erro.', hint: 'Abra o chat para ver o que aconteceu.', action: 'open_chat' }),
  agent_kind_unsupported: () => ({ text: 'Este tipo de agente ainda não roda automações.', hint: 'Escolha o Claude na automação.', action: 'edit_automation' }),
  // Lot 3.5 F5 (C23.5): the Antigravity ended with an error line of its own (service or agent); it is retried.
  agent_error: () => ({
    text: 'O Antigravity terminou com erro do serviço ou do agente.',
    hint: 'A automação tenta de novo sozinha, se houver tentativas sobrando.',
    tone: 'limit',
  }),
  agy_cmd_unsupported: () => ({
    text: 'O Antigravity precisa apontar para o agy.exe.',
    hint: 'Na tela de Agentes, use o caminho do agy.exe (não um .cmd, .bat ou .ps1).',
  }),
  cursor_not_verified: () => ({
    text: 'Não deu para testar o cursor-agent nesta máquina (CLI sem login).',
    hint: 'Escolha outro agente na automação.',
    action: 'edit_automation',
  }),
  // Why a run of a card was skipped: before its first try, or (`attempt_count > 0`) instead of a new one.
  card_gone: ({ run }) => skippedOnOpen(run, 'O card foi removido'),
  card_left_column: ({ run }) => skippedOnOpen(run, 'O card saiu da coluna'),
  card_done: () => notResumed('O card foi concluído'),
  chain_depth_exceeded: () => ({
    text: 'Cadeia parada: esta seria a 4ª automação seguida.',
    hint: 'O limite de 3 evita laços entre automações.',
    action: 'view_parent',
    tone: 'limit',
  }),
  chain_rate_limited: () => ({
    text: 'Limite de 3 disparos por hora para este card nesta automação.',
    hint: 'Volta a disparar passada a hora. “Rodar agora” não conta.',
    tone: 'limit',
  }),
  automation_rate_limited: () => ({
    text: 'Limite de 20 disparos por hora da automação.',
    hint: 'Volta a disparar passada a hora. “Rodar agora” não conta.',
    tone: 'limit',
  }),
  queue_full: () => ({
    text: 'Fila cheia: esta automação já tem 20 execuções esperando.',
    hint: 'Cancele algumas esperas ou espere terminar.',
    action: 'view_waiting',
    tone: 'limit',
  }),
  // Phase 3: why an occurrence of a time trigger was skipped (it never opened a chat).
  schedule_missed: ({ run }) => (run?.trigger_detail?.pending
    // A `before_due` occurrence that waited more than 24 h for a place in the queue: the text about a server that was off would be false.
    ? { text: 'Esperou vaga na fila por mais de 24 h e foi descartada.', hint: 'A automação já tinha 20 execuções esperando. Nada foi feito.', tone: 'limit' }
    : {
      text: 'Disparo perdido: o servidor estava desligado e passou de 24 h do horário.',
      hint: 'Nada foi feito. Se foi o computador que suspendeu, vale o mesmo.',
      tone: 'limit',
    }),
  schedule_skipped_missed: () => ({
    text: 'Disparo pulado de propósito: o servidor estava desligado na hora e a automação está com “Pular perdidos”.',
    hint: 'Desmarque “Pular perdidos” para rodar uma vez quando o servidor voltar.',
    action: 'edit_automation',
  }),
  previous_run_active: () => ({
    text: 'A execução anterior ainda não terminou.',
    hint: 'O disparo foi pulado para não rodar duas ao mesmo tempo. Se a anterior estiver presa, cancele-a.',
    action: 'view_run',
    tone: 'limit',
  }),
  due_date_changed: ({ run }) => skippedOnOpen(run, 'O prazo do card mudou', 'Nada foi feito. Vale o prazo novo, se ainda estiver no futuro.'),
  due_date_removed: ({ run }) => skippedOnOpen(run, 'O prazo do card foi removido'),
  timezone_unavailable: () => ({
    text: 'O servidor está sem fuso horário. A automação não dispara.',
    hint: 'Corrija o fuso do servidor na própria automação.',
    action: 'edit_automation',
    tone: 'limit',
  }),
  // A stored value of the automation could not be read (a row edited by hand, QA-E1): it does not run until saved.
  automation_unreadable: () => ({
    text: 'Parte da configuração salva desta automação não pôde ser lida. Ela não roda.',
    hint: 'Abra a automação, confira e salve de novo.',
    action: 'edit_automation',
  }),
}

const UNKNOWN = { text: 'Falhou por um motivo que não consegui identificar.', hint: 'Abra o chat para ver o que aconteceu.', action: 'open_chat' }

// A text of the server shown inside ours is cut short (it may carry text of a card).
function shortDetail(detail) {
  const text = String(detail).replace(/\s+/g, ' ').trim()
  return text.length > 80 ? `${text.slice(0, 77)}…` : text
}

function commandName(run) {
  const command = run?.automation_snapshot?.command ?? run?.command
  const first = typeof command === 'string' ? command.trimStart().split(/\s+/, 1)[0] : ''
  return first.startsWith('/') ? first.slice(0, 60) : 'da automação'
}

function variableName(run) {
  const match = /\{\{[a-z_.]+\}\}|[a-z]+\.[a-z_]+/i.exec(run?.failure_detail ?? '')
  return match ? `A variável ${match[0].startsWith('{{') ? match[0] : `{{${match[0]}}}`}` : 'Uma variável'
}

function columnName(run) {
  const match = /["“']([^"”']{1,60})["”']/.exec(run?.failure_detail ?? '')
  return match ? `A coluna “${match[1]}”` : 'A coluna'
}

export const REASON_CODES_WITH_TEXT = Object.keys(REASONS)

// The reason of the LAST attempt of a run that waits for another (the run has no `failure_kind` while it waits): the
// same table, so a new reason of the server enters by one line.
export function lastFailureReason(run, automation = null, { projectName = null } = {}) {
  const attempt = lastCountedAttempt(run)
  const code = run?.failure_kind ?? attempt?.error_kind ?? null
  if (!code) return null
  return reasonFor({ ...run, failure_kind: code }, { attempt, automation, projectName })
}

// -- what a run in `waiting_retry` waits for (row, monitor and announcer) --------------------------------------------

export const LIMIT_WAIT_TEXT = 'Aguardando o limite de uso do Claude.'
export const CHAT_WAIT_TEXT = 'Esperando a conversa ficar livre.'

// -- a run paused on the questions of its card (card 465) ------------------------------------------------------------

export const ANSWER_IN_CARD_TEXT = 'Responda no card para continuar.'
export const RESUMES_NEXT_TEXT = 'Tudo respondido. É a próxima da fila.'
export const PAUSE_NOTE = 'Sem prazo. A vaga é liberada, e ao responder ela vira a próxima da fila.'

// `pending`: questions without an answer, undefined while unknown.
export function pauseHeadline(pending, resumeAt = null) {
  if (pending === undefined) return ANSWER_IN_CARD_TEXT
  if (pending > 0) return `${questionsText(pending)}. O card não se moveu: a execução espera você, sem prazo.`
  const clock = formatClock(resumeAt)
  return `${RESUMES_NEXT_TEXT}${clock ? ` Retoma às ${clock}.` : ''}`
}

// "qua, 30/12, 14:00" of an instant, or null.
export function dayAndHour(epochSeconds) {
  if (typeof epochSeconds !== 'number') return null
  return `${formatServerDay(epochSeconds)}, ${formatClock(epochSeconds)}`
}

// 'answers' | 'chat' | 'limit' | 'retry'. A run whose limit ended and found its conversation busy is both: the conversation is what
// it waits for now.
export function waitKind(run) {
  if (run?.status === 'waiting_answers') return 'answers'
  if (run?.waiting_for_chat) return 'chat'
  return run?.limit_wait ? 'limit' : 'retry'
}

// "Continua qua, 30/12 às 14:00", or null without a time.
export function continuesAt(run) {
  const when = formatServerWhen(run?.next_attempt_at)
  return when ? `Continua ${when}` : null
}

// A run that left its first conversation goes on in the new one: calling it "the same chat" would contradict the warning.
const restartedChat = (run) => (run?.warnings ?? []).some((warning) => warning?.code === 'conversation_restarted')

export function limitWaitNote(run) {
  let where = 'Em um chat novo.'
  if (run?.resumes_chat) where = restartedChat(run) ? 'No chat novo.' : 'No mesmo chat.'
  return `${where} Esta espera não gasta tentativa.`
}

// "Última falha: …" of a run that waits to try again, or null.
export function lastFailureNote(run, automation = null, options = {}) {
  const last = lastFailureReason(run, automation, options)
  if (!last) return null
  const where = restartedChat(run) ? ' Continua no chat novo.' : ' Continua no mesmo chat.'
  return `Última falha: ${last.text}${run.resumes_chat ? where : ''}`
}

// The name of a project shown in a reason: the registry's name by `projectName(key)`, else the key itself.
export function projectLabel(key, projectName = null) {
  if (!key) return null
  return (typeof projectName === 'function' ? projectName(key) : null) || key
}

// -> { text, hint, action } for a failed or refused run; null for a run that carries no reason.
//   projectName(key) -> the name of a project in the registry (optional; without it the key is shown).
export function reasonFor(run, { attempt = null, automation = null, projectName = null } = {}) {
  const code = run?.failure_kind
  if (!code) return null
  const build = REASONS[code]
  const project = projectLabel(run?.project_ref, projectName)
  const reason = (build ?? (() => UNKNOWN))({ run, attempt: attempt ?? lastCountedAttempt(run), automation, project })
  return { hint: null, action: null, ...reason }
}

// The motive of a text for a code the list of capabilities knows nothing about is the `unknown` one.
export function reasonText(code, { project = null, attemptCount = 0 } = {}) {
  return (REASONS[code] ?? (() => UNKNOWN))({ project, run: { attempt_count: attemptCount } }).text
}

// -- the warnings of a run (contract C12 `warnings`) ---------------------------------------------------------------

const STEP_NAMES = { notify: 'avisar', move: 'mover o card', custom: 'comando personalizado' }
const MOVE_SKIP_REASONS = {
  not_in_column: 'o card já tinha saído da coluna',
  card_gone: 'o card foi removido',
  column_gone: 'a coluna de destino não existe mais',
  user_cancelled: 'a execução foi cancelada',
  step_failed: 'um passo anterior falhou',
  no_card: 'a execução não tem card',
  unavailable: 'o Board não estava disponível',
}
// The start step has none before it: its failure is the one of the move itself.
const START_MOVE_SKIP_REASONS = { ...MOVE_SKIP_REASONS, step_failed: 'não foi possível mover o card' }

// Why the run left its conversation for a new one (`reason` of `conversation_restarted`).
const RESTART_MOTIVES = {
  resume_unavailable: 'o chat anterior não estava mais disponível',
  resume_failed: 'não deu para retomar o chat anterior',
  resume_rejected: 'o chat anterior não aceitou continuar',
}

// One text per warning code of the server (WARNING_CODES of backend/app/automation/errors.py). `tools_denied` is not
// here: the list "O que foi negado" of the row owns it. Each entry: (warning, { run, agentName }) -> { text, hint?, tone? }.
const WARNINGS = {
  retries_exhausted: (warning, { run }) => {
    const last = lastFailureReason(run)
    const count = typeof warning.attempts === 'number' ? warning.attempts : triesUsed(run)
    return {
      text: `Tentativas esgotadas${count ? ` (${count})` : ''}.${last ? ` Última falha: ${last.text}` : ''}`,
      hint: 'Use “Rodar de novo” ou aumente as tentativas extras na automação.',
      action: 'edit_automation',
    }
  },
  conversation_restarted: (warning) => ({
    text: `A execução passou para um chat novo, com o comando original: ${RESTART_MOTIVES[warning.reason] ?? 'não deu para continuar o chat anterior'}.`,
  }),
  agent_switched: (warning, { agentName }) => ({
    text: `Agente trocado de ${agentName(warning.from)} para ${agentName(warning.to)} nesta execução.`,
  }),
  move_skipped: (warning) => {
    const why = MOVE_SKIP_REASONS[warning.reason]
    return { text: why ? `Mover pulado: ${why}.` : 'Mover pulado.' }
  },
  start_move_skipped: (warning) => {
    const why = START_MOVE_SKIP_REASONS[warning.reason]
    return { text: why ? `O card não foi movido ao iniciar: ${why}.` : 'O card não foi movido ao iniciar.' }
  },
  on_finish_failed: (warning, { run }) => {
    const step = STEP_NAMES[warning.step] ?? null
    // A failed run may move its card too: nothing there ended normally.
    const failed = run?.status === 'failed' || run?.status === 'interrupted'
    return {
      text: step ? `Ao finalizar falhou: ${step}.` : 'Ao finalizar falhou.',
      hint: failed ? null : 'O trabalho principal terminou normalmente e não foi repetido.',
      tone: 'limit',
    }
  },
  on_finish_interrupted: () => ({ text: 'O servidor reiniciou durante o ao finalizar. O trabalho principal já tinha terminado.' }),
  on_finish_tools_denied: (warning) => {
    const count = Array.isArray(warning.tools) ? warning.tools.length : (typeof warning.count === 'number' ? warning.count : null)
    return { text: count ? `O comando personalizado teve ${count} ${count === 1 ? 'ação negada' : 'ações negadas'}.` : 'O comando personalizado teve ações negadas.' }
  },
  notify_unavailable: () => ({ text: 'Não havia aparelho para receber o aviso. O resultado está aqui.' }),
  // Lot 3.5 (Designer F2.3): a "/name" that was not found went to the agent as plain text; the run ended "com avisos".
  slash_command_unknown: (warning) => {
    const name = typeof warning.command === 'string' && warning.command ? `/${warning.command.replace(/^\//, '').slice(0, 64)}` : null
    let text = 'Um comando não foi encontrado. O agente recebeu o texto como está.'
    if (name) {
      text = warning.step === 'custom'
        ? `O comando ${name} do ao finalizar não foi encontrado. O agente recebeu o texto como está.`
        : `O comando ${name} não foi encontrado. O agente recebeu o texto como está.`
    }
    return { text, hint: 'Confira no chat se ele entendeu.', action: 'edit_automation', tone: 'limit' }
  },
}

export const WARNING_CODES_WITH_TEXT = [...Object.keys(WARNINGS), 'tools_denied']

// The lines of the warnings of a run, in the order the server gave them. `agentName(id)` shows an agent by name.
export function warningLines(run, { agentName = (id) => id ?? 'agente' } = {}) {
  const lines = []
  for (const warning of run?.warnings ?? []) {
    const build = WARNINGS[warning?.code]
    if (!build) continue
    lines.push({ code: warning.code, hint: null, action: null, tone: null, ...build(warning, { run, agentName }) })
  }
  return lines
}

// The short warning of a row of the monitor (the row carries only the first warning code): next to the chip
// "Concluída com avisos". The full text stays in the result strip of the panel.
const ROW_WARNINGS = {
  tools_denied: { short: 'ações negadas', title: 'Algumas ações foram negadas. Abra o painel para ver quais.' },
  slash_command_unknown: { short: 'comando não encontrado', title: 'O comando do início não existe nesta pasta. Abra o painel para ver.' },
}
const OTHER_ROW_WARNING = { short: 'com avisos', title: 'A execução terminou com avisos. Abra o painel para ver.' }

export function rowWarningText(code) {
  return Object.hasOwn(ROW_WARNINGS, code) ? ROW_WARNINGS[code] : OTHER_ROW_WARNING
}

// -- what was denied (a run that ended "com avisos")  -------------------------------------------------------------

// The server keeps only the NAMES of the denied tools (`permission_denials` of an attempt is a list of strings, and
// `warnings` is `{ code: 'tools_denied', tools: [...] }`): the target and the motive of each denial are not recorded
// (reported as a pendency). An entry that is an object, if a later version records one, is shown with what it has.
const DENIAL_REASONS = {
  not_in_tool_list: 'fora da lista de ferramentas da automação',
  outside_project_folders: 'fora das pastas da execução',
  protected_path: 'caminho protegido',
  question_tool: 'pergunta ao usuário (não havia ninguém para responder)',
  plan_tool: 'plano para aprovar (não havia ninguém para aprovar)',
  unknown_tool: 'ferramenta não reconhecida',
}
const DENIAL_FALLBACK = 'negada: não havia ninguém para aprovar'
const TOOL_LIMIT = 60

// A denial of the server -> { tool, target, reason }. The target of a shell command is cut to its start: the list must
// not become a leak of the text of a card.
export function describeDenial(denial) {
  const entry = typeof denial === 'string' ? { tool_name: denial } : (denial ?? {})
  const tool = String(entry.tool_name ?? entry.tool ?? entry.name ?? 'ferramenta').slice(0, TOOL_LIMIT)
  const raw = entry.target ?? entry.path ?? entry.command ?? ''
  const limit = /^(Bash|PowerShell|Monitor)$/.test(tool) ? 40 : 80
  const text = String(raw).replace(/\s+/g, ' ').trim()
  const target = text.length > limit ? `${text.slice(0, limit - 1)}…` : text
  const reasonKey = entry.reason ?? entry.code ?? entry.kind
  return { tool, target, reason: DENIAL_REASONS[reasonKey] ?? DENIAL_FALLBACK }
}

// The denials of a run, one per tool (a tool denied twice is listed once).
export function denialsOf(run) {
  const seen = new Set()
  const out = []
  const entries = [
    ...(run?.attempts ?? []).flatMap((attempt) => attempt.permission_denials ?? []),
    ...(run?.warnings ?? []).filter((warning) => warning?.code === 'tools_denied').flatMap((warning) => warning.tools ?? []),
  ]
  for (const entry of entries) {
    const item = describeDenial(entry)
    const key = `${item.tool}\u0000${item.target}`
    if (seen.has(key)) continue
    seen.add(key)
    out.push(item)
  }
  return out
}
