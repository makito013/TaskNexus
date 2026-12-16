import { useMemo } from 'react'
import MonitorScreen from '../monitor/MonitorScreen.jsx'
import { useAutomationsData } from './AutomationsContext.jsx'

// The tab "Fila de atividade": the monitor of the runs (its own grid, layout 'automations'). `search` is the query string
// of the address: "?run=<id>" (the "Abrir no monitor" of a run) starts with that run marked in the queue.
export default function ActivityTab({ search = '' }) {
  const { go, runs, toast, scheduleInfo, projectName } = useAutomationsData()
  // What the rows of the activity do not carry (attempts, chain, notice) is read from the list of runs, by run id.
  const runDetails = useMemo(() => new Map((runs.runs ?? []).map((run) => [run.id, run])), [runs.runs])
  const waiting = useMemo(
    () => ({ actions: runs, notify: (text, kind) => toast.push({ text, kind }) }),
    [runs, toast],
  )
  const marked = new URLSearchParams(search).get('run')
  return <MonitorScreen source="automations" markedKey={marked || null} navigate={go} runDetails={runDetails} waiting={waiting} scheduleInfo={scheduleInfo} toast={toast} projectName={projectName} />
}
