// The texts of the Dashboard, in one place.
export const WAITING_WIDGET_NAME = 'Esperando você'

export const isWaitingWidget = (layout) => layout?.kind === 'waiting'

export const dashboardText = {
  title: 'Dashboard',
  loading: 'Carregando o seu Dashboard…',
  loaded: 'Dashboard carregado.',
  failed: 'Não consegui carregar o Dashboard.',
  retry: 'Tentar de novo',
  retrying: 'Tentando…',

  emptyTitle: 'Monte o seu Dashboard',
  emptyBody: 'Escolha o que quer acompanhar. Dá para mudar quando quiser.',
  add: 'Adicionar',

  catalogTitle: 'Adicionar ao Dashboard',
  gridOption: 'Grade de chats',
  gridOptionHelp: 'Acompanhe chats ao vivo, lado a lado.',
  waitingOptionHelp: 'Tudo o que precisa de uma resposta sua.',
  waitingOptionTaken: 'Já está no Dashboard',
  limit: (max) => `Limite de ${max} widgets no Dashboard. Tire um para adicionar outro.`,

  nameTitle: 'Nova grade de chats',
  nameLabel: 'Nome da grade',
  cancel: 'Cancelar',
  create: 'Criar grade',
  creating: 'Criando…',
  nameEmpty: 'Digite um nome para a grade.',
  nameTooLong: (max, length) => `Use até ${max} caracteres. Este tem ${length}.`,
  nameRefused: (max) => `Use um nome de 1 a ${max} caracteres, sem caracteres invisíveis.`,
  saveFailed: 'Não consegui salvar a grade. Tente de novo.',
  addFailed: 'Não consegui adicionar. Tente de novo.',

  configure: 'Configurar',
  configureTitle: 'Configurar grade',
  save: 'Salvar',
  saving: 'Salvando…',
  originsLabel: 'Adicionar sozinho na grade',
  originName: { automations: 'Execuções de automações', projects: 'Chats de Projetos' },
  originsHelp: 'Entram os que já estão abertos e os próximos. Os que você tirar não voltam sozinhos.',
  originsNone: 'Sem nada marcado, você escolhe os chats um a um.',

  gridLoading: 'Carregando a grade…',
  gridFailed: 'Não consegui carregar a grade.',
  gridStale: 'A última atualização falhou. Tentando de novo…',
  gridEmptyAuto: 'Nada por aqui ainda. O próximo chat aberto entra sozinho.',
  gridEmpty: 'Nenhum chat nesta grade.',
  collapse: 'Recolher',
  expand: 'Expandir',
  collapseLabel: (name) => `Recolher grade ${name}`,
  expandLabel: (name) => `Expandir grade ${name}`,
  processRunning: 'Terminal manual. Abra para ver e digitar.',
  processStopped: 'Este terminal não está rodando.',
  open: 'Abrir',
  openLabel: (title) => `Abrir ${title}`,
  openElsewhere: (name) => `Este terminal está aberto na grade “${name}”.`,
  showHere: 'Mostrar aqui',
  showHereLabel: (title) => `Mostrar ${title} aqui`,
  deadHint: 'Tire o painel para limpar a grade.',
  removePanel: 'Tirar',
  removePanelLabel: (title) => `Tirar ${title} da grade`,
  removeEnded: (count) => `Tirar encerrados (${count})`,
  tray: (count) => `Sem espaço (${count})`,
  trayWaiting: (count) => `${count} esperando você`,
  panelsRemoved: (items) => (items.length === 1 ? `“${items[0].title}” saiu da grade.` : `${items.length} chats saíram da grade.`),
  panelsRemovedSpeech: (items) => `${dashboardText.panelsRemoved(items)} Para trazer de volta, use o botão Desfazer no fim da página.`,
  panelsRestored: (items) => (items.length === 1 ? `“${items[0].title}” voltou para a grade.` : `${items.length} chats voltaram para a grade.`),
  // What came back of `items`: `waiting` of them found no seat and `gone` had already ended.
  panelsBack: (items, { waiting, gone }) => {
    if (items.length === 1) {
      if (gone) return `“${items[0].title}” já foi encerrado e não voltou para a grade.`
      if (waiting) return `“${items[0].title}” voltou para Sem espaço: a grade está cheia.`
      return dashboardText.panelsRestored(items)
    }
    const back = items.length - gone
    if (back === 0) return 'Os chats já foram encerrados e não voltaram para a grade.'
    return [
      back === 1 ? '1 chat voltou para a grade.' : `${back} chats voltaram para a grade.`,
      dashboardText.wentToTray(waiting),
      gone === 0 ? null : `${gone} já ${gone === 1 ? 'encerrado não voltou' : 'encerrados não voltaram'}.`,
    ].filter(Boolean).join(' ')
  },
  wentToTray: (count) => (count === 0 ? null : `${count} ${count === 1 ? 'foi' : 'foram'} para Sem espaço: a grade está cheia.`),
  panelsAdded: (asked, { waiting, gone }) => {
    const added = asked - gone
    if (added === 0) return asked === 1 ? 'Esse chat já foi encerrado e não foi adicionado.' : 'Os chats já foram encerrados e nada foi adicionado.'
    return [
      dashboardText.chatsAdded(added),
      dashboardText.wentToTray(waiting),
      gone === 0 ? null : `${gone} já ${gone === 1 ? 'encerrado ficou de fora' : 'encerrados ficaram de fora'}.`,
    ].filter(Boolean).join(' ')
  },
  panelsRemoveFailed: 'Não consegui tirar. Tente de novo.',
  panelsUndoFailed: (items) => (items.length === 1 ? `Não consegui trazer “${items[0].title}” de volta. Tente de novo.` : 'Não consegui trazer os chats de volta. Tente de novo.'),
  panelsUndoGone: 'Esta grade não está mais no Dashboard.',
  addChats: 'Adicionar chats',
  searchChats: 'Buscar por chat ou projeto',
  candidatesLoading: 'Carregando os chats…',
  candidatesEmpty: 'Nenhum chat aberto agora.',
  candidatesNoMatch: 'Nenhum chat ou projeto com esse nome.',
  candidatesFailed: 'Não consegui carregar os chats.',
  alreadyInGrid: 'Já está na grade',
  goToTray: (count) => `${count} ${count === 1 ? 'vai' : 'vão'} para Sem espaço.`,
  addSelected: (count) => `Adicionar (${count})`,
  adding: 'Adicionando…',
  chatsAdded: (count) => (count === 1 ? '1 chat adicionado à grade.' : `${count} chats adicionados à grade.`),
  takenOut: (count) => `Tirados desta grade (${count})`,
  takenOutFailed: 'Não consegui carregar os tirados desta grade.',
  bringBack: 'Voltar para a grade',
  bringBackLabel: (title) => `Voltar ${title} para a grade`,
  broughtBack: (title) => `“${title}” voltou para a grade.`,
  swap: 'Trocar por um painel',
  swapLabel: (title) => `Trocar ${title} por um painel`,
  swapQuestion: (title) => `Qual painel sai para “${title}” entrar?`,
  swapWithLabel: (outgoing, incoming) => `Tirar ${outgoing} da tela e mostrar ${incoming}`,
  swapped: (incoming, outgoing) => `“${incoming}” entrou no lugar de “${outgoing}”, que foi para Sem espaço.`,
  swapFailed: 'Não consegui trocar. Tente de novo.',
  chatEntered: (title, grid) => `“${title}” entrou na grade “${grid}”.`,
  chatsEntered: (count, grid) => `${count} chats entraram na grade “${grid}”.`,
  chatEnded: (title) => `“${title}” foi encerrado e saiu da grade.`,
  menuLabel: (name) => `Opções de ${name}`,
  moveUp: 'Mover para cima',
  moveDown: 'Mover para baixo',
  take: 'Tirar do Dashboard',
  undo: 'Desfazer',

  added: (name) => `“${name}” entrou no Dashboard.`,
  alreadyThere: `“${WAITING_WIDGET_NAME}” já está no Dashboard.`,
  moved: (name, position, total) => `“${name}” foi para a posição ${position} de ${total}.`,
  removed: (layout) => (isWaitingWidget(layout) ? `“${layout.name}” saiu do Dashboard.` : `Grade “${layout.name}” saiu do Dashboard.`),
  removedSpeech: (layout) => `${dashboardText.removed(layout)} Para trazer de volta, use o botão Desfazer no fim da página.`,
  restored: (name) => `“${name}” voltou para o Dashboard.`,
  changedElsewhere: (name) => `“${name}” mudou em outro aparelho. Confira e tire de novo.`,
  goneElsewhere: (name) => `“${name}” já tinha saído em outro aparelho.`,
  moveFailed: 'Não consegui mover. Tente de novo.',
  removeFailed: 'Não consegui tirar. Tente de novo.',
  undoFailed: (name) => `Não consegui trazer “${name}” de volta. Tente de novo.`,
  undoFull: (name, max) => `Não deu para trazer “${name}” de volta: já há ${max} widgets. Tire um e toque em Desfazer.`,

  missingRunLabel: 'Execução fora do Dashboard',
  missingRun: (title) => (title ? `“${title}” não está em nenhuma grade.` : 'Esta execução não está em nenhuma grade.'),
  addToNewGrid: 'Criar grade com esta execução',
  missingRunFailed: 'Não consegui ver se ela ainda está aberta.',
  addToGrid: (name) => `Adicionar à grade “${name}”`,
  seeInRuns: 'Ver em Execuções',
  close: 'Fechar',

  savedLabel: 'Grades dos monitores antigos',
  savedFound: (count) => (count === 1
    ? 'Você tem 1 grade salva nos monitores antigos, que agora são o Dashboard.'
    : `Você tem ${count} grades salvas nos monitores antigos, que agora são o Dashboard.`),
  savedName: (grid) => `${grid.name} (${grid.source === 'automations' ? 'Automações' : grid.workspace_key}) · ${grid.panel_count} ${grid.panel_count === 1 ? 'painel' : 'painéis'}`,
  savedRoom: (room, max) => (room === 0
    ? `O Dashboard já tem ${max} widgets. Tire um para trazer uma grade.`
    : `${room === 1 ? 'Só cabe 1' : `Só cabem ${room}`} agora: o Dashboard tem até ${max} widgets. O resto continua salvo.`),
  savedBring: 'Trazer para o Dashboard',
  savedDiscard: 'Descartar',
  savedDiscardQuestion: (count) => (count === 1 ? 'Descartar esta grade? Não dá para desfazer. Os chats dela continuam abertos.' : `Descartar as ${count} grades? Não dá para desfazer. Os chats delas continuam abertos.`),
  savedBringFailed: 'Não consegui trazer as grades. Tente de novo.',
  savedDiscardFailed: 'Não consegui descartar as grades. Tente de novo.',
  savedBrought: (count, left) => [
    count === 1 ? '1 grade veio para o Dashboard.' : `${count} grades vieram para o Dashboard.`,
    left === 0 ? null : `${left} ${left === 1 ? 'não coube e continua salva' : 'não couberam e continuam salvas'}.`,
  ].filter(Boolean).join(' '),
  savedDiscarded: (left) => (left === 0 ? 'Grades antigas descartadas.' : 'Grades antigas descartadas. Ficou o que mudou enquanto você decidia.'),

  waitingLoading: 'Carregando quem espera você…',
  waitingEmpty: 'Ninguém está esperando você.',
  waitingFailed: 'Não consegui ver quem espera você.',
  waitingPartial: 'Esta lista pode estar incompleta.',
  waitingUpdated: 'Lista atualizada.',
  see: 'Ver',
  seeLabel: (name) => `Ver ${name}`,
}
