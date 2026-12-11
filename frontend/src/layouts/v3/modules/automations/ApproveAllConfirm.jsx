import { useState } from 'react'
import Button from '../../components/Button/Button.jsx'
import Dialog, { DialogIcon } from '../../components/Dialog/Dialog.jsx'

const TITLE_ID = 'v3-auto-approveall-title'

// The confirmation that "Aprovar tudo" needs every time it is turned on (an alertdialog: it interrupts, asks for a
// decision about a risk). The focus starts on "Cancelar"; Esc and the backdrop cancel; the button that turns it on
// stays aria-disabled until the box is ticked. It describes the risk and never says "seguro".
export default function ApproveAllConfirm({ onConfirm, onCancel }) {
  const [understood, setUnderstood] = useState(false)

  return (
    <Dialog
      open
      size="narrow"
      role="alertdialog"
      title="Ligar “Aprovar tudo”?"
      titleId={TITLE_ID}
      onClose={onCancel}
      footer={(
        <>
          {!understood ? <span className="v3-type-caption v3-auto-muted" id="v3-auto-approveall-hint">Marque a caixa para continuar</span> : null}
          <span className="v3-dialog__footer-spacer" />
          <Button data-autofocus variant="secondary" onClick={onCancel}>Cancelar</Button>
          <Button
            variant="primary"
            aria-disabled={!understood || undefined}
            aria-describedby={!understood ? 'v3-auto-approveall-hint' : undefined}
            onClick={() => { if (understood) onConfirm() }}
          >
            Ligar Aprovar tudo
          </Button>
        </>
      )}
    >
      <div className="v3-callout v3-callout--warn v3-auto-strong">
        <DialogIcon name="alert" />
        <p>
          <b>O shell não fica preso à pasta do projeto.</b> Um comando pode ler ou alterar arquivos em qualquer lugar deste
          computador. O título e a descrição do card vêm de fora e podem tentar enganar o agente.
        </p>
      </div>
      <div className="v3-auto-twolists">
        <section>
          <h3 className="v3-type-label">Passa a ser aprovado sem perguntar</h3>
          <ul className="v3-type-body-sm">
            <li>editar arquivos dentro das pastas do projeto</li>
            <li>ler</li>
            <li>rodar comandos no shell (Bash e PowerShell)</li>
            <li>usar conectores liberados</li>
          </ul>
        </section>
        <section>
          <h3 className="v3-type-label">Continua negado</h3>
          <ul className="v3-type-body-sm">
            <li>arquivos fora das pastas do projeto</li>
            <li>caminhos protegidos</li>
            <li>perguntas e planos que esperariam por você</li>
          </ul>
        </section>
      </div>
      <label className="v3-auto-check v3-type-body-sm">
        <input type="checkbox" checked={understood} onChange={(event) => setUnderstood(event.target.checked)} />
        Entendi que o shell não fica preso à pasta do projeto.
      </label>
    </Dialog>
  )
}
