// Shared test data of the module Automações: the capabilities answer of contract C4, an automation and a run.
export const CAPABILITIES = {
  agents: [
    { id: 'claude-main', name: 'Claude', kind: 'claude', available: true },
    { id: 'codex', name: 'codex', kind: 'codex', available: false, reason: 'agent_kind_unsupported' },
    { id: 'pwsh', name: 'terminal', kind: 'terminal', available: false, reason: 'agent_kind_unsupported' },
  ],
  capabilities: {
    claude: {
      agent_kind: 'claude', panel: 'chat', tool_allowlist: true, approve_all: true, slash_commands: true, template_mode: 'inline_data',
      max_duration_required: false, idle_end: false, never_waits_for_approval: 'guaranteed',
      limits: { max_duration_seconds: { min: 60, max: 21600, default: 7200 } },
    },
    codex: {
      agent_kind: 'codex', panel: 'terminal', tool_allowlist: false, approve_all: false, slash_commands: false, template_mode: 'inline_data',
      max_duration_required: true, idle_end: true, never_waits_for_approval: 'sandbox',
      limits: { max_duration_seconds: { min: 60, max: 21600, default: 1800 }, idle_end_seconds: { min: 30, max: 1800, default: 180 } },
    },
    terminal: {
      agent_kind: 'terminal', panel: 'terminal', tool_allowlist: false, approve_all: false, slash_commands: false, template_mode: 'env',
      max_duration_required: true, idle_end: false, never_waits_for_approval: 'not_guaranteed',
      limits: { max_duration_seconds: { min: 60, max: 21600, default: 1800 } },
    },
  },
  variables: [
    { name: 'card.title', label: 'Nome do card', source: 'card', kind: 'free_text', env: 'TN_CARD_TITLE' },
    { name: 'card.id', label: 'Id do card', source: 'card', kind: 'controlled', env: 'TN_CARD_ID' },
    { name: 'trigger.date', label: 'Data do disparo', source: 'trigger', kind: 'controlled', env: 'TN_TRIGGER_DATE' },
  ],
  tools: [
    { name: 'Read', group: 'read', label: 'Ler arquivos dentro das pastas do projeto', needs_shell_confirmation: false },
    { name: 'Bash', group: 'shell', label: 'Rodar comandos no Bash', needs_shell_confirmation: true },
    { name: 'TaskStop', group: 'shell', label: 'Encerrar um comando em segundo plano que a própria execução abriu', needs_shell_confirmation: false },
  ],
}

export const automation = (extra = {}) => ({
  id: 7, name: 'Revisar card', product: 'board', trigger_type: 'manual', command: '/review {{card.id}}', params: [],
  agent_id: 'claude-main', agent_kind: 'claude', folder_ref: 'tasknexus', use_card_folder: true, permission_mode: 'tool_list',
  allowed_tools: ['Read'], approve_all_confirmed: false, model: null, max_duration_seconds: 7200, idle_end_seconds: null,
  enabled: true, active_runs: 0, last_run: null, ...extra,
})

export const run = (extra = {}) => ({
  id: 'run-1', automation_id: 7, automation_name: 'Revisar card', status: 'queued', trigger_source: 'manual', agent_kind: 'claude',
  permission_mode: 'tool_list', card_id: 132, card: { id: 132, title: 'Corrigir login' }, project_ref: 'tasknexus', attempt_count: 0,
  warnings: [], failure_kind: null, attempts: [], queued_at: 1765300100, started_at: null, ended_at: null, ...extra,
})
