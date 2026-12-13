// Shared test data of the module Automações: the capabilities answer of contract C4, an automation and a run.
export const CAPABILITIES = {
  agents: [
    { id: 'claude-main', name: 'Claude', kind: 'claude', available: true },
    { id: 'codex', name: 'codex', kind: 'codex', available: false, reason: 'agent_kind_unsupported' },
    { id: 'pwsh', name: 'terminal', kind: 'terminal', available: false, reason: 'agent_kind_unsupported' },
  ],
  capabilities: {
    claude: {
      agent_kind: 'claude', panel: 'chat', tool_allowlist: true, approve_all: true, slash_commands: true, template_mode: 'inline_data', send_followup: true,
      max_duration_required: false, idle_end: false, never_waits_for_approval: 'guaranteed',
      limits: { max_duration_seconds: { min: 60, max: 21600, default: 7200 } },
    },
    codex: {
      agent_kind: 'codex', panel: 'terminal', tool_allowlist: false, approve_all: false, slash_commands: false, template_mode: 'inline_data', send_followup: true,
      max_duration_required: true, idle_end: true, never_waits_for_approval: 'sandbox',
      limits: { max_duration_seconds: { min: 60, max: 21600, default: 1800 }, idle_end_seconds: { min: 30, max: 1800, default: 180 } },
    },
    terminal: {
      agent_kind: 'terminal', panel: 'terminal', tool_allowlist: false, approve_all: false, slash_commands: false, template_mode: 'env', send_followup: false,
      max_duration_required: true, idle_end: false, never_waits_for_approval: 'not_guaranteed',
      limits: { max_duration_seconds: { min: 60, max: 21600, default: 1800 } },
    },
  },
  variables: [
    { name: 'card.title', label: 'Nome do card', source: 'card', kind: 'free_text', env: 'TN_CARD_TITLE' },
    { name: 'card.id', label: 'Id do card', source: 'card', kind: 'controlled', env: 'TN_CARD_ID' },
    { name: 'card.previous_column', label: 'Coluna anterior do card', source: 'card', kind: 'controlled', env: 'TN_CARD_PREVIOUS_COLUMN' },
    { name: 'trigger.date', label: 'Data do disparo', source: 'trigger', kind: 'controlled', env: 'TN_TRIGGER_DATE' },
  ],
  tools: [
    { name: 'Read', group: 'read', label: 'Ler arquivos dentro das pastas do projeto' },
    { name: 'Bash', group: 'shell', label: 'Rodar comandos no Bash' },
  ],
  // Phase 2 (contract C12, with the divergence of the B: the custom step limit is per kind).
  triggers: [
    { event: 'manual', needs: null, required: false, variables: ['card.title', 'card.id', 'trigger.date'] },
    { event: 'created', needs: 'column', required: false, variables: ['card.title', 'card.id', 'trigger.date'] },
    { event: 'moved', needs: null, required: false, variables: ['card.title', 'card.id', 'trigger.date', 'card.previous_column'] },
    { event: 'entered_column', needs: 'column', required: true, variables: ['card.title', 'card.id', 'trigger.date', 'card.previous_column'] },
    { event: 'left_column', needs: 'column', required: true, variables: ['card.title', 'card.id', 'trigger.date', 'card.previous_column'] },
    { event: 'field_changed', needs: 'field', required: true, variables: ['card.title', 'card.id', 'trigger.date'] },
  ],
  trigger_fields: ['titulo', 'descricao', 'tipo', 'prioridade', 'prazo', 'projeto_id'],
  codex_lossy_chars_hint: { range: 'outside U+0000-U+00FF', examples: ['—', '–', '“', '”', '‘', '’', '…', '•', '€', '✓', '→'] },
  limits: {
    retry_max: { min: 0, max: 20, default: 6 },
    chain: { max_depth: 3, max_fires_per_hour: 3, queue_max: 20, event_delay_seconds: 5 },
    on_finish_custom_max_chars: { claude: 20000, codex: 4000 },
    param_value_max_chars: 2000,
  },
  reason_codes: [],
  warning_codes: ['tools_denied', 'retries_exhausted', 'move_skipped', 'on_finish_failed', 'on_finish_interrupted', 'on_finish_tools_denied', 'notify_unavailable', 'agent_switched'],
}

// The columns of the Board the editor and the dialogs read (GET /api/board/columns).
export const BOARD_COLUMNS = [
  { slug: 'a_fazer', label: 'A fazer' },
  { slug: 'review', label: 'Review' },
  { slug: 'teste', label: 'Teste' },
]

export const automation = (extra = {}) => ({
  id: 7, name: 'Revisar card', product: 'board', trigger_type: 'manual', command: '/review {{card.id}}', params: [],
  agent_id: 'claude-main', agent_kind: 'claude', folder_ref: 'tasknexus', use_card_folder: true, permission_mode: 'tool_list',
  allowed_tools: ['Read'], approve_all_confirmed: false, model: null, max_duration_seconds: 7200, idle_end_seconds: null,
  enabled: true, active_runs: 0, last_run: null,
  // Phase 2: an automation of phase 1 has no trigger config, no final step and (after the migration) no retries.
  trigger_config: {}, on_finish: {}, retry_max: 0, fire_count: 0, last_fired_at: null, dedup_discarded_count: 0, waiting_runs: 0, problems: [],
  ...extra,
})

// An automation fired by a card entering the column "review".
export const eventAutomation = (extra = {}) => automation({
  id: 9, name: 'Revisar ao entrar em Review', trigger_type: 'card_event', trigger_config: { event: 'entered_column', column: 'review' },
  command: 'Revise {{card.title}} (veio de {{card.previous_column}})', enabled: false, retry_max: 1, ...extra,
})

export const run = (extra = {}) => ({
  id: 'run-1', automation_id: 7, automation_name: 'Revisar card', status: 'queued', trigger_source: 'manual', agent_kind: 'claude',
  permission_mode: 'tool_list', card_id: 132, card: { id: 132, title: 'Corrigir login' }, project_ref: 'tasknexus', attempt_count: 0,
  warnings: [], failure_kind: null, attempts: [], queued_at: 1765300100, started_at: null, ended_at: null,
  retry_max: 0, next_attempt_at: null, chain_depth: 0, parent_run_id: null, repeat_count: 0, trigger_detail: {},
  main_outcome: null, on_finish_state: null, attention_at: null, ...extra,
})

// A run that failed with a passing error and waits for its next attempt (3 attempts allowed, 1 done).
export const waitingRun = (extra = {}) => run({
  id: 'run-wait', status: 'waiting_retry', trigger_source: 'card_event', attempt_count: 1, retry_max: 2, next_attempt_at: 1765303000,
  failure_kind: null, attempts: [{ attempt_no: 1, agent_id: 'claude-main', status: 'failed', error_kind: 'rate_limited', resets_at: 1765302940 }],
  trigger_detail: { event: 'entered_column', from_column: 'doing', to_column: 'review', field: null, cause_run_id: null }, ...extra,
})
