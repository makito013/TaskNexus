import { useState } from 'react'
import Button from '../../components/Button/Button.jsx'
import Chip from '../../components/Chip/Chip.jsx'
import { DialogIcon } from '../../components/Dialog/Dialog.jsx'
import { useAutomationsData } from './AutomationsContext.jsx'
import RunStateChip from './RunStateChip.jsx'
import { agentLabel, formatAgo, permissionChip, summarySentence } from './automationModel.js'

// One automation of the list. The whole text is a button that opens the editor; the switch, "Rodar agora" and the
// "Mais ações" disclosure are siblings of it (a button inside a button reads badly and breaks the keyboard).
export default function AutomationRow({ automation, onDelete }) {
  const { automations, go, openRunNow, toast } = useAutomationsData()
  const [menuOpen, setMenuOpen] = useState(false)
  const [blocked, setBlocked] = useState(false)
  const [switching, setSwitching] = useState(false)
  const off = !automation.enabled
  const permission = permissionChip(automation)
  const last = automation.last_run

  const toggle = async () => {
    setSwitching(true)
    try {
      await automations.setEnabled(automation.id, !automation.enabled)
    } catch {
      toast.push({ text: `Não consegui ${automation.enabled ? 'desligar' : 'ligar'} a automação.`, kind: 'error' })
    } finally {
      setSwitching(false)
    }
  }

  const askDelete = () => {
    if (automation.active_runs > 0) {
      setBlocked(true)
      return
    }
    setBlocked(false)
    onDelete()
  }

  return (
    <li className={`v3-auto-row${off ? ' v3-auto-row--off' : ''}`}>
      <button
        type="button"
        className="v3-auto-row__open"
        aria-label={`Editar ${automation.name}`}
        title={summarySentence(automation)}
        onClick={() => go(`/automations/${automation.id}`)}
      >
        <span className="v3-auto-row__name v3-type-body-sm">{automation.name}</span>
        <span className="v3-auto-row__sentence v3-type-body-sm">{summarySentence(automation)}</span>
      </button>

      <div className="v3-auto-row__chips">
        <Chip tone="neutral">{agentLabel(automation.agent_kind)}</Chip>
        <Chip tone="neutral" className={permission.tone === 'warn' ? 'v3-auto-chip--warn' : ''}>
          {permission.tone === 'warn' ? <DialogIcon name="alert" size={12} /> : null}
          {permission.text}
        </Chip>
        {last ? (
          <span className="v3-auto-row__last">
            <RunStateChip status={last.status} />
            <span className="v3-type-caption v3-auto-muted">{formatAgo(last.ended_at ?? last.started_at)}</span>
          </span>
        ) : (
          <span className="v3-type-caption v3-auto-muted">Nunca rodou</span>
        )}
      </div>

      <div className="v3-auto-row__actions">
        <button
          type="button"
          role="switch"
          aria-checked={automation.enabled}
          aria-label={`Automação ${automation.name}`}
          disabled={switching}
          className="v3-auto-switch"
          onClick={toggle}
        >
          <span className="v3-auto-switch__track" aria-hidden="true"><span className="v3-auto-switch__thumb" /></span>
          <span className="v3-type-body-sm">{automation.enabled ? 'Ligada' : 'Desligada'}</span>
        </button>
        <Button
          variant="secondary"
          size="sm"
          className="v3-auto-touch"
          aria-disabled={off || undefined}
          aria-describedby={off ? `v3-auto-off-${automation.id}` : undefined}
          onClick={() => { if (!off) openRunNow(automation) }}
        >
          Rodar agora
        </Button>
        <Button
          variant="text"
          size="sm"
          className="v3-auto-touch"
          aria-expanded={menuOpen}
          aria-controls={`v3-auto-more-${automation.id}`}
          onClick={() => setMenuOpen((value) => !value)}
        >
          Mais ações
        </Button>
      </div>

      {off ? <p id={`v3-auto-off-${automation.id}`} className="v3-auto-row__note v3-type-caption v3-auto-muted">Desligada. Ligue para rodar.</p> : null}

      {menuOpen ? (
        <div id={`v3-auto-more-${automation.id}`} className="v3-auto-row__more" role="group" aria-label={`Mais ações de ${automation.name}`}>
          <Button variant="secondary" size="sm" onClick={() => go(`/automations/${automation.id}`)}>Editar</Button>
          <Button variant="secondary" size="sm" onClick={askDelete}>Excluir</Button>
        </div>
      ) : null}

      {blocked ? (
        <p className="v3-msg v3-msg--warn v3-auto-row__note" role="alert">
          <DialogIcon name="alert" size={14} />
          <span>
            Esta automação tem execução em andamento. Cancele-a ou espere terminar.{' '}
            <Button variant="text" size="sm" onClick={() => go('/automations/runs')}>Ver execuções</Button>
          </span>
        </p>
      ) : null}
    </li>
  )
}
