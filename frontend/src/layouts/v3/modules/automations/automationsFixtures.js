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
    // Lot 3.5 F5: the Antigravity (`agy`), one task per process, only with a confirmed "Aprovar tudo" (C23.3).
    gemini: {
      agent_kind: 'gemini', panel: 'terminal', tool_allowlist: false, approve_all: true, approve_all_required: true, slash_commands: false,
      template_mode: 'inline_data', send_followup: false, structured_rate_limit: false, max_duration_required: true, idle_end: false,
      never_waits_for_approval: 'guaranteed',
      limits: { max_duration_seconds: { min: 60, max: 21600, default: 1800 } },
    },
  },
  variables: [
    { name: 'card.title', label: 'Nome do card', source: 'card', kind: 'free_text', env: 'TN_CARD_TITLE' },
    { name: 'card.id', label: 'Id do card', source: 'card', kind: 'controlled', env: 'TN_CARD_ID' },
    { name: 'card.previous_column', label: 'Coluna anterior do card', source: 'card', kind: 'controlled', env: 'TN_CARD_PREVIOUS_COLUMN' },
    { name: 'trigger.date', label: 'Data do disparo', source: 'trigger', kind: 'controlled', env: 'TN_TRIGGER_DATE' },
    { name: 'run.id', label: 'Id da execução', source: 'run', kind: 'controlled', env: 'TN_RUN_ID' },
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
    // Phase 3 (contract C17, answered by the instance of the B9): the kinds without a card share `schedule`; `before_due` has its own.
    { event: 'schedule', needs: null, required: false, variables: ['trigger.date', 'run.id'] },
    { event: 'before_due', needs: null, required: false, variables: ['card.title', 'card.id', 'trigger.date', 'run.id'] },
  ],
  schedule_kinds: ['once', 'interval', 'daily', 'weekly', 'before_due'],
  trigger_fields: ['titulo', 'descricao', 'tipo', 'prioridade', 'prazo', 'projeto_id'],
  codex_lossy_chars_hint: { range: 'outside U+0000-U+00FF', examples: ['—', '–', '“', '”', '‘', '’', '…', '•', '€', '✓', '→'] },
  limits: {
    retry_max: { min: 0, max: 20, default: 6 },
    max_concurrent_runs: { min: 1, max: 3 },
    chain: { max_depth: 3, max_fires_per_hour: 3, queue_max: 20, event_delay_seconds: 5 },
    on_finish_custom_max_chars: { claude: 20000, codex: 4000 },
    param_value_max_chars: 2000,
    schedule: {
      interval_minutes: { min: 10, max: 10080 }, days_before: { min: 0, max: 365 }, preview_count: 5, pending_max: 200,
      missed_window_seconds: 86400, default_at: '09:00',
    },
  },
  reason_codes: [],
  // Lot 3.5, F3 (ADR-AUT-33): the enabled models of the chat catalog, in its order (null when the server could not read it).
  models: [
    { value: 'opus', display_name: 'Opus' },
    { value: 'sonnet', display_name: 'Sonnet' },
    { value: 'haiku', display_name: 'Haiku' },
  ],
  warning_codes: ['tools_denied', 'retries_exhausted', 'move_skipped', 'on_finish_failed', 'on_finish_interrupted', 'on_finish_tools_denied', 'notify_unavailable', 'agent_switched', 'slash_command_unknown', 'conversation_restarted'],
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
  trigger_config: {}, on_finish: {}, retry_max: 0, max_concurrent_runs: null, fire_count: 0, last_fired_at: null, dedup_discarded_count: 0, waiting_runs: 0, problems: [],
  ...extra,
})

// An automation fired by a card entering the column "review".
export const eventAutomation = (extra = {}) => automation({
  id: 9, name: 'Revisar ao entrar em Review', trigger_type: 'card_event', trigger_config: { event: 'entered_column', column: 'review' },
  command: 'Revise {{card.title}} (veio de {{card.previous_column}})', enabled: false, retry_max: 1, ...extra,
})

// The chat the server says "Abrir chat" goes to: the one of the last attempt that opened one.
const lastChatKey = (attempts = []) => [...attempts].reverse().find((attempt) => attempt.chat_session_key)?.chat_session_key ?? null

export const run = (extra = {}) => ({
  id: 'run-1', automation_id: 7, automation_name: 'Revisar card', status: 'queued', trigger_source: 'manual', agent_kind: 'claude',
  permission_mode: 'tool_list', card_id: 132, card: { id: 132, title: 'Corrigir login' }, project_ref: 'tasknexus', attempt_count: 0,
  warnings: [], failure_kind: null, attempts: [], queued_at: 1765300100, started_at: null, ended_at: null,
  retry_max: 0, next_attempt_at: null, chain_depth: 0, parent_run_id: null, repeat_count: 0, trigger_detail: {},
  main_outcome: null, on_finish_state: null, attention_at: null, limit_waits: 0, limit_wait: false, waiting_for_chat: false,
  resumes_chat: false, chat_session_key: lastChatKey(extra.attempts), ...extra,
})

// A run that failed with a passing error and waits for its next attempt (3 attempts allowed, 1 done).
export const waitingRun = (extra = {}) => run({
  id: 'run-wait', status: 'waiting_retry', trigger_source: 'card_event', attempt_count: 1, retry_max: 2, next_attempt_at: 1765303000,
  failure_kind: null, attempts: [{ attempt_no: 1, agent_id: 'claude-main', status: 'failed', error_kind: 'process_exited' }],
  trigger_detail: { event: 'entered_column', from_column: 'doing', to_column: 'review', field: null, cause_run_id: null }, ...extra,
})

// A run refused by the usage limit, waiting for it to end in the chat it was in: no try was spent.
export const limitWaitRun = (extra = {}) => waitingRun({
  id: 'run-limit', retry_max: 0, tries_used: 0, limit_waits: 1, limit_wait: true, resumes_chat: true,
  attempts: [{ attempt_no: 1, agent_id: 'claude-main', status: 'failed', error_kind: 'rate_limited', resets_at: 1765302940, chat_session_key: 'chat-1' }],
  ...extra,
})

// -- phase 3: time triggers (shapes answered by the instance of the B9, `live-p3/b9-*.json`) -------------------------------

export const SCHEDULE_INFO = {
  server_now: 1797178018.04,
  timezone: { name: 'America/Sao_Paulo', source: 'detected', detected_windows_id: 'E. South America Standard Time', status: 'ok', offset_mismatch: false },
  limits: {
    interval_minutes: { min: 10, max: 10080 }, days_before: { min: 0, max: 365 }, preview_count: 5, pending_max: 200,
    missed_window_seconds: 86400, default_at: '09:00',
  },
}

const SCHEDULE_CONFIGS = {
  once: { kind: 'once', date: '2026-12-25', at: '09:00', skip_missed: false },
  interval: { kind: 'interval', every_minutes: 30, skip_missed: false },
  daily: { kind: 'daily', at: '09:00', skip_missed: false },
  weekly: { kind: 'weekly', weekdays: [1, 3, 5], at: '09:00', skip_missed: false },
  before_due: { kind: 'before_due', days_before: 2, at: '09:00', skip_missed: false },
}

// An automation of a time trigger as the server answers it. `state`: armed | paused | done | problem.
export const scheduleAutomation = (kind = 'daily', extra = {}) => {
  const { schedule: scheduleExtra, ...rest } = extra
  const armed = rest.enabled !== false && !(scheduleExtra?.state && scheduleExtra.state !== 'armed')
  return automation({
    id: 20, name: `Horário ${kind}`, trigger_type: 'schedule', trigger_config: SCHEDULE_CONFIGS[kind],
    command: kind === 'before_due' ? 'Revise {{card.title}}' : 'Resuma {{trigger.date}}', use_card_folder: kind === 'before_due', enabled: false,
    schedule: {
      kind, state: armed ? 'armed' : 'paused', next_fire_at: armed ? 1797249600 : null,
      next_fire_local: armed ? '2026-12-14T09:00:00-03:00' : null, zone: kind === 'interval' ? null : 'America/Sao_Paulo',
      checked_at: armed ? 1797178018 : null, pending_count: 0, skip_missed: false, ...scheduleExtra,
    },
    ...rest,
  })
}

export const SCHEDULE_PREVIEW = {
  timezone: SCHEDULE_INFO.timezone,
  server_now: 1797178018.06,
  next: [
    { at: 1797249600, local: '2026-12-14T09:00:00-03:00', dst: 'normal' },
    { at: 1797336000, local: '2026-12-15T09:00:00-03:00', dst: 'normal' },
  ],
  cards: null,
  problems: [],
}

export const DUE_PREVIEW = {
  ...SCHEDULE_PREVIEW,
  cards: {
    count: 2,
    invalid_due_dates: 0,
    sample: [
      { id: 406, title: 'B9 prazo em 3 dias', fire_at: 1797336000, local: '2026-12-15T09:00:00-03:00' },
      { id: 407, title: 'B9 título longo título longo título longo título longo títul', fire_at: 1798459200, local: '2026-12-28T09:00:00-03:00' },
    ],
  },
}

// `activity.schedules[]` of `GET /api/monitor/activity?source=automations` (decision A: with `last_fired_at` and `last_run`).
export const ACTIVITY_SCHEDULES = [
  { automation_id: 12, name: 'Relatório diário', kind: 'daily', state: 'armed', next_fire_at: 1797249600, pending_count: 0, last_fired_at: 1797162000, last_run: { status: 'succeeded', failure_kind: null, occurrence_at: 1797162000, ended_at: 1797162030, missed_count: 0 } },
  { automation_id: 13, name: 'Revisar prazos', kind: 'before_due', state: 'armed', next_fire_at: 1797336000, pending_count: 3, last_fired_at: null, last_run: null },
]
