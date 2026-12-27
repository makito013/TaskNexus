// What the monitor knows about a row of the activity (GET /api/monitor/activity) and a pinned panel: identity, state
// label, fixed order, filters. Pure.
//
// A row: { kind: 'run' | 'chat' | 'process', id, title, status, origin, agent_kind, panel: 'chat' | 'terminal' | null,
//          refs: { run_id?, attempt_id?, chat_session_key?, pty_session_key? }, card, started_at, ended_at,
//          failure_kind?, exit_code?, max_duration_seconds?, warning? }
// A pinned panel (monitor_layouts): { kind: 'chat' | 'terminal', ref }. The grid of the automations pins a RUN
// (`ref.run_id`, the attempt and the chat are read from the newest row at render time: a queued run has neither yet);
// the grid of a project pins a CHAT (`ref.chat_session_key`).
import { formatClock } from '../automations/runReasons.js'
import { formatServerClock } from '../automations/serverClock.js'
import { ATTENTION_STATUSES, hasPendingAttention, stateOf as runStateOf } from '../automations/runStates.js'

export const MAX_TERMINAL_PANELS = 6
export const MAX_PANELS = 12

const CHAT_STATES = {
  awaiting_permission: { label: 'Precisa de você', accent: 'fin', glyph: 'alert' },
  running: { label: 'Rodando', accent: 'kan', glyph: null },
  idle: { label: 'Pronto', accent: 'navi', glyph: null },
  new: { label: 'Novo', accent: null, glyph: null },
  active: { label: 'Parado', accent: null, glyph: null },
  closed: { label: 'Encerrado', accent: null, glyph: null },
  failed: { label: 'Falhou', accent: 'danger', glyph: null },
  switched_to_pty: { label: 'No terminal', accent: null, glyph: null },
}
const PROCESS_STATE = { label: 'Aberto', accent: 'kan', glyph: null }
// A pinned terminal of the Dashboard whose process is gone.
const STOPPED_PROCESS_STATE = { label: 'Parado', accent: null, glyph: null }

// -> { label, accent, glyph } of a row (text first; the accent only helps).
export function rowState(row) {
  if (row.kind === 'run') return runStateOf(row.status)
  if (row.kind === 'process') return row.status === 'stopped' ? STOPPED_PROCESS_STATE : PROCESS_STATE
  return CHAT_STATES[row.status] ?? { label: 'Parado', accent: null, glyph: null }
}

const ENDED_RUN = new Set(['succeeded', 'succeeded_with_warnings', 'failed', 'interrupted', 'cancelled', 'skipped'])
export const isEndedRun = (row) => row?.kind === 'run' && ENDED_RUN.has(row.status)

// Group of the fixed order: needs you, running, queued, waiting, asks for attention (until
// the person decides on it in "Pedem atenção"), the rest.
function groupOf(row) {
  if (row.status === 'awaiting_permission') return 0
  if (row.status === 'running') return 1
  if (row.status === 'queued') return 2
  if (row.status === 'waiting_retry') return 3
  if (row.kind === 'run' && !row.triage && (ATTENTION_STATUSES.includes(row.status) || hasPendingAttention(row))) return 4
  return 5
}

const recency = (row) => row.started_at ?? row.ended_at ?? 0
const nextAttempt = (row) => row.next_attempt_at ?? Number.POSITIVE_INFINITY

// The fixed order of the queue (only a change of state moves a row between groups); newest first inside a group (the
// waiting ones: the earliest next attempt first), the id breaks ties so the order never flickers between two polls.
export function sortRows(rows) {
  return [...rows].sort((a, b) => {
    const group = groupOf(a) - groupOf(b)
    if (group) return group
    if (a.status === 'waiting_retry' && b.status === 'waiting_retry' && nextAttempt(a) !== nextAttempt(b)) return nextAttempt(a) - nextAttempt(b)
    return recency(b) - recency(a) || String(a.id).localeCompare(String(b.id))
  })
}

export const isWaitingRow = (row) => row?.kind === 'run' && row.status === 'waiting_retry'

// A skipped run never opened a chat or a terminal: it is for the list of runs, not for the queue.
export const isQueueRow = (row) => !(row.kind === 'run' && row.status === 'skipped')

// What the activity row does not carry (the attempts, the retry numbers, the chain, the notice) is read from the run of
// the list of runs, joined by the run id. `details` is a Map (run id -> run).
const RUN_DETAIL_FIELDS = [
  'automation_name', 'card_id', 'agent_kind', 'attempt_count', 'retry_max', 'next_attempt_at', 'chain_depth', 'parent_run_id',
  'warnings', 'attention_at', 'triage', 'attempts', 'main_outcome', 'on_finish_state', 'queued_at',
]
export function withRunDetails(rows, details) {
  if (!details || details.size === 0) return rows
  return rows.map((row) => {
    const detail = row.kind === 'run' ? details.get(row.id) : null
    if (!detail) return row
    const merged = { ...row }
    for (const field of RUN_DETAIL_FIELDS) if (detail[field] !== undefined) merged[field] = detail[field]
    // The failure of the last attempt: a waiting run keeps no `failure_kind` of its own.
    if (!merged.failure_kind && detail.failure_kind) merged.failure_kind = detail.failure_kind
    return merged
  })
}

// "tentativa 2 de 3 às 14:30" of a waiting row, or null when the numbers did not arrive.
export function waitingSummary(row) {
  if (typeof row.attempt_count !== 'number' || typeof row.retry_max !== 'number') return null
  const clock = formatClock(row.next_attempt_at)
  return `tentativa ${row.attempt_count + 1} de ${row.retry_max + 1}${clock ? ` às ${clock}` : ''}`
}

export const ROW_FILTERS = [
  { id: 'all', label: 'Tudo', test: () => true },
  { id: 'automations', label: 'Automações', test: (row) => row.origin === 'automation' },
  { id: 'chats', label: 'Chats', test: (row) => row.panel === 'chat' || row.kind === 'chat' },
  { id: 'terminals', label: 'Terminais', test: (row) => row.panel === 'terminal' || row.kind === 'process' },
]

// The monitor of a project lists no automation rows (card 413), so it does not offer their filter.
export const PROJECT_ROW_FILTERS = ROW_FILTERS.filter((item) => item.id !== 'automations')

// What the queue lists: without `showAll`, the older chats of a project (`recent: false`) stay out, except the ones
// whose key is in `keep` (pinned to the grid, or asked for by the address).
export function queueRows(rows, { showAll = false, keep = new Set() } = {}) {
  if (showAll) return rows
  return rows.filter((row) => row.recent !== false || keep.has(rowKey(row)))
}

export function filterRows(rows, { filter = 'all', query = '' } = {}) {
  const test = ROW_FILTERS.find((item) => item.id === filter)?.test ?? (() => true)
  const needle = query.trim().toLocaleLowerCase('pt-BR')
  return rows.filter((row) => test(row) && (!needle || searchText(row).includes(needle)))
}

function searchText(row) {
  return [row.title, row.card?.title, row.card ? `#${row.card.id}` : null].filter(Boolean).join(' ').toLocaleLowerCase('pt-BR')
}

// The identity of a row for the grid, and of a pinned panel: the run of the automations, the chat of a project.
export function rowKey(row) {
  return row.kind === 'run' ? row.id : (row.refs?.chat_session_key ?? row.id)
}

// One row per identity, in the given order: a chat switched to the terminal has a chat row and a process row with the
// same session key; the pinnable one stays (it holds the place of the first one seen).
export function oneRowPerKey(rows) {
  const byKey = new Map()
  for (const row of rows) {
    const key = rowKey(row)
    const kept = byKey.get(key)
    if (!kept || (!isPinnable(kept) && isPinnable(row))) byKey.set(key, row)
  }
  return [...byKey.values()]
}

export function panelKey(panel) {
  return panel?.ref?.run_id ?? panel?.ref?.chat_session_key ?? panel?.ref?.pty_session_key ?? null
}

// A row can go to the grid when it has a panel (a manual terminal opens on its own screen in phase 1).
export const isPinnable = (row) => row.panel === 'chat' || row.panel === 'terminal'

// The panel a row becomes when pinned.
export function panelOf(row) {
  // The compact card of a manual terminal, only in the grids of the Dashboard.
  if (row.kind === 'process') return { kind: 'process', ref: { pty_session_key: row.refs?.pty_session_key ?? row.id } }
  const ref = row.kind === 'run' ? { run_id: row.id } : { chat_session_key: row.refs?.chat_session_key ?? row.id }
  return { kind: row.panel, ref }
}

export const countTerminals = (panels) => panels.filter((panel) => panel.kind === 'terminal').length

// The origin word of a row: "Automação" (a run), "Chat" (a chat; one an automation opened also carries the
// "Automação" badge, see showsAutomationBadge), "Terminal" (a manual terminal).
export function originLabel(row) {
  if (row.kind === 'process') return 'Terminal'
  if (row.kind === 'run') return row.trigger_source === 'schedule' ? 'Automação agendada' : 'Automação'
  return 'Chat'
}

const LATE_SHOWN_AFTER_SECONDS = 60

// "ocorrência das 09:00" (and ", rodou às 09:03" when it ran more than a minute late) of a run a time rule fired, in the
// zone of the server; null for any other row.
export function occurrenceNote(row) {
  if (row?.kind !== 'run' || row.trigger_source !== 'schedule' || typeof row.occurrence_at !== 'number') return null
  const due = formatServerClock(row.occurrence_at)
  const late = typeof row.started_at === 'number' && row.started_at - row.occurrence_at > LATE_SHOWN_AFTER_SECONDS
  return `ocorrência das ${due}${late ? `, rodou às ${formatServerClock(row.started_at)}` : ''}`
}

// The caption of a panel of the grid: where the row came from, the occurrence it answers and the agent.
export function rowCaption(row) {
  return [originLabel(row), occurrenceNote(row), agentLabel(row.agent_kind)].filter(Boolean).join(' · ')
}

// The one line of a phone ("Agendada para 09:00", "rodou às 09:03"), or null.
export function phoneOccurrence(row) {
  if (row?.kind !== 'run' || row.trigger_source !== 'schedule' || typeof row.occurrence_at !== 'number') return null
  const late = typeof row.started_at === 'number' && row.started_at - row.occurrence_at > LATE_SHOWN_AFTER_SECONDS
  return `Agendada para ${formatServerClock(row.occurrence_at)}${late ? `, rodou às ${formatServerClock(row.started_at)}` : ''}`
}

// The "Automação" badge marks a CHAT an automation opened (a run already says "Automação" in its origin word).
export const showsAutomationBadge = (row) => row.kind !== 'run' && row.origin === 'automation'

const AGENT_LABELS = { claude: 'Claude', codex: 'codex', terminal: 'terminal', gemini: 'Antigravity' }
export const agentLabel = (kind) => AGENT_LABELS[kind] ?? kind ?? ''
