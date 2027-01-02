// The states of a run (statuses of the server), their label in Portuguese, the colour accent of the chip and the
// group they sort into. The text is the main signal; colour only helps (Designer, section 8).
// Phase 2 reaches `waiting_retry` and `skipped`. The labels are the same as before: the phase renames nothing.

export const RUN_STATES = {
  queued: { label: 'Na fila', accent: null, glyph: null },
  running: { label: 'Rodando', accent: 'kan', glyph: null },
  waiting_retry: { label: 'Em espera', accent: null, glyph: 'clock' },
  waiting_answers: { label: 'Esperando respostas', accent: null, glyph: 'clock' },
  succeeded: { label: 'Concluída', accent: 'navi', glyph: null },
  succeeded_with_warnings: { label: 'Concluída com avisos', accent: 'fin', glyph: 'alert' },
  failed: { label: 'Falhou', accent: 'danger', glyph: null },
  skipped: { label: 'Pulada', accent: null, glyph: null },
  interrupted: { label: 'Interrompida', accent: null, glyph: 'pause' },
  cancelled: { label: 'Cancelada', accent: null, glyph: null },
}

export const ACTIVE_STATUSES = ['queued', 'running', 'waiting_retry', 'waiting_answers']
// What the monitor groups as "asks for attention" by the status alone: ended with a warning, failed or was cut short.
export const ATTENTION_STATUSES = ['succeeded_with_warnings', 'failed', 'interrupted']

// The tabs of "Execuções", in their order. `limit` is what one read brings; only the `paged` ones have older pages.
export const RUN_VIEWS = [
  { id: 'active', label: 'Em andamento', limit: 200, paged: false },
  { id: 'attention', label: 'Pedem atenção', limit: 200, paged: false },
  { id: 'errors', label: 'Erros', limit: 50, paged: true },
  { id: 'done', label: 'Concluídas', limit: 50, paged: true },
]
// The ended statuses that wait for a decision of the person (mirror of TRIAGE_STATUSES of the server).
export const TRIAGE_STATUSES = ['succeeded_with_warnings']
export const FAILURE_STATUSES = ['failed', 'interrupted']

export function stateOf(status) {
  return RUN_STATES[status] ?? { label: 'Estado desconhecido', accent: null, glyph: null }
}

export const isActive = (run) => ACTIVE_STATUSES.includes(run.status)
export const isWaiting = (run) => run.status === 'waiting_retry'
// The mark "Pede sua atenção" of the final step "Me avisar": the server sets `attention_at` and clears it on `ack`. A
// triaged run was already decided; a skipped one never asks (a loop between automations must not flood the attention).
export const hasPendingAttention = (run) => run.status !== 'skipped' && !run.triage && Boolean(run.attention_at)

// The one tab a run belongs to. The server owns this rule (`view=` of GET /runs); this mirror labels a run and drops a
// row that no longer belongs to the tab on screen. Both sides are tested with runViewCases.json.
export function viewOf(run) {
  if (isActive(run)) return 'active'
  if (run.triage === 'error') return 'errors'
  if (run.triage === 'done') return 'done'
  if (TRIAGE_STATUSES.includes(run.status) || hasPendingAttention(run)) return 'attention'
  return FAILURE_STATUSES.includes(run.status) ? 'errors' : 'done'
}
// Where a triaged run goes back to when the decision is undone.
export const naturalViewOf = (run) => viewOf({ ...run, triage: null })
export const viewLabel = (view) => RUN_VIEWS.find((item) => item.id === view)?.label ?? ''
// A failure nobody decided on: what the badge of "Erros" counts while it is new.
export const isPlainFailure = (run) => !run.triage && viewOf(run) === 'errors'

// The tab an address asks for: "?view=" (an unknown one opens the first tab) and "?status=" (the old links). Null when
// the address says nothing.
export function viewOfParam(view) {
  if (!view) return null
  return RUN_VIEWS.some((item) => item.id === view) ? view : 'active'
}
export const viewOfStatus = (status) => (status in RUN_STATES ? viewOf({ status }) : null)

export const needsAttention = (run) => viewOf(run) === 'attention'
export const canCancel = (run) => isActive(run)

// Group of the fixed order of the list: running, queued, waiting, paused for answers, what asks for attention, then the rest (skipped
// included).
const GROUP_ORDER = { running: 0, queued: 1, waiting_retry: 2, waiting_answers: 3 }

function groupOf(run) {
  if (run.status in GROUP_ORDER) return GROUP_ORDER[run.status]
  return needsAttention(run) ? 4 : 5
}

const nextAttempt = (run) => run.next_attempt_at ?? Number.POSITIVE_INFINITY

// The fixed order of the list: running, queued, waiting (the earliest next attempt first), paused, the ones that ask for
// attention, then the ended ones; newest first inside a group. Only the status moves a run between groups.
export function sortRuns(runs) {
  return [...runs].sort((a, b) => {
    const group = groupOf(a) - groupOf(b)
    if (group) return group
    if (a.status === 'waiting_retry' && b.status === 'waiting_retry' && nextAttempt(a) !== nextAttempt(b)) return nextAttempt(a) - nextAttempt(b)
    return (b.queued_at ?? 0) - (a.queued_at ?? 0)
  })
}
