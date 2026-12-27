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

  gridPlaceholder: 'Os chats desta grade aparecem aqui em uma próxima atualização.',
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

  waitingLoading: 'Carregando quem espera você…',
  waitingEmpty: 'Ninguém está esperando você.',
  waitingFailed: 'Não consegui ver quem espera você.',
  waitingPartial: 'Esta lista pode estar incompleta.',
  waitingUpdated: 'Lista atualizada.',
  see: 'Ver',
  seeLabel: (name) => `Ver ${name}`,
}
