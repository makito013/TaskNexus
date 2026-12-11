import { useMemo, useRef, useState } from 'react'
import Button from '../../components/Button/Button.jsx'
import Panel from '../../components/Panel/Panel.jsx'
import { useAutomationsData } from './AutomationsContext.jsx'
import RunRow from './RunRow.jsx'
import { RUN_FILTERS, sortRuns } from './runStates.js'

const matchesText = (run, text) => {
  if (!text) return true
  const wanted = text.trim().toLowerCase().replace(/^#/, '')
  return (
    run.automation_name.toLowerCase().includes(wanted)
    || (run.card != null && (String(run.card.id) === wanted || (run.card.title ?? '').toLowerCase().includes(wanted)))
  )
}

// While the focus is inside the list a row never moves (the order is frozen at the moment the focus came in); a run
// that is new goes to the top of what is frozen. The order is live again when the focus leaves.
function useFrozenOrder(sorted) {
  const [frozen, setFrozen] = useState(null)
  const ids = sorted.map((run) => run.id)
  const ordered = useMemo(() => {
    if (!frozen) return sorted
    const rank = new Map(frozen.map((id, index) => [id, index]))
    return [...sorted].sort((a, b) => (rank.get(a.id) ?? -1) - (rank.get(b.id) ?? -1))
  }, [sorted, frozen])
  return {
    ordered,
    onFocus: () => setFrozen((current) => current ?? ids),
    onBlur: (event) => {
      if (!event.currentTarget.contains(event.relatedTarget)) setFrozen(null)
    },
  }
}

// The tab "Execuções": filter, search, the fixed order (running, queued, needs attention, ended; newest first) and the
// rows. `search` is the query string of the address: "?run=<id>" marks a run (the link "Ver no monitor" of the toast).
export default function RunsTab({ search = '' }) {
  const { runs, go } = useAutomationsData()
  const [statusFilter, setStatusFilter] = useState('all')
  const [text, setText] = useState('')
  const markedId = useMemo(() => new URLSearchParams(search).get('run'), [search])
  const listRef = useRef(null)

  const filter = RUN_FILTERS.find((item) => item.id === statusFilter) ?? RUN_FILTERS[0]
  const sorted = useMemo(
    () => sortRuns(runs.runs.filter((run) => filter.test(run) && matchesText(run, text))),
    [runs.runs, filter, text],
  )
  const { ordered, onFocus, onBlur } = useFrozenOrder(sorted)

  if (runs.status === 'loading') {
    return <p className="v3-type-body-sm" role="status" aria-busy="true">Carregando as execuções…</p>
  }
  if (runs.status === 'failed') {
    return (
      <Panel notice="fin" role="alert">
        <b>Não consegui carregar as execuções.</b> Nada foi alterado.{' '}
        <Button variant="secondary" size="sm" onClick={runs.refetch}>Tentar de novo</Button>
      </Panel>
    )
  }
  if (runs.runs.length === 0) {
    return (
      <div className="v3-auto-empty">
        <p className="v3-type-body">Nenhuma execução ainda.</p>
        <p className="v3-type-body-sm v3-auto-muted">Rode uma automação para ver o resultado aqui.</p>
      </div>
    )
  }

  const filtered = statusFilter !== 'all' || text !== ''
  return (
    <div className="v3-auto-runs">
      <div className="v3-auto-runs__bar">
        <label className="v3-field v3-auto-runs__filter">
          <span className="v3-field__label">Mostrar</span>
          <select className="v3-input" value={statusFilter} onChange={(event) => setStatusFilter(event.target.value)}>
            {RUN_FILTERS.map((item) => <option key={item.id} value={item.id}>{item.label}</option>)}
          </select>
        </label>
        <label className="v3-field v3-auto-runs__search">
          <span className="v3-field__label">Buscar</span>
          <input
            className="v3-input"
            type="search"
            value={text}
            placeholder="Nome da automação ou card"
            onChange={(event) => setText(event.target.value)}
          />
        </label>
        <p className="v3-type-caption v3-auto-muted" role="status">
          {ordered.length === 1 ? '1 execução' : `${ordered.length} execuções`}
        </p>
      </div>

      {runs.error ? (
        <Panel notice="fin" role="alert">Não consegui atualizar a lista. Mostrando o que já tinha.</Panel>
      ) : null}

      {ordered.length === 0 && filtered ? (
        <div className="v3-auto-empty">
          <p className="v3-type-body">Nenhuma execução neste filtro.</p>
          <Button variant="secondary" onClick={() => { setStatusFilter('all'); setText('') }}>Limpar filtro</Button>
        </div>
      ) : (
        <ul className="v3-auto-runlist" aria-label="Execuções" ref={listRef} onFocus={onFocus} onBlur={onBlur}>
          {ordered.map((run) => <RunRow key={run.id} run={run} marked={run.id === markedId} />)}
        </ul>
      )}

      {runs.hasMore ? (
        <Button variant="secondary" onClick={runs.loadMore} disabled={runs.loadingMore}>
          {runs.loadingMore ? 'Carregando…' : 'Mostrar execuções mais antigas'}
        </Button>
      ) : null}
      {markedId ? <p className="v3-auto-sr-only" role="status">{ordered.some((run) => run.id === markedId) ? 'Execução marcada na lista.' : ''}</p> : null}
    </div>
  )
}
