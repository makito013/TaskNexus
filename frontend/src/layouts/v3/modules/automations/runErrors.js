import { reasonText } from './runReasons.js'

// What the server's refusal of a "Rodar agora" (or a save) says to the person, by `code`. A code that is a reason code
// of a run uses that text; the rest are the refusals of the request itself. The detail of the server is the fallback
// (it is already short and never carries the text of a card).
const REFUSALS = {
  card_required: () => 'Este comando usa dados de um card. Escolha um card.',
  card_not_found: () => 'Esse card não existe mais. Escolha outro.',
  card_out_of_scope: () => 'Esse card é de outro projeto. Escolha um card do mesmo projeto da automação.',
  automation_disabled: () => 'Esta automação está desligada. Ligue para rodar.',
  automation_not_found: () => 'Esta automação não existe mais.',
  project_not_found: () => 'Esse projeto não está no cadastro.',
  column_not_found: (error) => (error.field ? 'Essa coluna não existe no Board. Escolha uma da lista.' : 'Coluna não encontrada.'),
  variable_missing: (error) => `${error.field ? `O parâmetro “${String(error.field).replace(/^params\./, '')}”` : 'Uma variável'} está sem valor.`,
  codex_project_not_trusted: () => 'O codex ainda não confia na pasta deste projeto. Abra o codex nessa pasta uma vez, aceite a confiança e rode de novo.',
  codex_cmd_not_configured: () => 'Configure o agente codex na tela de Agentes: o comando precisa ser o caminho completo do node.exe seguido do caminho do codex.js.',
}

export function describeRefusal(error) {
  const code = error?.code
  if (code && REFUSALS[code]) return REFUSALS[code](error)
  if (code && !reasonText(code).startsWith('Falhou por um motivo')) return reasonText(code)
  return error?.detail || 'Não consegui criar a execução. Nada foi alterado.'
}

// The refusals of a SAVE (POST/PUT) by `code`, in Portuguese. The detail of the server is English and for developers,
// so it is only the last resort. `field` names the input at fault (the editor puts the text on that field).
const SAVE_REFUSALS = {
  validation_error: () => 'Confira este campo.',
  tool_unknown: () => 'O servidor não reconhece uma das ferramentas da lista.',
  tool_not_allowed: () => 'Uma das ferramentas da lista não pode ser liberada numa automação.',
  capability_unsupported: () => 'Este agente não suporta o que foi escolhido aqui.',
  agent_unavailable: () => 'Este agente não está mais cadastrado.',
  agent_kind_unsupported: () => 'Este tipo de agente ainda não roda automações.',
  approve_all_not_confirmed: () => 'O Aprovar tudo precisa da confirmação.',
  shell_not_confirmed: () => 'O shell na lista de ferramentas precisa da confirmação. Salve de novo e confirme.',
  max_duration_out_of_range: () => 'O tempo máximo está fora da faixa permitida.',
  idle_end_out_of_range: () => 'O tempo parado sem avisar está fora da faixa permitida.',
  folder_not_found: () => 'Esse projeto não está no cadastro.',
  variable_unknown: () => 'Há uma variável desconhecida no comando.',
  variable_not_allowed_for_terminal: () => 'Variáveis {{…}} não valem no terminal. Use $env:TN_…',
  variable_not_allowed_in_command_name: () => 'O nome do comando não pode ser uma variável.',
  command_not_found: () => 'Esse comando não existe neste projeto.',
  command_not_dispatchable: () => 'Esse comando não é um que o TaskNexus executa.',
  model_not_allowed: () => 'Esse modelo não está liberado.',
  trigger_unavailable: () => 'Só o disparo “Rodar agora” existe nesta versão.',
  automation_not_found: () => 'Esta automação não existe mais.',
}

// -> { field, message } of a refused save.
export function describeSaveRefusal(error) {
  const code = error?.code
  const build = code ? SAVE_REFUSALS[code] : null
  return { field: error?.field ?? null, message: build ? build(error) : (error?.detail || 'Não consegui salvar. Nada foi alterado.') }
}
