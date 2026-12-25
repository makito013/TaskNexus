import { useEffect, useRef, useState } from 'react'
import Button from '../../components/Button/Button.jsx'
import { useScopedId } from '../../idScope.js'
import { agentChoiceLabel, agentLabel } from './automationModel.js'
import { describeRefusal, describeSaveRefusal } from './runErrors.js'
import { useAgentOptions } from './useAgentOptions.js'

// Why an agent does not take this run, from what the server answered (the reason code and the field of the snapshot).
function incompatibleText(option, run) {
  if (run.agent_kind === 'terminal' || option.kind === 'terminal') return 'o terminal não troca para outro tipo'
  if (option.reason === 'capability_unsupported') {
    if (option.field === 'allowed_tools') return 'não aceita a lista de ferramentas desta execução'
    if (option.field === 'on_finish.custom') return 'não aceita o comando personalizado do ao finalizar'
    if (option.field === 'command') return 'não aceita o comando pronto desta execução'
    // Lot 3.5 F5 (C23.3): the Antigravity only takes a run that already had a confirmed "Aprovar tudo".
    if (option.field === 'permission_mode') return 'só roda com permissão total, e esta execução não tem o Aprovar tudo'
    if (option.field === 'model') return 'não aceita o modelo escolhido nesta execução'
    return 'não aceita o que esta execução precisa'
  }
  if (option.reason === 'agent_kind_unsupported') return 'este tipo de agente ainda não roda automações'
  if (option.reason === 'cursor_not_verified') return 'não deu para testar o cursor-agent nesta máquina (CLI sem login)'
  if (option.reason === 'agy_cmd_unsupported') return 'o Antigravity precisa apontar para o agy.exe na tela de Agentes'
  if (option.reason === 'agent_unavailable') return 'indisponível agora'
  return 'não serve para esta execução'
}

// What the server refused when the switch was tried (422): the text stays inside the panel, which stays open.
function refusalText(error) {
  if (error?.code === 'agent_unavailable') return 'Esse agente não está mais cadastrado.'
  if (error?.code === 'agent_kind_unsupported') return 'Esse tipo de agente ainda não roda automações.'
  if (error?.code === 'capability_unsupported') return describeSaveRefusal(error).message
  return describeRefusal(error)
}

// "Trocar o agente desta execução", in line inside the row (it pushes the content, nothing floats). The agents come
// from the server with their compatibility; the choice is for this run only. Esc closes and hands the focus back.
//   run: the waiting run; switchAgent(runId, agentId) -> Promise; onClose(): closes (the host restores the focus)
//   onSwitched(agent): the switch worked; onGone(): the run is no longer waiting (409)
//   mayTakeFocus(): asked when the agents arrive, before the first choice takes the focus
export default function SwitchAgentPanel({ run, switchAgent, onClose, onSwitched, onGone, mayTakeFocus = () => true }) {
  const options = useAgentOptions(run.id)
  const groupName = useScopedId()(`switch-${run.id}`)
  const [chosen, setChosen] = useState(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState(null)
  const panelRef = useRef(null)
  const current = options.agents.find((agent) => agent.current)
  const target = options.agents.find((agent) => agent.id === chosen)

  useEffect(() => {
    if (options.status === 'ready' && mayTakeFocus()) panelRef.current?.querySelector('input:not([disabled])')?.focus()
  }, [options.status])

  const submit = async () => {
    if (!target || busy) return
    setBusy(true)
    setError(null)
    try {
      await switchAgent(run.id, target.id)
      onSwitched(target)
    } catch (failure) {
      setBusy(false)
      if (failure?.status === 409) onGone()
      else if (failure?.status === 422) setError(refusalText(failure))
      else setError('Não consegui trocar o agente. Tente de novo.')
    }
  }

  const onKeyDown = (event) => {
    if (event.key === 'Escape') {
      event.preventDefault()
      event.stopPropagation()
      onClose()
    }
  }

  return (
    <div className="v3-auto-switchpanel" role="group" aria-label="Trocar o agente desta execução" ref={panelRef} onKeyDown={onKeyDown}>
      <span className="v3-type-label">Trocar o agente desta execução</span>
      <p className="v3-type-body-sm">Vale só para esta execução. A automação não muda. O comando, o card e a espera continuam os mesmos.</p>
      {options.status === 'loading' ? <p className="v3-type-caption v3-auto-muted" aria-busy="true">Carregando os agentes…</p> : null}
      {options.status === 'failed' ? (
        <p className="v3-msg v3-msg--err" role="alert">
          Não consegui ler os agentes.{' '}
          <Button variant="text" size="sm" onClick={options.refetch}>Tentar de novo</Button>
        </p>
      ) : null}
      {options.status === 'ready' ? (
        <div role="radiogroup" aria-label="Agentes">
          {options.agents.map((agent) => {
            const disabled = !agent.compatible && !agent.current
            return (
              <label key={agent.id} className={`v3-auto-choice${disabled ? ' v3-auto-choice--disabled' : ''}`}>
                <input
                  type="radio"
                  name={groupName}
                  checked={chosen === agent.id}
                  disabled={disabled || agent.current}
                  onChange={() => { setChosen(agent.id); setError(null) }}
                />
                <span>
                  <span className="v3-type-body-sm">{`${agentChoiceLabel(agent.kind, agent.name)}${agent.current ? ' (atual)' : ''}`}</span>
                  {disabled ? <span className="v3-type-caption v3-auto-muted v3-auto-block">{incompatibleText(agent, run)}</span> : null}
                </span>
              </label>
            )
          })}
        </div>
      ) : null}
      {target?.kind === 'gemini' && !target.current ? (
        <p className="v3-callout v3-callout--warn v3-type-body-sm" role="note">
          Esta execução passa a rodar com permissão total, sem limites de pasta nem de ferramenta.
        </p>
      ) : null}
      {error ? <p className="v3-msg v3-msg--err" role="alert">{error}</p> : null}
      <div className="v3-auto-inline-actions">
        <Button variant="primary" size="sm" className="v3-auto-touch" aria-disabled={!target || busy || undefined} aria-busy={busy || undefined} onClick={submit}>
          {busy ? 'Trocando…' : 'Trocar agente'}
        </Button>
        <Button variant="secondary" size="sm" className="v3-auto-touch" onClick={onClose}>
          {current ? `Manter ${agentLabel(current.kind, current.name)}` : 'Manter o atual'}
        </Button>
      </div>
    </div>
  )
}
