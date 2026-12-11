// The states of a run (statuses of the server), their label in Portuguese, the colour accent of the chip and the
// group they sort into. The text is the main signal; colour only helps (Designer, section 8).
// `waiting_retry` and `skipped` belong to phase 2: they have a label so nothing breaks if one ever arrives.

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
export const needsAttention = (run) => ATTENTION_STATUSES.includes(run.status)
export const canCancel = (run) => isActive(run)

// Group of the fixed order of the list: running, then queued, then what asks for attention, then the rest.
const GROUP_ORDER = { running: 0, waiting_retry: 1, queued: 1 }

function groupOf(run) {
  if (run.status in GROUP_ORDER) return GROUP_ORDER[run.status]
  return needsAttention(run) ? 2 : 3
}

// The fixed order of the list: active first (running, then queued), then the ones that ask for attention, then the
// ended ones; newest first inside a group. Only the status moves a run between groups.
export function sortRuns(runs) {
  return [...runs].sort((a, b) => groupOf(a) - groupOf(b) || (b.queued_at ?? 0) - (a.queued_at ?? 0))
}

export const RUN_FILTERS = [
  { id: 'all', label: 'Todas', test: () => true },
  { id: 'active', label: 'Em andamento', test: isActive },
  { id: 'attention', label: 'Pedem atenção', test: needsAttention },
  { id: 'ended', label: 'Encerradas', test: (run) => !isActive(run) },
]
