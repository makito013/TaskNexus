import Button from '../../components/Button/Button.jsx'
import Panel from '../../components/Panel/Panel.jsx'
import { useAutomationsData } from './AutomationsContext.jsx'

// The tab "Fila de atividade" exists since phase 1 (it is a route and carries the count of what is running) but the
// queue and the live grid are the monitor of phase F. Until then it says so and points to the list of runs, where
// every run can be followed and cancelled. Nothing here pretends to be the monitor.
export default function ActivityTab() {
  const { go } = useAutomationsData()
  return (
    <Panel notice="tiq">
      <b>A fila de atividade chega na próxima etapa.</b>{' '}
      Por enquanto, acompanhe e cancele as execuções na aba Execuções.{' '}
      <Button variant="secondary" size="sm" onClick={() => go('/automations/runs')}>Ver execuções</Button>
    </Panel>
  )
}
