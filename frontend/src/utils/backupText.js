// The words of the backup, shared by the settings of the V2 and of the V3.

export const MIN_PASSWORD_LENGTH = 8
export const MAX_UPLOAD_BYTES = 2 * 2 ** 30

const COUNT_LABELS = [
  ['cards', 'Cards'], ['tasks', 'Tarefas'], ['workspaces', 'Clientes'], ['projects', 'Projetos'], ['chats', 'Chats'],
  ['automations', 'Automações'], ['agents', 'Agentes'],
]
const PATH_KINDS = [
  ['projects', 'projeto', 'projetos'], ['chats', 'chat', 'chats'], ['agents', 'agente', 'agentes'],
  ['settings', 'configuração', 'configurações'],
]
const OS_NAMES = { windows: 'Windows', macos: 'macOS', linux: 'Linux' }

export const EXPORT_INTRO = 'Gera um arquivo com cards, tarefas, projetos, chats, automações, agentes e arquivos de cards.'
export const EXPORT_PRIVACY = 'A senha protege só os tokens e as chaves. Textos de cards e conversas vão sem proteção: guarde o arquivo em lugar seguro. Sem a senha, os tokens não podem ser recuperados.'
export const IMPORT_INTRO = 'Substitui os dados deste TaskNexus pelos do arquivo, depois que o servidor reiniciar. Importe só backups em que você confia: eles trazem comandos de agentes.'
export const IMPORT_PASSWORD_HELP = 'Sem a senha certa, tudo é importado menos os tokens dos agentes.'
export const DOWNLOAD_STARTED = 'O download começou. O arquivo já não fica no servidor; para baixar de novo, gere outro backup.'
export const REPLACE_WARNING = 'Os dados atuais deste TaskNexus serão trocados pelos do backup quando o servidor reiniciar.'
export const REPLACE_COPY = 'Uma cópia dos dados atuais fica no servidor, na pasta de backups. O que for criado até o reinício fica só nessa cópia.'
export const LAST_IMPORT_TITLE = 'Falta concluir a última importação.'
export const FAILED_IMPORT_TITLE = 'A última importação não pôde ser aplicada.'
export const FAILED_IMPORT_TEXT = 'Os dados anteriores continuam em uso. Para tentar de novo, envie o backup outra vez. A causa está no log do servidor.'
export const RESTART_FALLBACK = 'Reinicie o servidor (deploy) para aplicar a importação.'
export const MAPPING_HELP = 'Diga onde cada pasta fica neste computador. Em branco, o caminho continua como está no backup.'

const plural = (count, one, many) => `${count} ${count === 1 ? one : many}`

// { password?, repeat? }: the errors of the two password fields of an export.
export function passwordErrors(password, repeat) {
  // By code point, like the server counts.
  if ([...password].length < MIN_PASSWORD_LENGTH) return { password: `Use pelo menos ${MIN_PASSWORD_LENGTH} caracteres.` }
  if (password !== repeat) return { repeat: 'As senhas não são iguais.' }
  return {}
}

export const countRows = (counts) => COUNT_LABELS.map(([key, label]) => [label, counts[key] ?? 0])

export const pathItemsText = (items) => PATH_KINDS
  .filter(([kind]) => items[kind] > 0)
  .map(([kind, one, many]) => plural(items[kind], one, many))
  .join(', ')

export function originText({ app_version: version, created_at: createdAt, source }) {
  const date = new Date(createdAt)
  const when = Number.isNaN(date.getTime()) ? createdAt : date.toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' })
  return `TaskNexus ${version}, ${OS_NAMES[source.os] ?? source.os}, feito em ${when}.`
}

export const exportMissingText = (count) => (
  `${plural(count, 'arquivo de card não existe', 'arquivos de cards não existem')} mais no disco e não ${count === 1 ? 'entrou' : 'entraram'} no backup.`
)

// What the import did to the automations, so nothing starts by itself on the other side. It must be seen before and
// after the confirmation.
export function automationNotices({ ended_runs: runs, disabled_automations: disabled }) {
  const notices = []
  if (disabled > 0) {
    notices.push(disabled === 1
      ? '1 automação com gatilho vem desligada. Religue-a em Automações se quiser usar.'
      : `${disabled} automações com gatilho vêm desligadas. Religue em Automações as que quiser usar.`)
  }
  if (runs > 0) {
    notices.push(runs === 1
      ? '1 execução que não tinha terminado vem encerrada.'
      : `${runs} execuções que não tinham terminado vêm encerradas.`)
  }
  return notices
}

// What is left to do by hand when the secrets did not come: in the review, after confirming and after the restart.
export function reconfigureNotices({ secrets_status: status, agents_to_reconfigure: agents }) {
  if (status === 'ok') return []
  const notices = []
  if (agents?.length > 0) {
    notices.push(`Reconfigure os tokens e as variáveis na tela de Agentes, no layout V2: ${agents.map((agent) => agent.name).join(', ')}.`)
  }
  notices.push('Ative de novo as notificações em cada celular ou navegador: a chave delas muda com esta importação.')
  return notices
}

// Everything to know before confirming, the most important first.
export function reviewNotices(review) {
  const notices = []
  if (review.secrets_status === 'wrong_password') {
    notices.push('A senha não confere: os tokens dos agentes não serão importados. Volte para tentar outra senha, ou siga e reconfigure os agentes depois.')
  }
  if (review.secrets_status === 'absent') notices.push('Este backup não tem tokens de agentes.')
  notices.push(...reconfigureNotices(review), ...automationNotices(review))
  if (review.missing_files > 0) {
    notices.push(`${plural(review.missing_files, 'arquivo de card já não existia', 'arquivos de cards já não existiam')} na origem.`)
  }
  return notices
}
