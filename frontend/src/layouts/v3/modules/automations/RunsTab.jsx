import { useEffect, useMemo, useRef, useState } from 'react'
import Button from '../../components/Button/Button.jsx'
import Panel from '../../components/Panel/Panel.jsx'
import { useAutomationsData } from './AutomationsContext.jsx'
import RunRow from './RunRow.jsx'
import { formatAgo } from './automationModel.js'
import { RUN_FILTERS, filterOfStatus, sortRuns } from './runStates.js'
import { useBoardColumns } from './useBoardColumns.js'
import { useRunAnnouncer } from './useRunAnnouncer.js'
import { useRunsByStatus } from './useRuns.js'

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
function useFrozenOrder(sorted, listRef) {
  const [frozen, setFrozen] = useState(null)
  const ids = sorted.map((run) => run.id)
  const ordered = useMemo(() => {
    if (!frozen) return sorted
    const rank = new Map(frozen.map((id, index) => [id, index]))
    return [...sorted].sort((a, b) => (rank.get(a.id) ?? -1) - (rank.get(b.id) ?? -1))
  }, [sorted, frozen])
  // The control that held the focus can vanish with the change (the "Retentar agora" of a row that is no longer waiting):
  // the browser fires no blur for it, so the order is live again as soon as the focus is no longer inside the list.
  useEffect(() => {
    if (frozen && !listRef.current?.contains(document.activeElement)) setFrozen(null)
  }, [sorted, frozen, listRef])
  return {
    ordered,
    onFocus: () => setFrozen((current) => current ?? ids),
    onBlur: (event) => {
      if (!event.currentTarget.contains(event.relatedTarget)) setFrozen(null)
    },
  }
}

// "Disparos automáticos": one line of numbers per automation that fires by itself, by an event or by time (no line per
// fire). The skipped ones are counted from the runs already loaded, a grouped skip counting each time it repeated.
function FireSummary({ automations, runs }) {
  const events = automations.filter((item) => item.trigger_type === 'card_event' || item.trigger_type === 'schedule')
  return (
    <details className="v3-auto-summary">
      <summary className="v3-type-body-sm">Disparos automáticos</summary>
      {events.length === 0 ? (
        <p className="v3-type-caption v3-auto-muted">Nenhuma automação dispara sozinha ainda.</p>
      ) : (
        <ul aria-label="Disparos automáticos">
          {events.map((item) => {
            const skipped = runs.filter((run) => run.automation_id === item.id && run.status === 'skipped').reduce((total, run) => total + 1 + (run.repeat_count ?? 0), 0)
            return (
              <li key={item.id} className="v3-type-body-sm">
                <b>{item.name}</b>
                {` · ${item.fire_count ?? 0} ${item.fire_count === 1 ? 'disparo' : 'disparos'}`}
                {item.last_fired_at ? ` · último ${formatAgo(item.last_fired_at)}` : ''}
                <span title="Eventos descartados porque já havia execução ativa para o mesmo card.">
                  {` · ${item.dedup_discarded_count ?? 0} ${item.trigger_type === 'schedule'
                    ? (item.dedup_discarded_count === 1 ? 'descartado' : 'descartados')
                    : (item.dedup_discarded_count === 1 ? 'evento descartado' : 'eventos descartados')}`}
                </span>
                {` · ${skipped} ${skipped === 1 ? 'pulada' : 'puladas'}`}
                {item.trigger_type === 'schedule' && item.trigger_config?.kind === 'before_due' && item.schedule?.pending_count > 0
                  ? ` · ${item.schedule.pending_count} aguardando vaga`
                  : ''}
              </li>
            )
          })}
        </ul>
      )}
    </details>
  )
}

// The tab "Execuções": filters (state and automation), search, the fixed order (running, queued, waiting, needs attention,
// ended; newest first) and the rows. `search` is the query string of the address: "?run=<id>" marks a run (the link
// "Ver no monitor" of the toast); "?automation=<id>&status=waiting_retry" opens the list already filtered.
export default function RunsTab({ search = '' }) {
  const { runs, automations } = useAutomationsData()
  const params = useMemo(() => new URLSearchParams(search), [search])
  const [statusFilter, setStatusFilter] = useState(() => filterOfStatus(params.get('status')) ?? 'all')
  const [automationFilter, setAutomationFilter] = useState(() => params.get('automation') ?? '')
  const [text, setText] = useState('')
  const markedId = params.get('run')
  const listRef = useRef(null)
  const columns = useBoardColumns({ enabled: runs.runs.some((run) => run.trigger_detail?.event) })
  const columnLabel = (slug) => columns.columns.find((column) => column.slug === slug)?.label ?? slug
  const announcement = useRunAnnouncer(runs.runs, runs.status === 'ready')
  const titleRef = useRef(null)

  // The address can change while the tab is open (the chip "N em espera" of the list, "Ver execuções em espera").
  useEffect(() => {
    setStatusFilter(filterOfStatus(params.get('status')) ?? 'all')
    setAutomationFilter(params.get('automation') ?? '')
  }, [params])

  const filter = RUN_FILTERS.find((item) => item.id === statusFilter) ?? RUN_FILTERS[0]
  // "Puladas" and "Em espera" ask the server (`?status=`): the 50 runs in memory may not hold them.
  const byStatus = useRunsByStatus({ status: filter.server ?? null, automationId: automationFilter || null })
  const source = filter.server ? byStatus.runs : runs.runs
  const sorted = useMemo(
    () => sortRuns(source.filter((run) => (filter.server || filter.test(run)) && (!automationFilter || String(run.automation_id) === automationFilter) && matchesText(run, text))),
    [source, filter, automationFilter, text],
  )
  const chooseStatus = (value) => {
    setStatusFilter(value)
    // The change of filter moves the focus to the title of the list ("N execuções"), without announcing it.
    window.setTimeout(() => titleRef.current?.focus(), 0)
  }
  const { ordered, onFocus, onBlur } = useFrozenOrder(sorted, listRef)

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

  const filtered = statusFilter !== 'all' || text !== '' || automationFilter !== ''
  return (
    <div className="v3-auto-runs">
      <div className="v3-auto-runs__bar">
        <label className="v3-field v3-auto-runs__filter">
          <span className="v3-field__label">Mostrar</span>
          <select className="v3-input" value={statusFilter} onChange={(event) => chooseStatus(event.target.value)}>
            {RUN_FILTERS.map((item) => <option key={item.id} value={item.id}>{item.label}</option>)}
          </select>
        </label>
        <label className="v3-field v3-auto-runs__filter">
          <span className="v3-field__label">Automação</span>
          <select className="v3-input" value={automationFilter} onChange={(event) => setAutomationFilter(event.target.value)}>
            <option value="">Todas</option>
            {automations.automations.map((item) => <option key={item.id} value={String(item.id)}>{item.name}</option>)}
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
        <p className="v3-type-caption v3-auto-muted" role="status" tabIndex={-1} ref={titleRef}>
          {ordered.length === 1 ? '1 execução' : `${ordered.length} execuções`}
        </p>
      </div>

      {runs.error ? (
        <Panel notice="fin" role="alert">Não consegui atualizar a lista. Mostrando o que já tinha.</Panel>
      ) : null}

      <FireSummary automations={automations.automations} runs={runs.runs} />

      {filter.server && byStatus.state === 'loading' ? (
        <div role="status" aria-busy="true" className="v3-auto-runlist-skeleton">
          <span className="v3-auto-sr-only">Carregando as execuções…</span>
          <div aria-hidden="true" className="v3-auto-skeletons">
            {[0, 1].map((index) => <div key={index} className="v3-auto-skeleton"><i className="v3-auto-skeleton__bar v3-auto-skeleton__bar--wide" /><i className="v3-auto-skeleton__bar" /></div>)}
          </div>
        </div>
      ) : filter.server && byStatus.state === 'failed' ? (
        <Panel notice="fin" role="alert">
          Não consegui buscar as execuções {filter.server === 'skipped' ? 'puladas' : 'em espera'}.{' '}
          <Button variant="secondary" size="sm" onClick={byStatus.refetch}>Tentar de novo</Button>
        </Panel>
      ) : ordered.length === 0 && filtered ? (
        <div className="v3-auto-empty">
          <p className="v3-type-body">{filter.empty && !text && !automationFilter ? filter.empty : 'Nenhuma execução neste filtro.'}</p>
          <Button variant="secondary" onClick={() => { setStatusFilter('all'); setText(''); setAutomationFilter('') }}>Limpar filtro</Button>
        </div>
      ) : (
        <ul className="v3-auto-runlist" aria-label="Execuções" ref={listRef} onFocus={onFocus} onBlur={onBlur}>
          {ordered.map((run) => <RunRow key={run.id} run={run} marked={run.id === markedId} columnLabel={columnLabel} />)}
        </ul>
      )}

      {filter.server && byStatus.state === 'ready' && byStatus.full ? (
        <p className="v3-type-caption v3-auto-muted">{`Mostrando as ${byStatus.runs.length} mais recentes. Escolha uma automação para ver as mais antigas.`}</p>
      ) : null}
      {!filter.server && runs.hasMore ? (
        <Button variant="secondary" onClick={runs.loadMore} disabled={runs.loadingMore}>
          {runs.loadingMore ? 'Carregando…' : 'Mostrar execuções mais antigas'}
        </Button>
      ) : null}
      <div className="v3-auto-runnotes v3-type-caption v3-auto-muted">
        <p>Mudanças de card feitas com o servidor desligado não disparam depois.</p>
        <p>Execuções em espera usam o comando como estava quando dispararam; editar a automação só vale para disparos novos.</p>
      </div>
      <p className="v3-auto-sr-only" role="status">
        {announcement || (markedId && ordered.some((run) => run.id === markedId) ? 'Execução marcada na lista.' : '')}
      </p>
    </div>
  )
}
