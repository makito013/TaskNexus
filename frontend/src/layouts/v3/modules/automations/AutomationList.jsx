import { useState } from 'react'
import Button from '../../components/Button/Button.jsx'
import Dialog from '../../components/Dialog/Dialog.jsx'
import AutomationRow from './AutomationRow.jsx'
import { useAutomationsData } from './AutomationsContext.jsx'
import { clearDraft } from './editorDraft.js'
import { TimezoneBanner } from './TimezoneBlock.jsx'
import { kindNeedsZone } from './scheduleModel.js'
import { useBoardColumns } from './useBoardColumns.js'

function DeleteDialog({ automation, onClose }) {
  const { automations, toast } = useAutomationsData()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState(null)

  const confirm = async () => {
    setBusy(true)
    setError(null)
    try {
      await automations.remove(automation.id)
      // The draft kept on this device goes with the automation (CA08).
      clearDraft(automation.id)
      toast.push({ text: `Automação “${automation.name}” excluída.`, kind: 'info' })
      onClose()
    } catch (failure) {
      setBusy(false)
      setError(failure?.code === 'automation_has_active_run'
        ? 'Esta automação tem execução em andamento ou esperando a sua resposta no card. Cancele-a ou espere terminar.'
        : 'Não consegui excluir. Nada foi alterado.')
    }
  }

  return (
    <Dialog
      open
      size="narrow"
      title={`Excluir “${automation.name}”?`}
      titleId="v3-auto-delete-title"
      onClose={busy ? () => {} : onClose}
      footer={(
        <>
          <span className="v3-dialog__footer-spacer" />
          <Button data-autofocus variant="secondary" onClick={onClose} disabled={busy}>Cancelar</Button>
          <Button variant="primary" className="v3-auto-danger" onClick={confirm} disabled={busy}>{busy ? 'Excluindo…' : 'Excluir'}</Button>
        </>
      )}
    >
      <p className="v3-type-body-sm">As execuções antigas continuam no histórico.</p>
      {automation.schedule?.pending_count > 0 ? (
        <p className="v3-type-caption v3-auto-muted">{`Os ${automation.schedule.pending_count} aguardando vaga serão descartados.`}</p>
      ) : null}
      {error ? <p className="v3-msg v3-msg--err" role="alert">{error}</p> : null}
    </Dialog>
  )
}

// The tab "Automações": one row per automation, newest last (the order the server keeps), or the empty state.
export default function AutomationList() {
  const { automations, go, scheduleInfo, toast, savedId } = useAutomationsData()
  const [toDelete, setToDelete] = useState(null)
  const namesColumns = (item) => item.trigger_type === 'card_event' || item.trigger_config?.columns?.length > 0
    || item.on_start?.move_to_column || item.on_finish?.move_to_column || item.on_finish?.move_by_questions || item.on_finish?.move_on_failure
  const needsColumns = automations.automations.some(namesColumns)
  const wallClock = automations.automations.some((item) => item.trigger_type === 'schedule' && kindNeedsZone(item.trigger_config?.kind))
  const columns = useBoardColumns({ enabled: needsColumns })
  const columnLabel = (slug) => columns.columns.find((column) => column.slug === slug)?.label ?? slug

  if (automations.automations.length === 0) {
    return (
      <div className="v3-auto-empty">
        <p className="v3-type-body">Você ainda não criou nenhuma automação.</p>
        <p className="v3-type-body-sm v3-auto-muted">Escreva uma frase, um comando e escolha o agente. Depois é só clicar em Rodar agora.</p>
        <Button variant="primary" onClick={() => go('/automations/new')}>Nova automação</Button>
      </div>
    )
  }

  return (
    <>
      <TimezoneBanner scheduleInfo={scheduleInfo} toast={toast} relevant={wallClock} />
      <ul className="v3-auto-list" aria-label="Automações">
        {automations.automations.map((automation) => (
          <AutomationRow
            key={automation.id}
            automation={automation}
            columnLabel={columnLabel}
            justSaved={automation.id === savedId}
            onDelete={() => setToDelete(automation)}
          />
        ))}
      </ul>
      {toDelete ? <DeleteDialog automation={toDelete} onClose={() => setToDelete(null)} /> : null}
    </>
  )
}
