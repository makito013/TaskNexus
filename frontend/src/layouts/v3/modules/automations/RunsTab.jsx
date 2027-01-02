import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import Button from '../../components/Button/Button.jsx'
import Panel from '../../components/Panel/Panel.jsx'
import { useAutomationsData } from './AutomationsContext.jsx'
import RunRow from './RunRow.jsx'
import { formatAgo } from './automationModel.js'
import RunsViewSwitch from './RunsViewSwitch.jsx'
import { naturalViewOf, sortRuns, viewLabel, viewOf, viewOfParam, viewOfStatus } from './runStates.js'
import { newestErrorEnd } from './runsSeen.js'
import { useBoardColumns } from './useBoardColumns.js'
import { useRunAnnouncer } from './useRunAnnouncer.js'
import { useRunById, useRunTab } from './useRuns.js'

const matchesText = (run, text) => {
  if (!text) return true
  const wanted = text.trim().toLowerCase().replace(/^#/, '')
  return (
    run.automation_name.toLowerCase().includes(wanted)
    || (run.card != null && (String(run.card.id) === wanted || (run.card.title ?? '').toLowerCase().includes(wanted)))
  )
}

// While the focus is inside the list a row never moves (the order is frozen at the moment the focus came in); a run
// that is new goes to the top of what is frozen. The order is live again when the focus leaves. Not `enabled` (the tabs whose
// order comes from the server): the list as it is.
function useFrozenOrder(sorted, listRef, enabled) {
  const [frozen, setFrozen] = useState(null)
  const ids = sorted.map((run) => run.id)
  const ordered = useMemo(() => {
    if (!enabled || !frozen) return sorted
    const rank = new Map(frozen.map((id, index) => [id, index]))
    return [...sorted].sort((a, b) => (rank.get(a.id) ?? -1) - (rank.get(b.id) ?? -1))
  }, [sorted, frozen, enabled])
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

const RUNS_PATH = '/automations/runs'

// The address of the tab is where its state lives: "?view=", "?automation=" and "?run=" (and the old "?status="). `update`
// changes some of them (an empty value takes one out) without a new entry in the history. Without the shell's `replace` the
// change is kept here, until the address itself changes.
function useRunsAddress(search, replace) {
  const [local, setLocal] = useState(null)
  const current = !replace && local?.over === search ? local.search : search
  const params = useMemo(() => new URLSearchParams(current), [current])
  const update = useCallback((changes) => {
    const next = new URLSearchParams(current)
    for (const [name, value] of Object.entries(changes)) {
      if (value) next.set(name, value)
      else next.delete(name)
    }
    const text = next.toString()
    const nextSearch = text ? `?${text}` : ''
    if (replace) replace(`${RUNS_PATH}${nextSearch}`)
    else setLocal({ over: search, search: nextSearch })
  }, [current, search, replace])
  return [params, update]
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

const UNDO_TOAST_MS = 10000
const OUTCOME_WORD = { done: 'concluída', error: 'erro' }
const ATTENTION_HELP = 'Execuções com avisos ou com Me avisar aparecem aqui até você decidir.'
const EMPTY_TEXT = {
  active: 'Nada rodando agora.',
  attention: 'Nada pedindo sua atenção.',
  errors: 'Nenhuma execução com erro.',
  done: 'Nenhuma execução concluída ainda.',
}

function remainingText(summary) {
  if (!summary || summary.attention_capped) return ''
  if (summary.attention === 0) return ' Não resta nenhuma em Pedem atenção.'
  return ` ${summary.attention === 1 ? 'Resta' : 'Restam'} ${summary.attention} em Pedem atenção.`
}

function Skeletons() {
  return (
    <div role="status" aria-busy="true" className="v3-auto-runlist-skeleton">
      <span className="v3-auto-sr-only">Carregando as execuções…</span>
      <div aria-hidden="true" className="v3-auto-skeletons">
        {[0, 1].map((index) => <div key={index} className="v3-auto-skeleton"><i className="v3-auto-skeleton__bar v3-auto-skeleton__bar--wide" /><i className="v3-auto-skeleton__bar" /></div>)}
      </div>
    </div>
  )
}

// Where the focus goes when the control that held it leaves the screen, so it never falls on the body. `request` asks for a
// row: { row, gone?, inside?, wait? } (gone: the row that has to leave first; inside: the selector of a control of the row,
// instead of the row itself; wait: the row is still coming). Without a row to go to, the title of the list takes it.
function useRowFocus({ ids, rootRef, titleRef }) {
  const [request, setRequest] = useState(null)
  const heldRef = useRef(null)
  useEffect(() => {
    const nobodyHasIt = !document.activeElement || document.activeElement === document.body || document.activeElement === titleRef.current
    if (request) {
      if (request.gone && ids.includes(request.gone)) return
      const row = ids.includes(request.row) ? [...(rootRef.current?.querySelectorAll('[data-run-id]') ?? [])].find((node) => node.dataset.runId === request.row) : null
      if (row || !request.wait) {
        const target = row && (request.inside ? row.querySelector(request.inside) : row)
        // A row that took its time does not take the focus from where the person went meanwhile.
        if (nobodyHasIt || !request.wait) (target ?? titleRef.current)?.focus()
        setRequest(null)
        return
      }
    }
    if (heldRef.current && !ids.includes(heldRef.current)) {
      heldRef.current = null
      if (nobodyHasIt) titleRef.current?.focus()
    }
  }, [ids, request, rootRef, titleRef])
  return {
    requestFocus: setRequest,
    onFocus: (event) => {
      heldRef.current = event.target.closest?.('[data-run-id]')?.dataset.runId ?? heldRef.current
    },
    onBlur: (event) => {
      if (!event.currentTarget.contains(event.relatedTarget)) heldRef.current = null
    },
  }
}

// The tab "Execuções": four lists (what runs now, what waits for a decision, the errors and the ended ones), each asked to
// the server, with a filter by automation (server) and a search over what is loaded. `search` is the query string of the
// address: "?view=" chooses the list; "?run=<id>" opens the one that run is in and marks it, even when it is not in the
// first page; "?automation=<id>&status=waiting_retry" are the links of the list of automations.
//   replace(path): the shell's, to change the address without a new entry in the history
//   unseenErrors: the failures this device has not seen; onErrorsSeen(epochSeconds): they were just shown, up to that one
export default function RunsTab({ search = '', replace = null, unseenErrors = 0, onErrorsSeen = null }) {
  const { runs, automations, toast } = useAutomationsData()
  const [params, updateAddress] = useRunsAddress(search, replace)
  const automationFilter = params.get('automation') ?? ''
  const markedId = params.get('run')
  const [text, setText] = useState('')
  const [triageErrors, setTriageErrors] = useState({})
  const [spoken, setSpoken] = useState('')
  const decisionRef = useRef(0)
  const rootRef = useRef(null)
  const listRef = useRef(null)
  const titleRef = useRef(null)
  const columns = useBoardColumns({ enabled: runs.runs.some((run) => run.trigger_detail?.event || run.card_column) })
  const columnLabel = (slug) => columns.columns.find((column) => column.slug === slug)?.label ?? slug
  const announcement = useRunAnnouncer(runs.runs, runs.status === 'ready')
  // One status region for everything: the newest sentence wins.
  useEffect(() => {
    if (announcement) setSpoken(announcement)
  }, [announcement])

  const marked = useRunById(markedId)
  const asked = viewOfParam(params.get('view')) ?? viewOfStatus(params.get('status'))
  const found = marked.state === 'ready' ? viewOf(marked.run) : null
  // Null while "?run=" is being looked up: nothing is read for a tab that may not be the one.
  const view = asked ?? (marked.state === 'loading' ? null : found ?? 'active')
  // The tab a run was found in goes to the address at once: from then on the run may change tabs, and the screen does not.
  useEffect(() => {
    if (!asked && found) updateAddress({ view: found })
  }, [asked, found, updateAddress])

  const viewRef = useRef(view)
  viewRef.current = view

  const tab = useRunTab({ view, automationId: automationFilter || null })
  const listed = useMemo(() => {
    const matching = tab.runs.filter((run) => matchesText(run, text))
    return view === 'active' ? sortRuns(matching) : matching
  }, [tab.runs, text, view])
  const { ordered, onFocus, onBlur } = useFrozenOrder(listed, listRef, view === 'active')

  // The run of the address stands above the list while no loaded page has it. Once it was in the list, leaving it means it
  // went to another tab.
  const listedKeyRef = useRef(null)
  const markedKey = `${markedId}|${view}`
  const isListed = tab.runs.some((run) => run.id === markedId)
  useEffect(() => {
    if (isListed) listedKeyRef.current = markedKey
  }, [isListed, markedKey])
  const candidate = marked.state === 'ready' && tab.state === 'ready' && !isListed && listedKeyRef.current !== markedKey ? tab.shown(marked.run) : null
  const pinned = candidate && viewOf(candidate) === view && matchesText(candidate, text)
    && (!automationFilter || String(candidate.automation_id) === automationFilter) ? candidate : null

  const pinnedId = pinned?.id ?? null
  const ids = useMemo(() => [...(pinnedId ? [pinnedId] : []), ...ordered.map((run) => run.id)], [pinnedId, ordered])
  const rowFocus = useRowFocus({ ids, rootRef, titleRef })

  // "Erros" on screen, whole: what it shows was seen on this device.
  const allErrorsShown = view === 'errors' && tab.state === 'ready' && !automationFilter && !text
  useEffect(() => {
    if (allErrorsShown) onErrorsSeen?.(newestErrorEnd(tab.runs))
  }, [allErrorsShown, tab.runs, onErrorsSeen])

  const chooseView = (next) => {
    setTriageErrors({})
    updateAddress({ view: next, run: null, status: null })
  }
  const chooseAutomation = (value) => updateAddress({ automation: value, view: view ?? 'active', run: null, status: null })
  // For the buttons that leave the screen with what they do: the title of the list keeps the focus.
  const fromVanishing = (action) => () => {
    titleRef.current?.focus()
    action()
  }
  const clearFilters = () => {
    setText('')
    chooseAutomation('')
  }

  // The text of a choice that did not go through, kept here: the row leaves the list at once and comes back without it.
  const setTriageError = (runId, error) => setTriageErrors(({ [runId]: _previous, ...others }) => (error ? { ...others, [runId]: error } : others))

  const undoTriage = async (run, { fromToast = false } = {}) => {
    decisionRef.current += 1
    setTriageError(run.id, null)
    if (fromToast) {
      // The button of the toast goes away with it: the title holds the focus until the row is back.
      titleRef.current?.focus()
      if (viewRef.current === naturalViewOf(run)) rowFocus.requestFocus({ row: run.id, wait: true })
    }
    try {
      await tab.decide(run.id, null, () => runs.untriage(run.id).then((answer) => {
        marked.patch(run.id, { ...answer?.run, triage: null })
        return answer
      }))
    } catch {
      const failure = 'Não consegui desfazer. Tente de novo.'
      if (fromToast) toast.push({ text: failure, kind: 'error' })
      else {
        setTriageError(run.id, failure)
        rowFocus.requestFocus({ row: run.id, inside: '[data-triage="undo"]' })
      }
      return
    }
    setSpoken(`Execução devolvida a ${viewLabel(naturalViewOf(run))}.`)
  }

  const triage = async (run, outcome) => {
    decisionRef.current += 1
    const decision = decisionRef.current
    setTriageError(run.id, null)
    rowFocus.requestFocus({ gone: run.id, row: ids[ids.indexOf(run.id) + 1] ?? null })
    let answer
    try {
      answer = await tab.decide(run.id, outcome, () => runs.triage(run.id, outcome).then((result) => {
        marked.patch(run.id, { ...result?.run, triage: outcome })
        return result
      }))
    } catch (error) {
      setTriageError(run.id, error?.status === 409 ? 'Esta execução não pode ser marcada agora.' : 'Não consegui marcar. Tente de novo.')
      rowFocus.requestFocus({ row: run.id, inside: `[data-triage="${outcome}"]` })
      return
    }
    toast.push({
      text: `Marcada como ${OUTCOME_WORD[outcome]}.`,
      kind: 'info',
      durationMs: UNDO_TOAST_MS,
      action: { label: 'Desfazer', onSelect: () => undoTriage(run, { fromToast: true }) },
    })
    const summary = await answer?.summary
    if (decision === decisionRef.current) setSpoken(`Execução de ${run.automation_name} marcada como ${OUTCOME_WORD[outcome]}.${remainingText(summary)}`)
  }

  const loadMore = async () => {
    const added = await tab.loadMore()
    if (!added?.length) return
    rowFocus.requestFocus({ row: added[0], inside: 'button' })
    setSpoken(added.length === 1 ? 'Mais 1 execução carregada.' : `Mais ${added.length} execuções carregadas.`)
  }

  if (runs.status === 'ready' && runs.runs.length === 0 && ids.length === 0 && tab.runs.length === 0) {
    return (
      <div className="v3-auto-empty">
        <p className="v3-type-body">Nenhuma execução ainda.</p>
        <p className="v3-type-body-sm v3-auto-muted">Rode uma automação para ver o resultado aqui.</p>
      </div>
    )
  }

  const findRun = (id) => tab.runs.find((item) => item.id === id) ?? runs.runs.find((item) => item.id === id)
  const row = (run) => (
    <RunRow
      key={run.id}
      run={run}
      marked={run.id === markedId}
      columnLabel={columnLabel}
      triageMode={view === 'attention' ? 'attention' : null}
      autoAck={view !== 'attention'}
      onTriage={triage}
      onUntriage={undoTriage}
      triageError={triageErrors[run.id] ?? null}
      findRun={findRun}
      tabRuns={tab.runs}
      onChanged={tab.refetch}
    />
  )
  const filtered = text !== '' || automationFilter !== ''
  const searchMissesOlder = text !== '' && tab.hasMore
  const attention = runs.summary?.attention ?? 0
  const attentionText = `${attention}${runs.summary?.attention_capped ? '+' : ''}`

  return (
    <div className="v3-auto-runs">
      <RunsViewSwitch value={view} onChange={chooseView} summary={runs.summary} unseenErrors={unseenErrors} />
      <div className="v3-auto-runs__bar">
        <label className="v3-field v3-auto-runs__filter">
          <span className="v3-field__label">Automação</span>
          <select className="v3-input" value={automationFilter} onChange={(event) => chooseAutomation(event.target.value)}>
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
          {tab.state === 'ready' ? (ids.length === 1 ? '1 execução' : `${ids.length} execuções`) : ''}
        </p>
      </div>

      {tab.state === 'ready' && (tab.error || runs.error) ? (
        <Panel notice="fin" role="alert">Não consegui atualizar a lista. Mostrando o que já tinha.</Panel>
      ) : null}
      {marked.state === 'missing' ? <p className="v3-type-body-sm" role="status">Não encontrei essa execução.</p> : null}
      {marked.state === 'failed' ? (
        <Panel notice="fin" role="alert">
          Não consegui buscar a execução deste link.{' '}
          <Button variant="secondary" size="sm" onClick={fromVanishing(marked.refetch)}>Tentar de novo</Button>
        </Panel>
      ) : null}

      <FireSummary automations={automations.automations} runs={runs.runs} />

      <div ref={rootRef} className="v3-auto-runs__results" onFocus={rowFocus.onFocus} onBlur={rowFocus.onBlur}>
        {view === 'attention' && ids.length > 0 ? (
          <p className="v3-type-body-sm v3-auto-muted">{`${ATTENTION_HELP} Marcar não executa nada de novo.`}</p>
        ) : null}
        {pinned ? (
          <section aria-label="Execução marcada" className="v3-auto-runs__results">
            <p className="v3-type-caption v3-auto-muted">Execução marcada</p>
            <ul className="v3-auto-runlist">{row(pinned)}</ul>
          </section>
        ) : null}

        {tab.state === 'idle' ? (
          <p className="v3-type-body-sm" role="status" aria-busy="true">Procurando a execução…</p>
        ) : tab.state === 'loading' ? (
          <Skeletons />
        ) : tab.state === 'failed' ? (
          <Panel notice="fin" role="alert">
            Não consegui buscar as execuções.{' '}
            <Button variant="secondary" size="sm" onClick={fromVanishing(tab.refetch)}>Tentar de novo</Button>
          </Panel>
        ) : ordered.length > 0 ? (
          <ul className="v3-auto-runlist" aria-label="Execuções" ref={listRef} onFocus={onFocus} onBlur={onBlur}>
            {ordered.map(row)}
          </ul>
        ) : pinned ? null : (
          <div className="v3-auto-empty">
            <p className="v3-type-body">
              {searchMissesOlder ? 'Nada entre as execuções já carregadas. A busca não vê as mais antigas.' : filtered ? 'Nenhuma execução neste filtro.' : EMPTY_TEXT[view]}
            </p>
            {view === 'attention' && !filtered ? <p className="v3-type-body-sm v3-auto-muted">{ATTENTION_HELP}</p> : null}
            <div className="v3-auto-inline-actions">
              {view === 'active' ? <Button variant="secondary" onClick={fromVanishing(() => chooseView('done'))}>Ver concluídas</Button> : null}
              {view === 'active' && !filtered && attention > 0 ? (
                <Button variant="secondary" onClick={fromVanishing(() => chooseView('attention'))}>{attention === 1 ? 'Ver 1 que pede atenção' : `Ver ${attentionText} que pedem atenção`}</Button>
              ) : null}
              {filtered ? <Button variant="secondary" onClick={fromVanishing(clearFilters)}>Limpar filtro</Button> : null}
            </div>
          </div>
        )}
      </div>

      {tab.state === 'ready' && tab.truncated ? <p className="v3-type-caption v3-auto-muted">Mostrando as 200 mais recentes.</p> : null}
      {tab.state === 'ready' && tab.hasMore ? (
        <div className="v3-auto-runs__more">
          {text && ordered.length > 0 ? <p className="v3-type-caption v3-auto-muted">A busca não vê as execuções mais antigas.</p> : null}
          {tab.moreError ? <p className="v3-msg v3-msg--err" role="alert">Não consegui carregar mais.</p> : null}
          <Button variant="secondary" onClick={loadMore} disabled={tab.loadingMore}>
            {tab.loadingMore ? 'Carregando…' : tab.moreError ? 'Tentar de novo' : 'Mostrar execuções mais antigas'}
          </Button>
        </div>
      ) : null}
      {tab.reachedEnd ? <p className="v3-type-caption v3-auto-muted">Não há execuções mais antigas.</p> : null}

      <div className="v3-auto-runnotes v3-type-caption v3-auto-muted">
        <p>Mudanças de card feitas com o servidor desligado não disparam depois.</p>
        <p>Execuções em espera usam o comando como estava quando dispararam; editar a automação só vale para disparos novos.</p>
      </div>
      <p className="v3-auto-sr-only" role="status">
        {spoken || (markedId && ids.includes(markedId) ? 'Execução marcada na lista.' : '')}
      </p>
    </div>
  )
}
