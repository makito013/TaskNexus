import Button from '../../components/Button/Button.jsx'
import Dialog from '../../components/Dialog/Dialog.jsx'

const TITLE_ID = 'dlg-clear-chats-title'

const chatsWord = (count) => (count === 1 ? '1 chat' : `${count} chats`)

// "Limpar conversas" of a folder: ends every chat of it. The focus starts on Cancelar (ending is the destructive choice).
// The caller owns the requests; `failedCount` > 0 says how many could not be ended (the rest are already gone).
//   folderName    the folder, named in the title
//   projectName   its project, when the list mixes projects ("Todos": two folders may share a name); null otherwise
//   count         how many chats will be ended (every chat of the folder, whatever the search and the filters show)
export default function ClearChatsDialog({ folderName, projectName = null, count, busy = false, failedCount = 0, onConfirm, onClose }) {
  const where = projectName ? `${folderName} (${projectName})` : folderName
  return (
    <Dialog
      open
      size="narrow"
      title={`Limpar as conversas de ${where}?`}
      titleId={TITLE_ID}
      onClose={onClose}
      footer={(
        <>
          {failedCount > 0
            ? <p className="v3-dialog__why" role="alert">{`Não foi possível encerrar ${chatsWord(failedCount)}. Tente de novo.`}</p>
            : <span className="v3-dialog__footer-spacer" />}
          <Button data-autofocus onClick={onClose}>Cancelar</Button>
          <Button
            className="v3-chat-danger-button"
            aria-busy={busy ? 'true' : undefined}
            aria-disabled={busy ? 'true' : undefined}
            onClick={() => !busy && onConfirm()}
          >
            {busy ? 'Limpando…' : 'Limpar conversas'}
          </Button>
        </>
      )}
    >
      <p className="v3-type-body-sm">
        {`Encerra ${chatsWord(count)} desta pasta, mesmo os que a busca ou os filtros escondem. O histórico some da lista.`}
      </p>
    </Dialog>
  )
}
