import { useCallback, useEffect, useRef, useState } from 'react'
import { api } from '../../../../services/api.js'
import { formatBytes } from '../../../../utils/viewerPaths.js'
import Button from '../../components/Button/Button.jsx'
import Dialog, { DialogIcon } from '../../components/Dialog/Dialog.jsx'
import Panel from '../../components/Panel/Panel.jsx'
import { useAnnounce } from '../../components/StatusAnnouncer/StatusAnnouncer.jsx'

const MAX_DAYS = 3650
const SAVE_BUTTON_ID = 'v3-settings-board-save'
const PURGE_BUTTON_ID = 'v3-settings-board-purge'

const CALCULATING = 'Calculando o espaço…'
const CHECKING = 'Conferindo…'
const NOTHING_TO_FREE = 'Não há arquivos para liberar agora.'
const NO_DONE_COLUMN = 'Nenhuma coluna do board está marcada como concluída. Nada é apagado enquanto isso.'
const NOT_SAVED_NO_DONE_COLUMN = 'Nenhuma coluna do board está marcada como concluída. O prazo não foi salvo.'
const NOT_SAVED = 'Não foi possível salvar. O prazo anterior continua valendo.'
const NOT_CHECKED = 'Não foi possível conferir o que seria apagado. Nada foi excluído.'
const NOTHING_ERASED = 'Nenhum arquivo foi apagado: os cards mudaram antes da confirmação.'

// Any failure without an entry here leaves the outcome unknown: the request may have reached the server.
const PURGE_UNCERTAIN = 'Não foi possível confirmar a exclusão. Confira os números e tente de novo.'
const PURGE_REFUSALS = {
  done_column_missing: NO_DONE_COLUMN,
  unsafe_instance: 'Esta instância de teste usa as pastas de arquivos reais. A exclusão está bloqueada.',
}

const filesText = (count) => (count === 1 ? '1 arquivo' : `${count} arquivos`)
const daysText = (days) => (days === 1 ? '1 dia' : `${days} dias`)
const savedText = (days) => (days === 0
  ? 'Prazo salvo: os arquivos não serão apagados automaticamente.'
  : `Prazo salvo: ${daysText(days)}.`)

// { days } or { error }. An empty field is never read as 0, which would mean "never erase".
function parseDays(text) {
  const digits = text.trim()
  if (digits === '') return { error: 'Informe um número de dias. Use 0 para nunca apagar.' }
  const days = Number(digits)
  if (!/^[0-9]+$/.test(digits) || days > MAX_DAYS) return { error: `Use um número inteiro de 0 a ${MAX_DAYS}.` }
  return { days }
}

// What the server says it erased: { result } when all went well, { error } when the person has something to do or know.
function purgeOutcome({ deleted_files: deleted, freed_bytes: freed, failed_files: failed }) {
  const erased = deleted === 1 ? '1 arquivo apagado' : `${deleted} arquivos apagados`
  if (failed > 0) {
    const left = failed === 1 ? '1 não pôde ser apagado' : `${failed} não puderam ser apagados`
    return { error: `${erased} (${formatBytes(freed)}). ${left}. Tente de novo.` }
  }
  if (deleted === 0) return { error: NOTHING_ERASED }
  return { result: `${erased}. ${formatBytes(freed)} liberados.` }
}

function UsageNumber({ label, value }) {
  return (
    <div className="v3-settings__stat">
      <dt className="v3-type-label">{label}</dt>
      <dd>
        <span className="v3-type-num-xl">{value ? formatBytes(value.bytes) : '?'}</span>
        <span className="v3-type-caption v3-settings__help">{value ? filesText(value.files) : 'não calculado'}</span>
      </dd>
    </div>
  )
}

// The two confirmations. `dialog` is a snapshot: { kind: 'save', days, files, bytes } or
// { kind: 'purge', asOf, columnLabel, files, bytes }. While the confirmed request runs nothing closes it.
function ConfirmDialog({ dialog, busy, onConfirm, onCancel, returnFocusTo }) {
  const isPurge = dialog.kind === 'purge'
  const one = dialog.files === 1
  const amount = `${filesText(dialog.files)} (${formatBytes(dialog.bytes)})`
  const actionLabel = isPurge ? `Excluir ${filesText(dialog.files)}` : 'Salvar prazo'
  const busyLabel = isPurge ? 'Excluindo…' : 'Salvando…'
  return (
    <Dialog
      open
      size="narrow"
      role="alertdialog"
      title={isPurge ? 'Excluir arquivos agora?' : `Salvar prazo de ${daysText(dialog.days)}?`}
      titleId="v3-settings-board-dialog"
      onClose={onCancel}
      returnFocusTo={returnFocusTo}
      footer={(
        <>
          <span className="v3-dialog__footer-spacer" />
          {/* The focus starts here, so this is where the warning is read. */}
          <Button
            data-autofocus
            aria-disabled={busy ? 'true' : undefined}
            aria-describedby="v3-settings-board-dialog-warning"
            onClick={onCancel}
          >
            Cancelar
          </Button>
          <Button variant="primary" aria-busy={busy || undefined} aria-disabled={busy ? 'true' : undefined} onClick={onConfirm}>
            {busy ? busyLabel : actionLabel}
          </Button>
        </>
      )}
    >
      <div className="v3-callout v3-callout--warn" id="v3-settings-board-dialog-warning">
        <DialogIcon name="alert" />
        {isPurge ? (
          <p><b>{`${amount} ${one ? 'será apagado' : 'serão apagados'} para sempre.`}</b> Não dá para desfazer.</p>
        ) : (
          <p>
            <b>{`${amount} já ${one ? 'passou' : 'passaram'} desse prazo.`}</b>
            {one ? ' Ele será apagado' : ' Eles serão apagados'} na próxima limpeza automática. Não dá para desfazer.
          </p>
        )}
      </div>
      <p className="v3-type-body-sm v3-settings__text">
        {isPurge
          ? `São os anexos e imagens liberáveis da coluna ${dialog.columnLabel}, em todas as pastas, apagados sem esperar o prazo, inclusive planos e documentos anexados por agentes. Cards, textos, perguntas, subcards e histórico continuam.`
          : 'Vale para todas as pastas. Os cards continuam no board. Planos e documentos anexados por agentes também são arquivos.'}
      </p>
    </Dialog>
  )
}

// The files of the cards (card 463): how much they take, for how long those of done cards are kept, and erasing them now.
// Erasing has no way back, so: nothing is saved or erased without its button, one request at a time (`busy`), and an
// answer that arrives after the panel is gone is ignored.
export default function BoardSettings() {
  const announce = useAnnounce()
  const [settings, setSettings] = useState({ status: 'loading', days: null })
  // While `status` is not 'ready' the numbers are unknown, never 0.
  const [usage, setUsage] = useState({ status: 'loading', data: null })
  const [typed, setTyped] = useState('')
  const [fieldError, setFieldError] = useState(null)
  const [dialog, setDialog] = useState(null)
  const [message, setMessage] = useState({ result: '', error: '' })
  // null | 'save' | 'purge-check' | 'purge'. The ref is what blocks a second click in the same tick.
  const [busy, setBusy] = useState(null)
  const busyRef = useRef(null)
  const mountedRef = useRef(true)
  // Only the last reading started may write the numbers, and a purge retires every reading started before it.
  const usageTurnRef = useRef(0)
  const titleRef = useRef(null)
  const inputRef = useRef(null)

  const loadSettings = useCallback(async () => {
    setSettings({ status: 'loading', days: null })
    try {
      const { done_files_retention_days: days } = await api.fetchBoardSettings()
      if (!mountedRef.current) return
      setSettings({ status: 'ready', days })
      setTyped(String(days))
    } catch {
      if (mountedRef.current) setSettings({ status: 'error', days: null })
    }
  }, [])

  const loadUsage = useCallback(async () => {
    usageTurnRef.current += 1
    const turn = usageTurnRef.current
    const isCurrent = () => mountedRef.current && usageTurnRef.current === turn
    setUsage({ status: 'loading', data: null })
    try {
      const data = await api.fetchBoardFilesUsage()
      if (isCurrent()) setUsage({ status: 'ready', data })
    } catch {
      if (isCurrent()) setUsage({ status: 'error', data: null })
    }
  }, [])

  useEffect(() => {
    mountedRef.current = true
    announce(CALCULATING)
    loadSettings()
    loadUsage()
    return () => { mountedRef.current = false }
  }, [announce, loadSettings, loadUsage])

  const begin = (operation) => {
    busyRef.current = operation
    setBusy(operation)
    setMessage({ result: '', error: '' })
  }
  const finish = ({ result = '', error = '' } = {}) => {
    busyRef.current = null
    setBusy(null)
    setMessage({ result, error })
  }

  const retry = () => {
    // The button goes away with the error: the focus must not fall on the body.
    titleRef.current?.focus()
    if (settings.status === 'error') loadSettings()
    if (usage.status === 'error') {
      announce(CALCULATING)
      loadUsage()
    }
  }

  // ---- period ----
  const parsed = parseDays(typed)
  const canSave = settings.status === 'ready' && busy === null && parsed.days !== settings.days

  const changeTyped = (event) => {
    setTyped(event.target.value)
    // "Prazo salvo: 30 dias." must not stand beside another number.
    setMessage({ result: '', error: '' })
    if (fieldError) setFieldError(parseDays(event.target.value).error ?? null)
  }

  // The first request is also the check: the server refuses it, saving nothing, when files would be erased.
  const savePeriod = async (days, confirmExpired) => {
    begin('save')
    if (!confirmExpired) announce(CHECKING)
    try {
      const saved = await api.updateBoardSettings(days, { confirmExpired })
      if (!mountedRef.current) return
      setSettings({ status: 'ready', days: saved.done_files_retention_days })
      setTyped(String(saved.done_files_retention_days))
      setDialog(null)
      finish({ result: savedText(saved.done_files_retention_days) })
    } catch (error) {
      if (!mountedRef.current) return
      if (error.code === 'confirmation_required' && !confirmExpired) {
        setDialog({ kind: 'save', days, files: error.files, bytes: error.bytes })
        finish()
        return
      }
      setDialog(null)
      const noColumnNow = error.code === 'done_column_missing'
      finish({ error: noColumnNow ? NOT_SAVED_NO_DONE_COLUMN : NOT_SAVED })
      // The numbers on the screen are from before the column lost its mark.
      if (noColumnNow && usage.data?.done_column) loadUsage()
    }
  }

  const submitPeriod = (event) => {
    event.preventDefault()
    if (!canSave || busyRef.current) return
    if (parsed.error) {
      setFieldError(parsed.error)
      setMessage({ result: '', error: '' })
      inputRef.current?.focus()
      return
    }
    savePeriod(parsed.days, false)
  }

  // ---- erase now ----
  const usageData = usage.data
  const noDoneColumn = usage.status === 'ready' && usageData.done_column === null
  const nothingToFree = usage.status === 'ready' && usageData.deletable?.files === 0
  const canPurge = usage.status === 'ready' && !noDoneColumn && !nothingToFree && busy === null
  const columnLabel = usageData?.done_column?.label ?? 'concluída'

  // The dialog shows, and the purge uses, what the server says at the click, not what was on the screen.
  const checkPurge = async () => {
    if (!canPurge || busyRef.current) return
    begin('purge-check')
    announce(CHECKING)
    let data
    try {
      data = await api.fetchBoardFilesUsage()
    } catch {
      if (mountedRef.current) finish({ error: NOT_CHECKED })
      return
    }
    if (!mountedRef.current) return
    setUsage({ status: 'ready', data })
    if (data.done_column === null) finish({ error: NO_DONE_COLUMN })
    else if (data.deletable.files === 0) finish({ result: NOTHING_TO_FREE })
    else {
      setDialog({ kind: 'purge', asOf: data.as_of, columnLabel: data.done_column.label, ...data.deletable })
      finish()
    }
  }

  const purge = async (asOf) => {
    begin('purge')
    usageTurnRef.current += 1
    let outcome
    try {
      outcome = purgeOutcome(await api.purgeBoardFiles(asOf))
    } catch (error) {
      outcome = { error: PURGE_REFUSALS[error.code] ?? PURGE_UNCERTAIN }
    }
    if (!mountedRef.current) return
    setDialog(null)
    finish(outcome)
    loadUsage()
  }

  // ---- dialog ----
  const confirmDialog = () => {
    if (busyRef.current) return
    if (dialog.kind === 'purge') purge(dialog.asOf)
    else savePeriod(dialog.days, true)
  }
  // Also where a close by the browser itself lands (a second Escape): it never repeats nor cancels a running request.
  const cancelDialog = () => {
    if (busyRef.current) return
    if (dialog?.kind === 'save') setTyped(String(settings.days))
    setDialog(null)
  }

  const loadErrors = [
    settings.status === 'error' ? 'Não foi possível carregar o prazo.' : null,
    usage.status === 'error' ? 'Não foi possível calcular o espaço.' : null,
  ].filter(Boolean)
  // The same sentence never shows twice: as the answer to a click it takes the place of the standing one.
  const showNoColumnNotice = noDoneColumn && message.error !== NO_DONE_COLUMN
  const showNothingReason = nothingToFree && message.result !== NOTHING_TO_FREE
  const purgeReasonId = (() => {
    if (usage.status === 'loading') return 'v3-settings-board-calculating'
    if (usage.status === 'error') return 'v3-settings-board-load-error'
    if (noDoneColumn) return showNoColumnNotice ? 'v3-settings-board-no-column' : 'v3-settings-board-error'
    if (nothingToFree) return showNothingReason ? 'v3-settings-board-nothing' : 'v3-settings-board-result'
    return null
  })()
  const savingWithoutDialog = busy === 'save' && dialog === null

  return (
    <Panel as="section" className="v3-settings__panel" aria-labelledby="v3-settings-board">
      <h2 id="v3-settings-board" ref={titleRef} tabIndex={-1} className="v3-type-title-sm v3-settings__title">Board</h2>
      <p className="v3-type-body-sm v3-settings__help v3-settings__text">
        Arquivos dos cards (anexos e imagens). Vale para todas as pastas.
      </p>

      {showNoColumnNotice ? (
        <div className="v3-callout v3-callout--warn" id="v3-settings-board-no-column">
          <DialogIcon name="alert" />
          <p>{NO_DONE_COLUMN}</p>
        </div>
      ) : null}
      {loadErrors.length > 0 ? (
        <div className="v3-settings__load-error">
          <p role="alert" id="v3-settings-board-load-error" className="v3-type-body-sm v3-settings__error">{loadErrors.join(' ')}</p>
          <Button onClick={retry}>Tentar de novo</Button>
        </div>
      ) : null}

      {usage.status === 'loading' ? (
        <p id="v3-settings-board-calculating" className="v3-type-body-sm v3-settings__help">{CALCULATING}</p>
      ) : (
        <dl className="v3-settings__stats">
          <UsageNumber label="Todos os arquivos de cards" value={usageData?.total} />
          <UsageNumber label="Liberável agora" value={usageData?.deletable} />
        </dl>
      )}
      {usageData?.total.files === 0 ? <p className="v3-type-body-sm v3-settings__help">Nenhum card tem arquivos.</p> : null}
      <p className="v3-type-body-sm v3-settings__help v3-settings__text">
        {`Só dá para liberar arquivos de cards na coluna ${columnLabel}. Os de um subcard, só quando ele e o card principal estão nela. O total inclui também cards de outras colunas e cards excluídos.`}
      </p>

      {/* noValidate: the messages are ours, not the bubble of the browser for `pattern`. */}
      <form className="v3-field v3-settings__group" noValidate onSubmit={submitPeriod}>
        <label className="v3-field__label" htmlFor="v3-settings-board-days">Guardar arquivos por quantos dias</label>
        <div className="v3-settings__field-row">
          <input
            id="v3-settings-board-days"
            ref={inputRef}
            className="v3-input"
            type="text"
            inputMode="numeric"
            pattern="[0-9]*"
            autoComplete="off"
            value={typed}
            disabled={settings.status !== 'ready'}
            readOnly={busy !== null}
            onChange={changeTyped}
            aria-invalid={fieldError ? 'true' : undefined}
            aria-describedby={`${fieldError ? 'v3-settings-board-days-error ' : ''}v3-settings-board-days-help`}
          />
          <Button
            id={SAVE_BUTTON_ID}
            type="submit"
            variant="primary"
            aria-busy={savingWithoutDialog || undefined}
            aria-disabled={canSave ? undefined : 'true'}
          >
            {savingWithoutDialog ? CHECKING : 'Salvar'}
          </Button>
        </div>
        {fieldError ? <p id="v3-settings-board-days-error" className="v3-msg v3-msg--err">{fieldError}</p> : null}
        <p id="v3-settings-board-days-help" className="v3-type-body-sm v3-settings__help v3-settings__text">
          {`0 = nunca apagar. O prazo conta da entrada do card na coluna ${columnLabel}, ou da data do arquivo, se for posterior. Planos e documentos anexados por agentes também são apagados.`}
        </p>
      </form>

      <div className="v3-settings__group">
        <Button
          id={PURGE_BUTTON_ID}
          className="v3-settings__purge"
          aria-busy={busy === 'purge-check' || undefined}
          aria-disabled={canPurge ? undefined : 'true'}
          aria-describedby={`${purgeReasonId ? `${purgeReasonId} ` : ''}v3-settings-board-purge-help`}
          onClick={checkPurge}
        >
          {busy === 'purge-check' ? CHECKING : 'Excluir agora'}
        </Button>
        {showNothingReason ? <p id="v3-settings-board-nothing" className="v3-type-body-sm v3-settings__help">{NOTHING_TO_FREE}</p> : null}
        <p id="v3-settings-board-purge-help" className="v3-type-body-sm v3-settings__help v3-settings__text">
          Apaga o que está liberável, sem esperar o prazo. Os cards continuam no board.
        </p>
      </div>

      {/* Always on the page: a status region born with its text is not always read. */}
      <p role="status" id="v3-settings-board-result" className="v3-type-body-sm v3-settings__title">{message.result}</p>
      {message.error ? <p role="alert" id="v3-settings-board-error" className="v3-type-body-sm v3-settings__error">{message.error}</p> : null}

      {dialog ? (
        <ConfirmDialog
          dialog={dialog}
          busy={busy !== null}
          onConfirm={confirmDialog}
          onCancel={cancelDialog}
          // By name, not "what had the focus": Safari does not focus a button that is tapped.
          returnFocusTo={() => document.getElementById(dialog.kind === 'purge' ? PURGE_BUTTON_ID : SAVE_BUTTON_ID)}
        />
      ) : null}
    </Panel>
  )
}
