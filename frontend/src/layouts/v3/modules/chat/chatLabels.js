// Pure view helpers of the chat screens (pt-BR texts of the Designer, section 3.2 and 6). No React,
// no I/O. The list row and the header chip read the same state function so they never disagree.
import { markInvisibleChars } from '../../../../utils/visibleControlChars.js'

const MONTHS = ['jan.', 'fev.', 'mar.', 'abr.', 'mai.', 'jun.', 'jul.', 'ago.', 'set.', 'out.', 'nov.', 'dez.']
const MINUTE = 60
const HOUR = 3600
const DAY = 86400

// "agora", "há 5 min", "há 2 h", "ontem", "há 3 dias", then "12 de out." `seconds` is an epoch in
// seconds (the chat store writes REAL seconds); `now` is injectable for tests.
export function relativeTime(seconds, now = Date.now()) {
  if (typeof seconds !== 'number' || !Number.isFinite(seconds)) return ''
  const elapsed = Math.max(0, Math.floor(now / 1000 - seconds))
  if (elapsed < MINUTE) return 'agora'
  if (elapsed < HOUR) return `há ${Math.floor(elapsed / MINUTE)} min`
  if (elapsed < DAY) return `há ${Math.floor(elapsed / HOUR)} h`
  const days = Math.floor(elapsed / DAY)
  if (days === 1) return 'ontem'
  if (days < 7) return `há ${days} dias`
  const date = new Date(seconds * 1000)
  return `${date.getDate()} de ${MONTHS[date.getMonth()]}`
}

// "HH:mm" of an epoch in seconds, local time.
export function clockTime(seconds) {
  if (typeof seconds !== 'number' || !Number.isFinite(seconds)) return ''
  const date = new Date(seconds * 1000)
  const two = (value) => String(value).padStart(2, '0')
  return `${two(date.getHours())}:${two(date.getMinutes())}`
}

// "Concluído em 42 s" / "Concluído em 1 min 5 s", plus the cost when the turn reported one.
export function turnMeta(lastTurn) {
  if (!lastTurn || lastTurn.isError || typeof lastTurn.durationMs !== 'number') return ''
  const total = Math.max(0, Math.round(lastTurn.durationMs / 1000))
  const duration = total >= 60 ? `${Math.floor(total / 60)} min ${total % 60} s` : `${total} s`
  const cost = typeof lastTurn.costUsd === 'number' && lastTurn.costUsd > 0
    ? ` · US$ ${lastTurn.costUsd.toFixed(2).replace('.', ',')}`
    : ''
  return `Concluído em ${duration}${cost}`
}

// "0:42" of a running turn.
export function elapsedLabel(startedAt, now = Date.now()) {
  if (typeof startedAt !== 'number') return '0:00'
  const total = Math.max(0, Math.floor((now - startedAt) / 1000))
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`
}

// The project label of a chat: the last segment of the registry key ("Pessoal/tn-sandbox" ->
// "tn-sandbox"). The screen has no registry; the key is what the backend gives.
export function projectLabel(projectRef) {
  const parts = String(projectRef ?? '').split('/').filter(Boolean)
  return parts.length > 0 ? parts[parts.length - 1] : ''
}

const SHORT_REASON = {
  cli_not_found: 'claude não encontrado',
  cli_invalid: 'claude inválido',
  cli_version_unsupported: 'claude desatualizado',
  folder_unavailable: 'pasta não encontrada',
  connector_exposed: 'encerrado por segurança',
}

export function shortReason(reason) {
  return SHORT_REASON[reason] ?? 'Tente de novo.'
}

export const DEFAULT_TITLE = 'Nova conversa'
const TITLE_MAX = 60

// R-LISTA: the name, else the first message (clipped), else "Nova conversa".
export function chatTitle(session, firstMessage = '') {
  const name = typeof session?.display_name === 'string' ? session.display_name.trim() : ''
  if (name) return name
  const oneLine = String(firstMessage ?? '').replace(/\s+/g, ' ').trim()
  if (oneLine) return oneLine.length > TITLE_MAX ? `${oneLine.slice(0, TITLE_MAX - 1)}…` : oneLine
  return DEFAULT_TITLE
}

export const STATE_ORDER = ['needs_you', 'running', 'stopped', 'resumable', 'failed']

// State of one chat row (R-LISTA, priority order of the table). `overrides` comes from the open
// conversation, which knows more than the poll: { pendingCount, running, tool, subagentsWorking, shellsWorking,
// attentionSeen }. `subagentsWorking` / `shellsWorking`: sub-agents (card 334) and background shells (card 339)
// still running while the main agent is not: the row says so.
// Returns { state, label, accent, className, detail }.
export function chatStateOf(session, overrides = {}) {
  const pending = overrides.pendingCount ?? session?.pending_permissions ?? 0
  const running = overrides.running ?? session?.live_status === 'running'
  const awaiting = session?.live_status === 'awaiting_permission'
  const concluded = Boolean(session?.needs_attention) && !overrides.attentionSeen

  if (pending > 0 || awaiting || concluded) {
    let detail = 'Turno concluído'
    if (pending === 1) detail = '1 aprovação pendente'
    else if (pending > 1) detail = `${pending} aprovações pendentes`
    return { state: 'needs_you', label: 'Precisa de você', accent: 'fin', className: '', detail }
  }
  if (running) {
    return {
      state: 'running',
      label: 'Rodando',
      accent: 'kan',
      className: '',
      detail: overrides.tool
        ? `Usando ${overrides.tool}`
        : overrides.subagentsWorking > 0 || overrides.shellsWorking > 0
          ? backgroundWorkText(overrides.subagentsWorking ?? 0, overrides.shellsWorking ?? 0)
          : 'Respondendo…',
    }
  }
  if (session?.status === 'failed' && !session?.live_status) {
    return {
      state: 'failed',
      label: 'Falhou ao iniciar',
      accent: 'danger',
      className: '',
      detail: shortReason(session?.last_error?.reason),
    }
  }
  if (session?.live_status === 'idle') {
    return {
      state: 'stopped',
      label: 'Parado',
      accent: undefined,
      className: 'v3-projects-state--stopped',
      detail: 'Aguardando sua mensagem',
    }
  }
  const when = relativeTime(session?.updated_at, overrides.now)
  return {
    state: 'resumable',
    label: 'Retomável',
    accent: undefined,
    className: 'v3-projects-state--free',
    detail: when ? `Última atividade ${when}` : 'Última atividade desconhecida',
  }
}

// Chats in the order of the table (needs you, running, stopped, resumable, failed), the most
// recent first inside each state. Rows keep their own object; the state is returned beside.
export function orderChats(sessions, overridesByKey = {}) {
  return sessions
    .map((session) => ({ session, info: chatStateOf(session, overridesByKey[session.session_key]) }))
    .sort((a, b) => {
      const rank = STATE_ORDER.indexOf(a.info.state) - STATE_ORDER.indexOf(b.info.state)
      if (rank !== 0) return rank
      return (b.session.updated_at ?? 0) - (a.session.updated_at ?? 0)
    })
}

// Fixed label of the permission mode chip (Designer 4.1: "Pede aprovação" for the default mode).
const MODE_LABELS = {
  default: 'Pede aprovação',
  acceptEdits: 'Aceita edições',
  plan: 'Modo plano',
  fullAccess: 'Liberar tudo',
}

export function modeLabel(mode) {
  return MODE_LABELS[mode] ?? MODE_LABELS.default
}

// The modes the control offers, in the order of its menu, with the support line of each (Designer t2 2.3).
// `bypassPermissions` and `dontAsk` are never here: the server refuses them (ADR-40). "Liberar tudo" (`fullAccess`) is the
// product's own mode: the CLI runs in "acceptEdits" and the server's gates approve everything else (card 316).
export const PERMISSION_MODES = [
  { value: 'default', label: MODE_LABELS.default, support: 'Pergunta antes de editar arquivos e de rodar comandos.' },
  { value: 'acceptEdits', label: MODE_LABELS.acceptEdits, support: 'Edita arquivos das pastas desta conversa sem perguntar.' },
  { value: 'plan', label: MODE_LABELS.plan, support: 'Só planeja. Nada é editado nem executado até você aprovar o plano.' },
  { value: 'fullAccess', label: MODE_LABELS.fullAccess, support: 'Roda comandos, edições e ferramentas sem pedir — inclusive em .claude e .git.' },
]

// What the control says about the modes that are not the default, beyond the menu.
export const MODE_HINT = {
  acceptEdits: 'Edições de arquivo passam sem perguntar. Comandos de shell continuam pedindo.',
  fullAccess: 'Comandos, edições em qualquer pasta e ferramentas rodam direto, inclusive em .claude e .git. Com mais de um navegador, a escolha ainda pede aprovação.',
}

// The line above the shortcuts of the composer while the mode is not the default: in the compact header
// the control has no text, so the composer says it (Designer t5 2.1).
export const MODE_COMPOSER_NOTE = {
  acceptEdits: 'Aceita edições ligado. Edições de arquivo passam sem perguntar; comandos de shell continuam pedindo.',
  plan: 'Modo plano ligado. O agente só planeja até você aprovar o plano.',
  fullAccess: 'Liberar tudo ligado. Comandos, edições e ferramentas rodam direto, inclusive em .claude e .git. Com mais de um navegador, a escolha ainda pede aprovação.',
}

// The lines at the foot of the menu (always visible), and the one for a pending request.
export const MODE_MENU_FOOTER = [
  'No modo Aceita edições, todo comando de shell (Bash e PowerShell) pede aprovação. No modo padrão vale a regra do seu perfil.',
  'Alterações em .claude, .git e .mcp.json também pedem aprovação, em todo modo menos Liberar tudo.',
  'Em Liberar tudo, comandos, edições e essas pastas não pedem aprovação. Com mais de um navegador, a escolha ainda pede.',
]
export const MODE_MENU_PENDING_NOTE = 'Há um pedido aguardando. Trocar o modo não decide o pedido.'

export const MODE_STATUS = {
  busy: 'Trocando o modo de permissão…',
  confirmed: (mode) => `Modo: ${modeLabel(mode)}.`,
  failed: 'Não foi possível trocar o modo de permissão. Tente de novo.',
}

// The sentence a permission card adds when a gate of the product (not the user's own rules) asked.
const REASON_TEXTS = {
  protected_path: 'Este arquivo é de configuração da pasta ou do agente (.claude, .git ou .mcp.json). Pede aprovação em todo modo menos Liberar tudo, e só vale desta vez.',
  shell_in_accept_edits: 'No modo Aceita edições, todo comando de shell pede aprovação.',
  protected_tool: 'Esta ação grava na pasta .claude ou no .git da pasta (um worktree, uma tarefa agendada). Pede aprovação em todo modo menos Liberar tudo, e só vale desta vez.',
  outside_folders: 'Este arquivo fica fora das pastas desta conversa.',
}

export function permissionReasonText(reason) {
  return REASON_TEXTS[reason] ?? null
}

// A request the conversation can never remember ("permitir nesta conversa" must not be offered).
export function reasonForbidsSession(reason) {
  return reason === 'protected_path' || reason === 'shell_in_accept_edits' || reason === 'protected_tool'
}

// -- the card of a request about the browser of the user (card 349) --
const BROWSER_REASON = 'browser_action'
const BROWSER_TOOL_PREFIX = 'mcp__claude-in-chrome__'
const BROWSER_SESSION_LABEL = 'Permitir o navegador nesta conversa'
const BROWSER_SESSION_HINT = 'Vale até a conversa ficar parada ou você trocar de navegador. O agente clica sem pedir, até na tela do TaskNexus.'

const listOf = (value) => (Array.isArray(value) ? value : [])
const browserToolName = (name) => String(name ?? '').replace(BROWSER_TOOL_PREFIX, '')

// { verb, object(input) } of each tool. A tool that is not here, or whose input says nothing, shows its own name.
const BROWSER_REQUESTS = {
  navigate: { verb: 'abrir no navegador', object: (input) => input.url },
  computer: { verb: 'agir na página do navegador', object: (input) => [input.action, input.text].filter(Boolean).join(': ') },
  form_input: { verb: 'preencher um campo no navegador', object: (input) => input.value },
  javascript_tool: { verb: 'executar JavaScript no navegador', object: (input) => input.text },
  file_upload: { verb: 'enviar arquivo pelo navegador', object: (input) => listOf(input.paths).join('\n') },
  upload_image: { verb: 'enviar imagem pelo navegador' },
  gif_creator: { verb: 'gravar um GIF do navegador' },
  browser_batch: {
    verb: 'executar várias ações no navegador',
    object: (input) => listOf(input.actions).map((action) => browserToolName(action?.name)).filter(Boolean).join(', '),
  },
  read_page: { verb: 'ler a página do navegador' },
  get_page_text: { verb: 'ler a página do navegador' },
  find: { verb: 'buscar na página do navegador', object: (input) => input.query },
  read_console_messages: { verb: 'ler o console do navegador' },
  read_network_requests: { verb: 'ler as requisições de rede do navegador' },
}

function browserNotice(selecting, name, others) {
  if (!selecting) return name ? `Navegador: ${name}.` : 'O nome do navegador em uso não foi confirmado.'
  return [
    name ? null : 'O nome deste navegador não foi confirmado. Confira o identificador nos detalhes do pedido.',
    others.length > 0 ? `Outros navegadores conectados: ${others.join(', ')}.` : null,
  ].filter(Boolean).join(' ') || null
}

// What a permission card says and offers when it is about the browser; null for any other card.
//   -> { request: { verb, object }, notice, canGrant, sessionLabel, sessionHint }
// `canGrant` is false for the choice of a browser: it is only ever allowed once.
export function browserCardText(card) {
  if (card.reason !== BROWSER_REASON) return null
  const tool = browserToolName(card.toolName)
  const selecting = tool === 'select_browser'
  const entry = Object.hasOwn(BROWSER_REQUESTS, tool) ? BROWSER_REQUESTS[tool] : { verb: 'usar o navegador' }
  const value = entry.object?.(card.input ?? {})
  const object = typeof value === 'object' ? '' : String(value ?? '')
  return {
    request: { verb: entry.verb, object: selecting ? card.browserName : object || tool },
    // The card marks the invisible characters of the object; a notice is shown as it comes.
    notice: markInvisibleChars(browserNotice(selecting, card.browserName, card.otherBrowserNames)),
    canGrant: !selecting,
    sessionLabel: BROWSER_SESSION_LABEL,
    sessionHint: BROWSER_SESSION_HINT,
  }
}

// Phrase and pet state the chat route reports to the shell (Designer 3.1).
// `subagentsWorking`: sub-agents still running after the turn (card 334); no "Aviso quando terminar": the end of
// the turn was already notified and nothing notifies the end of a sub-agent.
export function islandFor({ agentName, pendingCount, running, subagentsWorking = 0, shellsWorking = 0, failed, notFound }) {
  const name = agentName || 'O agente'
  if (notFound) return { message: 'Essa conversa não foi encontrada.', state: 'alert' }
  if (failed) return { message: 'Esse chat não abriu. Veja o aviso.', state: 'alert' }
  if (pendingCount > 0) return { message: `${name} está esperando você.`, state: 'alert' }
  if (running) return { message: `${name} está trabalhando. Aviso quando terminar.`, state: 'thinking' }
  if (subagentsWorking > 0 || shellsWorking > 0) {
    return { message: `${name} tem ${backgroundWorkText(subagentsWorking, shellsWorking)}`, state: 'thinking' }
  }
  return { message: `Chat aberto com ${name}.`, state: 'idle' }
}

// How the shell tells the report of the chat (the optional fields of IslandContext.jsx), in the order of islandFor. While
// the log is still being replayed an old turn passes for a live one, so only what is over the log speaks before the end.
export function islandNoticeOf({ pendingCount, running, turnKey, subagentsWorking = 0, shellsWorking = 0, failed, notFound, replayComplete }) {
  if (notFound || failed) return { announce: true, failed: true }
  if (!replayComplete) return {}
  if (pendingCount > 0) return { announce: true, waiting: true }
  if (running) return { bubble: 'brief', announce: true, turnKey, waiting: false }
  return subagentsWorking > 0 || shellsWorking > 0 ? { announce: true, waiting: false } : { waiting: false }
}

// How a permission card stands, from the card of the reducer and this client's own decision
// (useChatSession `decisions[card.id]`). Shared by every kind of card (tool, question, plan).
//   pending | sending | error | allowed | allowed_session | denied | denied_stop | elsewhere
//   | expired | cancelled
export function cardStatus(card, decision) {
  if (card.status === 'pending') {
    if (decision?.phase === 'error') return 'error'
    return decision ? 'sending' : 'pending'
  }
  if (card.status === 'allowed') {
    if (card.decidedElsewhere) return 'elsewhere'
    return card.scope === 'session' ? 'allowed_session' : 'allowed'
  }
  if (card.status === 'denied') {
    if (card.decidedElsewhere) return 'elsewhere'
    return decision?.kind === 'denyStop' ? 'denied_stop' : 'denied'
  }
  if (card.status === 'expired') return 'expired'
  return 'cancelled'
}

// -- the message queue (ADR-06; Designer t2 3 and t3 3.2, 5) ----------------------------------------------------

// The most messages that wait behind a turn; the server refuses the next one (`queue_full`).
export const QUEUE_LIMIT = 10

// "Ao lado" of the icon of "Interromper": says how many waiting messages the click discards.
export function interruptLabel({ interrupting = false, queueCount = 0 } = {}) {
  if (interrupting) return 'Interrompendo turno'
  if (queueCount === 1) return 'Interromper turno e descartar 1 mensagem da fila'
  if (queueCount > 1) return `Interromper turno e descartar ${queueCount} mensagens da fila`
  return 'Interromper turno'
}

// The line under the field while a turn runs. A pending approval only speaks when nothing waits.
export function queueSupportLine({ queueCount = 0, pendingCount = 0 } = {}) {
  const tail = 'Esc interrompe e descarta a fila.'
  if (queueCount >= QUEUE_LIMIT - 2) return `${queueCount} de ${QUEUE_LIMIT} mensagens na fila. ${tail}`
  if (queueCount > 1) return `${queueCount} mensagens na fila, enviadas uma por vez ao fim de cada turno. ${tail}`
  if (queueCount === 1) return `1 mensagem na fila, enviada ao fim do turno. ${tail}`
  if (pendingCount > 0) return 'Há um pedido aguardando. Sua mensagem entra na fila; decida o pedido no cartão.'
  return 'Sua mensagem fica na fila e é enviada quando o agente terminar o turno atual.'
}

export const QUEUE_FULL_TEXT = `A fila está cheia (${QUEUE_LIMIT} mensagens). Espere o agente terminar ou interrompa. Seu texto foi mantido.`
export const QUEUE_PLACEHOLDER_PHONE = 'Mensagem para a fila'

// "1ª", "2ª"... in send order (the queue is shown oldest first).
export function queueOrdinal(position) {
  return `${position}ª`
}

// What the bubble of a message says about itself while it waits and after it was discarded.
export function queueMeta(message, position) {
  if (message.status === 'queued') return position ? `Você · Na fila (${queueOrdinal(position)})` : 'Você · Na fila'
  if (message.status === 'discarded') {
    if (message.discardReason === 'closed') return 'Você · Descartada: o chat foi encerrado'
    if (message.discardReason === 'dispatch_failed') return 'Você · Não foi possível enviar'
    return 'Você · Descartada ao interromper'
  }
  return null
}

const DISCARD_LEADS = {
  interrupted: 'Turno interrompido.',
  closed: 'O chat foi encerrado.',
  dispatch_failed: 'Não foi possível enviar.',
}

// The system line of ONE discard event (singular and plural, one text per reason).
export function queueDiscardedText({ reason, count }) {
  const lead = DISCARD_LEADS[reason] ?? DISCARD_LEADS.interrupted
  return count === 1
    ? `${lead} 1 mensagem da fila foi descartada.`
    : `${lead} ${count} mensagens da fila foram descartadas.`
}

// -- sub-agents (fatia 4) ------------------------------------------------------------------------

// "42 s" / "1 min 5 s" (the format of turnMeta).
export function durationLabel(ms) {
  const total = Math.max(0, Math.round((typeof ms === 'number' ? ms : 0) / 1000))
  return total >= 60 ? `${Math.floor(total / 60)} min ${total % 60} s` : `${total} s`
}

const SUBAGENT_STATE = { running: 'Rodando', completed: 'Concluído', failed: 'Falhou', stopped: 'Parado', unresponsive: 'Sem resposta' }

// "Rodando · 0:42" while it runs (a ticking clock, never a live region), "Concluído · 42 s" after.
export function subagentStateText(entry, now = Date.now()) {
  const label = SUBAGENT_STATE[entry.status] ?? SUBAGENT_STATE.running
  if (entry.status === 'running') return `${label} · ${elapsedLabel(entry.startedAt, now)}`
  if (typeof entry.endedAt !== 'number' || typeof entry.startedAt !== 'number') return label
  return `${label} · ${durationLabel(entry.endedAt - entry.startedAt)}`
}

export function subagentActionCount(entry) {
  const reported = entry.usage?.tool_uses
  return typeof reported === 'number' ? Math.max(reported, entry.items.length) : entry.items.length
}

// Second line of a row: the type (when known), "{N} ações" and, live only, the tool in use.
export function subagentMetaText(entry) {
  const count = subagentActionCount(entry)
  return [
    entry.type,
    count === 1 ? '1 ação' : `${count} ações`,
    entry.status === 'running' && entry.lastTool ? `usando ${entry.lastTool}` : null,
  ].filter(Boolean).join(' · ')
}

// The description is chosen by the model: invisible and bidi characters are shown as ⟦U+…⟧ everywhere it appears
// (text, aria-label, title), like the rest of the model's text on the approval card.
function rawSubagentDescription(entry) {
  return entry?.description || 'Subagente'
}

export function subagentDescription(entry) {
  return markInvisibleChars(rawSubagentDescription(entry))
}

// Running first, then the most recent start first.
export function orderSubagents(subagents) {
  const entries = subagents.order.map((id) => subagents.byId[id])
  return entries.sort((a, b) => {
    const running = Number(b.status === 'running') - Number(a.status === 'running')
    return running !== 0 ? running : (b.startedAt ?? 0) - (a.startedAt ?? 0)
  })
}

// The one definition of an active sub-agent (card 423), for the header's button, the list and the "working" line: it
// runs, and the process it runs in is there. Whatever the log left open, nothing works in a stopped process.
export function activeSubagents(entries, processStopped) {
  return processStopped ? [] : entries.filter((entry) => entry.status === 'running')
}

// The entries as the chips, the detail and the permission card show them: with the process stopped, one the log left
// running reads "Parado", with no duration (when it stopped is not known). The same object when nothing changes.
export function subagentsAsShown(byId, processStopped) {
  if (!processStopped || !Object.values(byId).some((entry) => entry.status === 'running')) return byId
  return Object.fromEntries(Object.entries(byId).map(([id, entry]) => (
    [id, entry.status === 'running' ? { ...entry, status: 'stopped' } : entry]
  )))
}

export function subagentsSummary(count) {
  return `${count} rodando`
}

// The line over the composer while sub-agents run (card 334): the conversation is not idle even when the main
// agent's turn is over.
export function subagentsWorkingText(count) {
  return count === 1 ? '1 subagente trabalhando…' : `${count} subagentes trabalhando…`
}

// What still works in the background after the turn: sub-agents (card 334), shells (card 339) or both.
export function backgroundWorkText(subagents, shells) {
  if (!shells) return subagentsWorkingText(subagents)
  const shellPart = shells === 1 ? '1 shell' : `${shells} shells`
  if (!subagents) return `${shellPart} rodando…`
  const subagentPart = subagents === 1 ? '1 subagente' : `${subagents} subagentes`
  return `${subagentPart} e ${shellPart} rodando…`
}

export function subagentsButtonLabel(count) {
  return `Subagentes: ${subagentsSummary(count)}`
}

const SUBAGENT_END_WORD = { completed: 'concluído', failed: 'falhou', stopped: 'parado', unresponsive: 'sem resposta' }

// The one announcement of a sub-agent: its end (RNF-C03, never each tool).
export function subagentEndAnnouncement(entry) {
  return `Subagente "${subagentDescription(entry)}" ${SUBAGENT_END_WORD[entry.status] ?? 'encerrado'}.`
}

const ORIGIN_MAX = 28

// The chip of a permission card asked by a sub-agent: "Subagente: {description cut at 28 characters}".
export function subagentOriginText(entry) {
  const description = rawSubagentDescription(entry)
  const cut = description.length > ORIGIN_MAX ? `${description.slice(0, ORIGIN_MAX - 1)}…` : description
  return `Subagente: ${markInvisibleChars(cut)}`
}
