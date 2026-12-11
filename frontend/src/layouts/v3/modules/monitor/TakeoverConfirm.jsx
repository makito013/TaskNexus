import Button from '../../components/Button/Button.jsx'
import Dialog from '../../components/Dialog/Dialog.jsx'

// "Assumir este terminal?" (an alertdialog: taking the terminal cuts the other device off). The focus starts on
// "Cancelar"; Esc and the backdrop cancel.
export default function TakeoverConfirm({ titleId, onConfirm, onCancel }) {
  return (
    <Dialog
      open
      size="narrow"
      role="alertdialog"
      title="Assumir este terminal?"
      titleId={titleId}
      onClose={onCancel}
      footer={(
        <>
          <span className="v3-dialog__footer-spacer" />
          <Button data-autofocus variant="secondary" onClick={onCancel}>Cancelar</Button>
          <Button variant="primary" onClick={onConfirm}>Assumir</Button>
        </>
      )}
    >
      <p className="v3-type-body-sm">O outro aparelho deixa de receber a saída e o terminal passa a ter o tamanho deste painel.</p>
    </Dialog>
  )
}
