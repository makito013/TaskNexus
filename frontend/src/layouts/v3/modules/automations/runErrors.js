import { projectLabel, reasonText } from './runReasons.js'

// What the server's refusal of a "Rodar agora" (or a save) says to the person, by `code`. A code that is a reason code
// of a run uses that text; the rest are the refusals of the request itself. The detail of the server is the fallback
// (it is already short and never carries the text of a card).
const REFUSALS = {
  card_required: () => 'Escolha um card: a automação precisa dele para rodar.',
  card_not_found: () => 'Esse card não existe mais. Escolha outro.',
  card_out_of_scope: () => 'Esse card está fora do escopo desta automação. Escolha um card do mesmo workspace.',
  card_folder_unavailable: (error, project) => (project
    ? `O card não tem pasta. Confira na tela Projetos se a pasta “${project}” existe e rode de novo.`
    : 'O card não tem pasta. Confira na tela Projetos se a pasta do card existe.'),
  automation_disabled: () => 'Esta automação está desligada. Ligue para rodar.',
  automation_not_found: () => 'Esta automação não existe mais.',
  project_not_found: () => 'Essa pasta não está no cadastro.',
  column_not_found: (error) => (error.field ? 'Essa coluna não existe no Board. Escolha uma da lista.' : 'Coluna não encontrada.'),
  variable_missing: (error) => (error.field === 'card.previous_column'
    ? 'Este comando usa a “Coluna anterior”, que só existe quando um card é movido de verdade. “Rodar agora” não tem essa informação.'
    : `${error.field ? `O parâmetro “${String(error.field).replace(/^params\./, '')}”` : 'Uma variável'} está sem valor.`),
  codex_project_not_trusted: (error, project) => (project
    ? `O codex ainda não confia na pasta “${project}”. Abra o codex nessa pasta uma vez, aceite a confiança e rode de novo.`
    : 'O codex ainda não confia nesta pasta. Abra o codex nessa pasta uma vez, aceite a confiança e rode de novo.'),
  codex_cmd_not_configured: () => 'Configure o agente codex na tela de Agentes: o comando precisa ser o caminho completo do node.exe seguido do caminho do codex.js.',
}

// `projectName(key)` names the project the refusal carries (`project_ref`, never a path); without it, the key.
export function describeRefusal(error, { projectName = null } = {}) {
  const code = error?.code
  const project = projectLabel(error?.body?.project_ref ?? error?.project_ref ?? null, projectName)
  if (code && REFUSALS[code]) return REFUSALS[code](error, project)
  if (code && !reasonText(code).startsWith('Falhou por um motivo')) return reasonText(code)
  return error?.detail || 'Não consegui criar a execução. Nada foi alterado.'
}

// The refusals of a SAVE (POST/PUT) by `code`, in Portuguese. The detail of the server is English and for developers,
// so it is only the last resort. `field` names the input at fault (the editor puts the text on that field).
const SAVE_REFUSALS = {
  validation_error: () => 'Confira este campo.',
  tool_unknown: () => 'O servidor não reconhece uma das ferramentas da lista.',
  tool_not_allowed: () => 'Uma das ferramentas da lista não pode ser liberada numa automação.',
  capability_unsupported: (error) => {
    if (error.field === 'permission_mode') return 'Este agente só roda com permissão total confirmada.'
    if (error.field === 'allowed_tools') return 'Este agente não aceita a lista de ferramentas.'
    return 'Este agente não suporta o que foi escolhido aqui.'
  },
  agent_unavailable: () => 'Este agente não está mais cadastrado.',
  agent_kind_unsupported: () => 'Este tipo de agente ainda não roda automações.',
  approve_all_not_confirmed: () => 'O Aprovar tudo precisa da confirmação.',
  max_duration_out_of_range: () => 'O tempo máximo está fora da faixa permitida.',
  idle_end_out_of_range: () => 'O tempo parado sem avisar está fora da faixa permitida.',
  folder_not_found: () => 'Essa pasta não está no cadastro.',
  // Lot 3.5 (contract C19.2): a fixed project, or a trigger without a card, needs the project chosen.
  folder_required: () => 'Escolha a pasta.',
  variable_unknown: () => 'Há uma variável desconhecida no comando.',
  variable_not_allowed_for_terminal: () => 'Variáveis {{…}} não valem no terminal. Use $env:TN_…',
  variable_not_allowed_in_command_name: () => 'O nome do comando não pode ser uma variável.',
  command_not_found: () => 'Esse comando não existe nesta pasta.',
  command_not_dispatchable: () => 'Esse comando não é um que o TaskNexus executa.',
  model_not_allowed: () => 'Esse modelo não está liberado.',
  trigger_unavailable: () => 'Este gatilho não está disponível neste servidor.',
  trigger_config_invalid: () => 'Escolha a coluna ou o campo que dispara a automação.',
  column_not_found: () => 'Essa coluna não existe no Board. Escolha uma da lista.',
  field_not_allowed: () => 'Esse campo não pode ser usado como gatilho.',
  variable_not_available_for_trigger: () => 'Esta variável não existe neste gatilho. Remova-a do comando ou escolha um gatilho de movimento.',
  param_value_required: () => 'Este parâmetro precisa de um valor guardado: a automação dispara sozinha e ninguém vai digitá-lo.',
  on_finish_invalid: () => 'Confira o que acontece ao finalizar.',
  // Phase 3: the time triggers. The field says which control is at fault (the editor puts the text there).
  schedule_invalid: (error) => (error.field === 'trigger_config.weekdays' ? 'Marque pelo menos um dia.'
    : error.field === 'trigger_config.columns' ? 'Confira as colunas do filtro.'
      : error.field === 'trigger_config.every_minutes' ? 'O intervalo máximo é de 7 dias.'
        : 'Complete a regra de horário.'),
  schedule_time_invalid: (error) => (error.field === 'trigger_config.date' ? 'Informe uma data e uma hora válidas.' : 'Informe uma hora válida.'),
  schedule_interval_too_short: () => 'O intervalo mínimo é de 10 minutos.',
  schedule_in_past: () => 'Esse instante já passou. Escolha uma data e hora no futuro.',
  on_finish_requires_card: () => 'Sem card, não dá para mover o card.',
  on_finish_move_conflict: () => 'Escolha um destino só ou um destino conforme as perguntas, não os dois.',
  pause_open_destination_conflict: () => 'Com a pausa ligada não há destino para quando houver pergunta: o card fica onde está.',
  start_column_is_done: () => 'O card não pode ir para a coluna de concluídos ao iniciar. Escolha outra.',
  timezone_unavailable: () => 'O fuso do servidor não está disponível; a automação fica sem agendamento.',
  timezone_invalid: () => 'Esse fuso não existe. Use o formato Região/Cidade, como America/Sao_Paulo.',
  tzdata_missing: () => 'O servidor está sem o pacote de fusos horários (tzdata). Instale o pacote no servidor e reinicie.',
  retry_max_out_of_range: () => 'De 0 a 20.',
  max_concurrent_runs_out_of_range: () => 'Use de 1 até o teto do servidor, ou deixe vazio.',
  automation_not_found: () => 'Esta automação não existe mais.',
}

// -> { field, message } of a refused save.
export function describeSaveRefusal(error) {
  const code = error?.code
  const build = code ? SAVE_REFUSALS[code] : null
  return { code: code ?? null, field: error?.field ?? null, message: build ? build(error) : (error?.detail || 'Não consegui salvar. Nada foi alterado.') }
}
