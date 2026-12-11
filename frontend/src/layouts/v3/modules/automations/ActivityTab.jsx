import MonitorScreen from '../monitor/MonitorScreen.jsx'
import { useAutomationsData } from './AutomationsContext.jsx'

// The tab "Fila de atividade": the monitor of the runs (its own grid, layout 'automations'). `search` is the query string
// of the address: "?run=<id>" (the "Abrir no monitor" of a run) starts with that run marked in the queue.
export default function ActivityTab({ search = '' }) {
  const { go } = useAutomationsData()
  const marked = new URLSearchParams(search).get('run')
  return <MonitorScreen source="automations" markedKey={marked || null} navigate={go} />
}
