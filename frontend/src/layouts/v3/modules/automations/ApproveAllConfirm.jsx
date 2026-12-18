import { useState } from 'react'
import Button from '../../components/Button/Button.jsx'
import Dialog, { DialogIcon } from '../../components/Dialog/Dialog.jsx'

const TITLE_ID = 'v3-auto-approveall-title'

// The confirmation that "Aprovar tudo" needs every time it is turned on (an alertdialog: it interrupts, asks for a
// decision about a risk). The focus starts on "Cancelar"; Esc and the backdrop cancel; the button that turns it on
// stays aria-disabled until the box is ticked. It describes the risk and never says "seguro".
//   unrestrictedAgent: the name of an agent the TaskNexus does not filter (the Antigravity, lot 3.5 F5): nothing stays
//   denied, so the lists of Claude would be false and the dialog says what that agent does instead.
export default function ApproveAllConfirm({ onConfirm, onCancel, unrestrictedAgent = null }) {
  const [understood, setUnderstood] = useState(false)
  if (unrestrictedAgent) {
    return (
      <Dialog
        open
        size="narrow"
        role="alertdialog"
        title="Confirmar a permissão total?"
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
              Confirmar permissão total
            </Button>
          </>
        )}
      >
        <div className="v3-callout v3-callout--warn v3-auto-strong">
          <DialogIcon name="alert" />
          <p>
            <b>O {unrestrictedAgent} roda sem pedir confirmação e pode agir fora da pasta da execução.</b> O TaskNexus não
            nega nada do que ele fizer. O título e a descrição do card vêm de fora e podem tentar enganar o agente.
          </p>
        </div>
        <label className="v3-auto-check v3-type-body-sm">
          <input type="checkbox" checked={understood} onChange={(event) => setUnderstood(event.target.checked)} />
          Entendi que o {unrestrictedAgent} não fica preso à pasta da execução.
        </label>
      </Dialog>
    )
  }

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
          <b>O agente não fica preso à pasta da execução.</b> Ele pode fazer qualquer coisa neste computador e nas contas
          conectadas. O título e a descrição do card vêm de fora e podem tentar enganar o agente.
        </p>
      </div>
      <div className="v3-auto-twolists">
        <section>
          <h3 className="v3-type-label">Passa a ser aprovado sem perguntar</h3>
          <ul className="v3-type-body-sm">
            <li>qualquer ferramenta, incluindo subagentes, skills e web</li>
            <li>ler e alterar arquivos em qualquer lugar deste computador, inclusive caminhos protegidos</li>
            <li>rodar comandos no shell (Bash e PowerShell)</li>
            <li>usar todos os conectores da conta</li>
          </ul>
        </section>
        <section>
          <h3 className="v3-type-label">Continua sem resposta</h3>
          <ul className="v3-type-body-sm">
            <li>perguntas e planos que esperariam por você</li>
          </ul>
        </section>
      </div>
      <label className="v3-auto-check v3-type-body-sm">
        <input type="checkbox" checked={understood} onChange={(event) => setUnderstood(event.target.checked)} />
        Entendi que o agente não fica preso à pasta da execução.
      </label>
    </Dialog>
  )
}
