// The states of a run (statuses of the server), their label in Portuguese, the colour accent of the chip and the
// group they sort into. The text is the main signal; colour only helps (Designer, section 8).
// Phase 2 reaches `waiting_retry` and `skipped`. The labels are the same as before: the phase renames nothing.

export const RUN_STATES = {
  queued: { label: 'Na fila', accent: null, glyph: null },
  running: { label: 'Rodando', accent: 'kan', glyph: null },
  waiting_retry: { label: 'Em espera', accent: null, glyph: 'clock' },
  succeeded: { label: 'Concluída', accent: 'navi', glyph: null },
  succeeded_with_warnings: { label: 'Concluída com avisos', accent: 'fin', glyph: 'alert' },
  failed: { label: 'Falhou', accent: 'danger', glyph: null },
  skipped: { label: 'Pulada', accent: null, glyph: null },
  interrupted: { label: 'Interrompida', accent: null, glyph: 'pause' },
  cancelled: { label: 'Cancelada', accent: null, glyph: null },
}

export const ACTIVE_STATUSES = ['queued', 'running', 'waiting_retry']
// What asks for the person's eyes: ended with a warning, failed or was cut short.
export const ATTENTION_STATUSES = ['succeeded_with_warnings', 'failed', 'interrupted']

export function stateOf(status) {
  return RUN_STATES[status] ?? { label: 'Estado desconhecido', accent: null, glyph: null }
}

export const isActive = (run) => ACTIVE_STATUSES.includes(run.status)
export const isWaiting = (run) => run.status === 'waiting_retry'
// The mark "Pede sua atenção" of the final step "Me avisar": the server sets `attention_at` and clears it on `ack`.
export const hasPendingAttention = (run) => run.status !== 'skipped' && Boolean(run.attention_at)
// What asks for the person's eyes: ended with a warning, failed or was cut short, or a notice not yet seen. A skipped
// run never does (a loop between automations must not flood the attention).
export const needsAttention = (run) => ATTENTION_STATUSES.includes(run.status) || hasPendingAttention(run)
export const canCancel = (run) => isActive(run)

// Group of the fixed order of the list: running, queued, waiting, what asks for attention, then the rest (skipped
// included).
const GROUP_ORDER = { running: 0, queued: 1, waiting_retry: 2 }

function groupOf(run) {
  if (run.status in GROUP_ORDER) return GROUP_ORDER[run.status]
  return needsAttention(run) ? 3 : 4
}

const nextAttempt = (run) => run.next_attempt_at ?? Number.POSITIVE_INFINITY

// The fixed order of the list: running, queued, waiting (the earliest next attempt first), then the ones that ask for
// attention, then the ended ones; newest first inside a group. Only the status moves a run between groups.
export function sortRuns(runs) {
  return [...runs].sort((a, b) => {
    const group = groupOf(a) - groupOf(b)
    if (group) return group
    if (a.status === 'waiting_retry' && b.status === 'waiting_retry' && nextAttempt(a) !== nextAttempt(b)) return nextAttempt(a) - nextAttempt(b)
    return (b.queued_at ?? 0) - (a.queued_at ?? 0)
  })
}

export const RUN_FILTERS = [
  { id: 'all', label: 'Todas', test: () => true },
  { id: 'active', label: 'Em andamento', test: isActive },
  // `server`: the status the server filters by (phase 3: these two ask the server, not the 50 runs in memory).
  { id: 'waiting', label: 'Em espera', test: isWaiting, empty: 'Nenhuma execução em espera.', server: 'waiting_retry' },
  { id: 'attention', label: 'Pedem atenção', test: needsAttention },
  { id: 'skipped', label: 'Puladas', test: (run) => run.status === 'skipped', empty: 'Nenhuma execução pulada.', server: 'skipped' },
  { id: 'ended', label: 'Encerradas', test: (run) => !isActive(run) },
]

// The filter an address asked for ("?status=waiting_retry"), or null.
export const filterOfStatus = (status) => ({ waiting_retry: 'waiting', skipped: 'skipped' })[status] ?? null
