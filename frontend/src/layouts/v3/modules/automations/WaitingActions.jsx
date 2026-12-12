import { useRef, useState } from 'react'
import Button from '../../components/Button/Button.jsx'
import { agentLabel } from './automationModel.js'
import SwitchAgentPanel from './SwitchAgentPanel.jsx'

const NOT_WAITING = 'Esta execução já não está em espera.'

// The three actions of a run that waits for its next attempt: "Retentar agora", "Trocar agente" (an in-line panel) and
// "Cancelar" (straight, nothing is running). Shared by the row of the runs, the queue and the panels of the monitor,
// so the texts, the errors and the keyboard are the same everywhere. It renders nothing for a run in another state.
//   run: the run; actions: { retryNow(id), switchAgent(id, agentId), cancel(id) } (each returns a Promise)
//   notify(text, kind): the toast; stacked: the buttons go one per line (a narrow place)
export default function WaitingActions({ run, actions, notify, stacked = false }) {
  const [busy, setBusy] = useState(null)
  const [switching, setSwitching] = useState(false)
  const rootRef = useRef(null)
  if (run.status !== 'waiting_retry' || !actions) return null

  const subject = `${run.automation_name ?? 'a automação'}${run.card_id != null ? ` para o card #${run.card_id}` : ''}`

  const perform = async (name, verb, call, doneText) => {
    setBusy(name)
    try {
      await call()
      notify(doneText, 'info')
    } catch (error) {
      notify(error?.status === 409 || error?.code === 'run_not_waiting' ? NOT_WAITING : `Não consegui ${verb}. Tente de novo.`, error?.status === 409 ? 'info' : 'error')
    } finally {
      setBusy(null)
    }
  }

  const closeSwitch = () => {
    setSwitching(false)
    window.setTimeout(() => rootRef.current?.querySelector('[data-switch-toggle]')?.focus(), 0)
  }

  return (
    <div ref={rootRef} className={`v3-auto-waiting${stacked ? ' v3-auto-waiting--stacked' : ''}`}>
      <div className="v3-auto-run__actions" role="group" aria-label="Ações da espera">
        <Button
          variant="secondary"
          size="sm"
          className="v3-auto-touch"
          aria-label={`Retentar agora a execução de ${subject}`}
          aria-busy={busy === 'retry' || undefined}
          disabled={busy !== null}
          onClick={() => perform('retry', 'retentar', () => actions.retryNow(run.id), 'Entrou na fila. Roda assim que houver vaga.')}
        >
          {busy === 'retry' ? 'Retentando…' : 'Retentar agora'}
        </Button>
        <Button
          data-switch-toggle=""
          variant="secondary"
          size="sm"
          className="v3-auto-touch"
          aria-label={`Trocar o agente da execução de ${subject}`}
          aria-expanded={switching}
          aria-controls={`v3-auto-switch-${run.id}`}
          disabled={busy !== null}
          onClick={() => setSwitching((value) => !value)}
        >
          Trocar agente
        </Button>
        <Button
          variant="secondary"
          size="sm"
          className="v3-auto-touch"
          aria-label={`Cancelar a espera da execução de ${subject}`}
          aria-busy={busy === 'cancel' || undefined}
          disabled={busy !== null}
          onClick={() => perform('cancel', 'cancelar', () => actions.cancel(run.id), 'Espera cancelada.')}
        >
          {busy === 'cancel' ? 'Cancelando…' : 'Cancelar'}
        </Button>
      </div>
      {switching ? (
        <div id={`v3-auto-switch-${run.id}`}>
          <SwitchAgentPanel
            run={run}
            switchAgent={actions.switchAgent}
            onClose={closeSwitch}
            onSwitched={(agent) => {
              closeSwitch()
              notify(`Agente trocado para ${agentLabel(agent.kind, agent.name)} nesta execução.`, 'info')
            }}
            onGone={() => {
              setSwitching(false)
              notify(NOT_WAITING, 'info')
            }}
          />
        </div>
      ) : null}
    </div>
  )
}
