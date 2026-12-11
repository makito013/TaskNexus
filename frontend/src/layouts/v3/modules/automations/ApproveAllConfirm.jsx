import { useState } from 'react'
import Button from '../../components/Button/Button.jsx'
import Dialog, { DialogIcon } from '../../components/Dialog/Dialog.jsx'

const joinNames = (names) => (names.length > 1 ? `${names.slice(0, -1).join(', ')} e ${names[names.length - 1]}` : names[0] ?? '')

// The two risks that ask this confirmation: "Aprovar tudo", and a shell in the tool list (it reaches as far).
const COPY = {
  approveAll: () => ({
    id: 'v3-auto-approveall',
    title: 'Ligar “Aprovar tudo”?',
    confirm: 'Ligar Aprovar tudo',
    approved: [
      'editar arquivos dentro das pastas do projeto',
      'ler',
      'rodar comandos no shell (Bash e PowerShell)',
      'usar conectores liberados',
    ],
    denied: ['arquivos fora das pastas do projeto', 'caminhos protegidos', 'perguntas e planos que esperariam por você'],
  }),
  shell: (shells) => ({
    id: 'v3-auto-shellconfirm',
    title: 'Liberar o shell nesta automação?',
    confirm: 'Liberar o shell e salvar',
    approved: [`rodar comandos no shell (${joinNames(shells)})`, 'as outras ferramentas marcadas na lista'],
    denied: ['as ferramentas que não estão marcadas', 'perguntas e planos que esperariam por você'],
  }),
}

// The confirmation of a risk the automation runs unsupervised (an alertdialog: it interrupts, asks for a decision).
// `variant` "approveAll" is asked every time "Aprovar tudo" is turned on; "shell" when a tool list with a shell
// (`shells`, the names) is saved. The focus starts on "Cancelar"; Esc and the backdrop cancel; the button that confirms
// stays aria-disabled until the box is ticked. It describes the risk and never says "seguro".
export default function ApproveAllConfirm({ onConfirm, onCancel, variant = 'approveAll', shells = [] }) {
  const [understood, setUnderstood] = useState(false)
  const copy = COPY[variant](shells)
  const hintId = `${copy.id}-hint`

  return (
    <Dialog
      open
      size="narrow"
      role="alertdialog"
      title={copy.title}
      titleId={`${copy.id}-title`}
      onClose={onCancel}
      footer={(
        <>
          {!understood ? <span className="v3-type-caption v3-auto-muted" id={hintId}>Marque a caixa para continuar</span> : null}
          <span className="v3-dialog__footer-spacer" />
          <Button data-autofocus variant="secondary" onClick={onCancel}>Cancelar</Button>
          <Button
            variant="primary"
            aria-disabled={!understood || undefined}
            aria-describedby={!understood ? hintId : undefined}
            onClick={() => { if (understood) onConfirm() }}
          >
            {copy.confirm}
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
            {copy.approved.map((item) => <li key={item}>{item}</li>)}
          </ul>
        </section>
        <section>
          <h3 className="v3-type-label">Continua negado</h3>
          <ul className="v3-type-body-sm">
            {copy.denied.map((item) => <li key={item}>{item}</li>)}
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
