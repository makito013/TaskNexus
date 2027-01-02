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
import { stateOf as runStateOf } from '../automations/runStates.js'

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

export const isPausedRow = (row) => row?.kind === 'run' && row.status === 'waiting_answers'
// A run with no attempt open: waiting for the next one, or paused on the questions of its card.
export const isWaitingRow = (row) => isPausedRow(row) || (row?.kind === 'run' && row.status === 'waiting_retry')

// What the activity row does not carry (the attempts, the retry numbers, the chain, the notice) is read from the run of
// the list of runs, joined by the run id. `details` is a Map (run id -> run).
const RUN_DETAIL_FIELDS = [
  'automation_name', 'card_id', 'agent_kind', 'attempt_count', 'retry_max', 'next_attempt_at', 'chain_depth', 'parent_run_id',
  'warnings', 'attention_at', 'triage', 'attempts', 'main_outcome', 'on_finish_state', 'card_column', 'queued_at',
  'tries_used', 'limit_waits', 'limit_wait', 'waiting_for_chat', 'chat_session_key', 'resumes_chat',
  'pause', 'paused_at', 'resumed_at', 'resumes_next',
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

export function filterRows(rows, { query = '' } = {}) {
  const needle = query.trim().toLocaleLowerCase('pt-BR')
  return rows.filter((row) => (!needle || searchText(row).includes(needle)))
}

function searchText(row) {
  return [row.title, row.card?.title, row.card ? `#${row.card.id}` : null].filter(Boolean).join(' ').toLocaleLowerCase('pt-BR')
}

// The identity of a row for the grid, and of a pinned panel: the run of the automations, the chat of a project.
export function rowKey(row) {
  return row.kind === 'run' ? row.id : (row.refs?.chat_session_key ?? row.id)
}

export function panelKey(panel) {
  return panel?.ref?.run_id ?? panel?.ref?.chat_session_key ?? panel?.ref?.pty_session_key ?? null
}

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

const AGENT_LABELS = { claude: 'Claude', codex: 'codex', terminal: 'terminal', gemini: 'Antigravity' }
export const agentLabel = (kind) => AGENT_LABELS[kind] ?? kind ?? ''
