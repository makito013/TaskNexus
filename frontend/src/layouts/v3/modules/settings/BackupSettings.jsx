import { useEffect, useRef, useState } from 'react'
import { useBackupExport } from '../../../../hooks/useBackupExport.js'
import { useBackupImport, useCanImport } from '../../../../hooks/useBackupImport.js'
import { useFailedImport, useLastImport } from '../../../../hooks/useLastImport.js'
import {
  DOWNLOAD_STARTED, EXPORT_INTRO, EXPORT_PRIVACY, FAILED_IMPORT_TEXT, FAILED_IMPORT_TITLE, IMPORT_INTRO, IMPORT_PASSWORD_HELP, LAST_IMPORT_TITLE,
  MAPPING_HELP, REPLACE_COPY, REPLACE_WARNING, RESTART_FALLBACK, automationNotices, countRows, exportMissingText, originText,
  passwordErrors, pathItemsText, reconfigureNotices, reviewNotices,
} from '../../../../utils/backupText.js'
import { formatBytes } from '../../../../utils/viewerPaths.js'
import Button from '../../components/Button/Button.jsx'
import Dialog, { DialogIcon } from '../../components/Dialog/Dialog.jsx'
import Panel from '../../components/Panel/Panel.jsx'
import { useAnnounce } from '../../components/StatusAnnouncer/StatusAnnouncer.jsx'

const CONFIRM_BUTTON_ID = 'v3-backup-confirm'
const HELP = 'v3-type-body-sm v3-settings__help v3-settings__text'

// A label, its input and what describes it: the error first, then the help.
function Field({ id, label, help, error, ...inputProps }) {
  const describedBy = [error ? `${id}-error` : null, help ? `${id}-help` : null].filter(Boolean).join(' ')
  return (
    <div className="v3-field v3-settings__field">
      <label className="v3-field__label" htmlFor={id}>{label}</label>
      <input id={id} className="v3-input" aria-invalid={error ? 'true' : undefined} aria-describedby={describedBy || undefined} {...inputProps} />
      {error ? <p id={`${id}-error`} className="v3-msg v3-msg--err">{error}</p> : null}
      {help ? <p id={`${id}-help`} className={HELP}>{help}</p> : null}
    </div>
  )
}

function Notice({ children }) {
  return (
    <div className="v3-callout v3-callout--warn">
      <DialogIcon name="alert" />
      <div className="v3-settings__notices">{children}</div>
    </div>
  )
}

const Notices = ({ items }) => (items.length > 0 ? <Notice>{items.map((text) => <p key={text}>{text}</p>)}</Notice> : null)

// A step that replaces another takes the button that had the focus away: the focus goes to the title of the section.
function useStepFocus(step) {
  const titleRef = useRef(null)
  const shownRef = useRef(step)
  useEffect(() => {
    if (shownRef.current === step) return
    shownRef.current = step
    if (document.activeElement === document.body) titleRef.current?.focus()
  }, [step])
  return titleRef
}

// ---- export ----

function ExportForm({ busy, onStart }) {
  const [password, setPassword] = useState('')
  const [repeat, setRepeat] = useState('')
  const [errors, setErrors] = useState({})

  const submit = (event) => {
    event.preventDefault()
    if (busy) return
    const found = passwordErrors(password, repeat)
    setErrors(found)
    if (found.password || found.repeat) {
      document.getElementById(found.password ? 'v3-backup-password' : 'v3-backup-repeat')?.focus()
      return
    }
    onStart(password)
  }

  return (
    <form className="v3-settings__form" noValidate onSubmit={submit}>
      <Field
        id="v3-backup-password" label="Senha do backup" type="password" autoComplete="new-password" value={password}
        error={errors.password} help={EXPORT_PRIVACY} readOnly={busy}
        onChange={(event) => { setPassword(event.target.value); setErrors({}) }}
      />
      <Field
        id="v3-backup-repeat" label="Repita a senha" type="password" autoComplete="new-password" value={repeat}
        error={errors.repeat} readOnly={busy}
        onChange={(event) => { setRepeat(event.target.value); setErrors({}) }}
      />
      <Button type="submit" variant="primary" aria-busy={busy || undefined} aria-disabled={busy ? 'true' : undefined}>
        {busy ? 'Iniciando…' : 'Gerar backup'}
      </Button>
    </form>
  )
}

function ExportSection() {
  const announce = useAnnounce()
  const { state, start, download, reset } = useBackupExport()
  const { status } = state
  const step = status === 'starting' ? 'idle' : status
  const titleRef = useStepFocus(step)

  // Only the start and the end are said, not every step of the bar.
  useEffect(() => {
    if (status === 'building') announce('Gerando o backup…')
    if (status === 'ready') announce('Backup pronto para baixar.')
    if (status === 'downloaded') announce(DOWNLOAD_STARTED)
  }, [announce, status])

  return (
    <section className="v3-settings__group v3-settings__group--wide" aria-labelledby="v3-backup-export">
      <h3 id="v3-backup-export" ref={titleRef} tabIndex={-1} className="v3-type-label v3-settings__title">Exportar</h3>
      {step === 'idle' ? (
        <>
          <p className={HELP}>{EXPORT_INTRO}</p>
          <ExportForm busy={status === 'starting'} onStart={start} />
        </>
      ) : null}
      {step === 'building' ? (
        <>
          <label className="v3-type-body-sm" htmlFor="v3-backup-progress">Gerando o backup…</label>
          <progress id="v3-backup-progress" className="v3-settings__progress" max="1" value={state.progress} />
          <p className={HELP}>Você pode sair desta tela e voltar depois.</p>
        </>
      ) : null}
      {step === 'ready' ? (
        <>
          <p className="v3-type-body-sm v3-settings__text">{`Backup pronto (${formatBytes(state.sizeBytes)}). Ele fica no servidor por 15 minutos.`}</p>
          {state.missingFiles > 0 ? <Notices items={[exportMissingText(state.missingFiles)]} /> : null}
          <Button variant="primary" onClick={download}>Baixar backup</Button>
        </>
      ) : null}
      {step === 'downloaded' ? (
        <>
          <p className="v3-type-body-sm v3-settings__text">{DOWNLOAD_STARTED}</p>
          <Button onClick={reset}>Gerar outro backup</Button>
        </>
      ) : null}
      {state.error ? <p role="alert" className="v3-type-body-sm v3-settings__error">{state.error}</p> : null}
    </section>
  )
}

// ---- import ----

function ImportForm({ flow }) {
  const checking = flow.busy === 'check'
  const ready = flow.file !== null && !checking
  const submit = (event) => {
    event.preventDefault()
    if (ready) flow.check()
  }
  return (
    <form className="v3-settings__form" noValidate onSubmit={submit}>
      {/* No `accept`: the picker of some phones would not let a .tnxbak be chosen. */}
      <Field
        id="v3-backup-file" label="Arquivo do backup (.tnxbak)" type="file" disabled={checking}
        help={flow.file ? `Escolhido: ${flow.file.name} (${formatBytes(flow.file.size)})` : undefined}
        onChange={(event) => flow.setFile(event.target.files[0] ?? null)}
      />
      <Field
        id="v3-backup-import-password" label="Senha do backup" type="password" autoComplete="off" value={flow.password}
        help={IMPORT_PASSWORD_HELP} readOnly={checking} onChange={(event) => flow.setPassword(event.target.value)}
      />
      <Button type="submit" variant="primary" aria-busy={checking || undefined} aria-disabled={ready ? undefined : 'true'}>
        {checking ? 'Enviando e conferindo…' : 'Conferir backup'}
      </Button>
    </form>
  )
}

function PathRow({ row, index, busy, onChange }) {
  const { group } = row
  const where = group?.exists_here ? 'Existe neste computador.' : 'Não existe neste computador.'
  return (
    <Field
      id={`v3-backup-path-${index}`} label={row.from} type="text" autoComplete="off" spellCheck={false} autoCapitalize="none"
      placeholder="Nova pasta neste computador" value={row.to} readOnly={busy} error={row.error || undefined}
      help={group ? `${pathItemsText(group.items)}. ${where}` : undefined}
      onChange={(event) => onChange(row.from, event.target.value)}
    />
  )
}

function ReplaceDialog({ busy, onConfirm, onCancel }) {
  return (
    <Dialog
      open
      size="narrow"
      role="alertdialog"
      title="Substituir os dados atuais?"
      titleId="v3-backup-dialog"
      onClose={onCancel}
      returnFocusTo={() => document.getElementById(CONFIRM_BUTTON_ID)}
      footer={(
        <>
          <span className="v3-dialog__footer-spacer" />
          <Button data-autofocus aria-disabled={busy ? 'true' : undefined} aria-describedby="v3-backup-dialog-warning" onClick={onCancel}>
            Cancelar
          </Button>
          <Button variant="primary" aria-busy={busy || undefined} aria-disabled={busy ? 'true' : undefined} onClick={onConfirm}>
            {busy ? 'Importando…' : 'Substituir e importar'}
          </Button>
        </>
      )}
    >
      <div className="v3-callout v3-callout--warn" id="v3-backup-dialog-warning">
        <DialogIcon name="alert" />
        <p>{REPLACE_WARNING}</p>
      </div>
      <p className="v3-type-body-sm v3-settings__text">{REPLACE_COPY}</p>
    </Dialog>
  )
}

function ImportReview({ flow }) {
  const { review, rows, busy } = flow
  const [asking, setAsking] = useState(false)
  const settings = Object.entries(review.settings)

  // After a refusal the focus goes to the first refused folder, once the dialog gave it back.
  const firstRefused = rows.findIndex((row) => row.error)
  const answeredRef = useRef(false)
  useEffect(() => {
    if (!answeredRef.current || asking || busy !== null) return
    answeredRef.current = false
    if (firstRefused >= 0) document.getElementById(`v3-backup-path-${firstRefused}`)?.focus()
  }, [asking, busy, firstRefused])

  const send = async (confirmReplace) => {
    answeredRef.current = true
    const mustAsk = await flow.confirm({ confirmReplace })
    setAsking(mustAsk)
  }
  const importNow = () => {
    if (busy) return
    if (flow.replaces) setAsking(true)
    else send(false)
  }

  return (
    <>
      <p className="v3-type-body-sm v3-settings__text">{originText(review.manifest)}</p>
      <dl className="v3-settings__counts">
        {countRows(review.counts).map(([label, count]) => (
          <div key={label} className="v3-settings__count">
            <dt className="v3-type-label">{label}</dt>
            <dd className="v3-type-body">{count}</dd>
          </div>
        ))}
      </dl>
      <Notices items={reviewNotices(review)} />
      {rows.length > 0 ? (
        <fieldset className="v3-settings__choices v3-settings__form">
          <legend className="v3-type-label">Pastas do backup</legend>
          <p className={HELP}>{MAPPING_HELP}</p>
          {rows.map((row, index) => (
            <PathRow key={row.from} row={row} index={index} busy={busy !== null} onChange={flow.changeRow} />
          ))}
        </fieldset>
      ) : null}
      {settings.length > 0 ? (
        <details className="v3-type-body-sm v3-settings__details">
          <summary>Configurações do .env de origem (não são aplicadas)</summary>
          <ul>{settings.map(([name, value]) => <li key={name}><code>{`${name}=${value}`}</code></li>)}</ul>
        </details>
      ) : null}
      <div className="v3-settings__field-row">
        <Button
          id={CONFIRM_BUTTON_ID} variant="primary" aria-busy={busy === 'confirm' || undefined}
          aria-disabled={busy ? 'true' : undefined} onClick={importNow}
        >
          {busy === 'confirm' ? 'Importando…' : 'Importar'}
        </Button>
        <Button aria-disabled={busy ? 'true' : undefined} onClick={flow.discard}>Cancelar</Button>
      </div>
      {asking ? (
        <ReplaceDialog busy={busy !== null} onConfirm={() => send(true)} onCancel={() => { if (!busy) setAsking(false) }} />
      ) : null}
    </>
  )
}

function ImportConfirmed({ flow }) {
  const { confirmed, review, busy } = flow
  const discarded = confirmed.discarded_folders ?? []
  return (
    <>
      <Notice>
        <p><b>Falta reiniciar o servidor.</b></p>
        <p>{confirmed.restart_hint ?? RESTART_FALLBACK}</p>
        {[...reconfigureNotices(review), ...automationNotices(review)].map((text) => <p key={text}>{text}</p>)}
      </Notice>
      {confirmed.pre_import_dir ? (
        <p className={HELP}>{'Cópia dos dados atuais: '}<code>{confirmed.pre_import_dir}</code></p>
      ) : null}
      {discarded.length > 0 ? (
        <p className={HELP}>{`Pastas repetidas no mesmo projeto, descartadas: ${discarded.join(', ')}`}</p>
      ) : null}
      <Button aria-busy={busy === 'discard' || undefined} aria-disabled={busy ? 'true' : undefined} onClick={flow.discard}>
        {busy === 'discard' ? 'Desfazendo…' : 'Desfazer importação'}
      </Button>
    </>
  )
}

function ImportSection() {
  const announce = useAnnounce()
  const flow = useBackupImport()
  const { phase, busy, message } = flow
  const titleRef = useStepFocus(phase)

  useEffect(() => {
    if (busy === 'check') announce('Enviando e conferindo o backup…')
  }, [announce, busy])
  useEffect(() => {
    if (phase === 'review') announce('Backup conferido. Revise antes de importar.')
    if (phase === 'confirmed') announce('Importação pronta. Falta reiniciar o servidor.')
  }, [announce, phase])

  return (
    <section className="v3-settings__group v3-settings__group--wide" aria-labelledby="v3-backup-import">
      <h3 id="v3-backup-import" ref={titleRef} tabIndex={-1} className="v3-type-label v3-settings__title">Importar</h3>
      {phase === 'form' ? (
        <>
          <p className={HELP}>{IMPORT_INTRO}</p>
          <ImportForm flow={flow} />
        </>
      ) : null}
      {phase === 'review' ? <ImportReview flow={flow} /> : null}
      {phase === 'confirmed' ? <ImportConfirmed flow={flow} /> : null}
      {/* Always on the page: a status region born with its text is not always read. */}
      <p role="status" className="v3-type-body-sm v3-settings__title">{message.result}</p>
      {message.error ? <p role="alert" className="v3-type-body-sm v3-settings__error">{message.error}</p> : null}
    </section>
  )
}

// It goes away with its notice: the focus goes to the title of the panel.
function DismissButton({ onDismiss }) {
  return (
    <Button
      className="v3-settings__notice-button"
      onClick={() => {
        document.getElementById('v3-settings-backup')?.focus()
        onDismiss()
      }}
    >
      Entendi
    </Button>
  )
}

// After the restart: what the import could not bring.
function LastImport() {
  const { lastImport, seen, dismiss } = useLastImport()
  const notices = lastImport && !seen ? reconfigureNotices(lastImport) : []
  if (notices.length === 0) return null
  return (
    <Notice>
      <p><b>{LAST_IMPORT_TITLE}</b></p>
      {notices.map((text) => <p key={text}>{text}</p>)}
      <DismissButton onDismiss={dismiss} />
    </Notice>
  )
}

function FailedImport() {
  const { failed, dismiss } = useFailedImport()
  if (!failed) return null
  return (
    <Notice>
      <p><b>{FAILED_IMPORT_TITLE}</b></p>
      <p>{FAILED_IMPORT_TEXT}</p>
      <DismissButton onDismiss={dismiss} />
    </Notice>
  )
}

// The backup of the whole server (card 469): a file to take away and the import of one, which the next start applies.
export default function BackupSettings() {
  const canImport = useCanImport()
  return (
    <Panel as="section" className="v3-settings__panel" aria-labelledby="v3-settings-backup">
      <h2 id="v3-settings-backup" tabIndex={-1} className="v3-type-title-sm v3-settings__title">Backup</h2>
      <FailedImport />
      <LastImport />
      <ExportSection />
      {canImport ? <ImportSection /> : null}
    </Panel>
  )
}
