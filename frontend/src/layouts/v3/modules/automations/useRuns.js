import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from 'react'
import { automationsApi } from '../../../../services/automationsApi.js'
import { RUN_VIEWS, isActive, viewOf } from './runStates.js'
import { markRunSeen } from './runsSeen.js'

export const RUNS_POLL_MS = 3000
const PAGE = 50

const tabVisible = () => typeof document === 'undefined' || document.visibilityState !== 'hidden'

// Calls `read` every 3 s while the tab is visible, and at once when it comes back. Returns the function that stops it.
function pollWhileVisible(read) {
  const readIfVisible = () => {
    if (tabVisible()) read()
  }
  const timer = window.setInterval(readIfVisible, RUNS_POLL_MS)
  document.addEventListener('visibilitychange', readIfVisible)
  return () => {
    window.clearInterval(timer)
    document.removeEventListener('visibilitychange', readIfVisible)
  }
}

// The newest runs of every kind (GET /api/automations/runs), polled. What the badges, the queue, the announcer and the
// parent of a run read; the lists of the tab "Execuções" have their own source (useRunTab below).
// One of the two files that write (cancel, retryNow, continueRun, switchAgent, ack, triage, untriage); see automationWriteGuard.test.js.
//   -> { status, runs, summary, error, refetch, cancel, retryNow, continueRun, switchAgent, ack, triage, untriage }
//   summary: { attention, attention_capped, active }, counted by the server over every run; null until it arrives.
export function useRuns() {
  const [state, setState] = useState({ status: 'loading', runs: [], summary: null, error: null })
  const latestRef = useRef(0)
  const inFlightRef = useRef(false)
  const decisionsRef = useRef(new Map())

  // `force`: a read after an action. It does not wait for the one in flight (that one may have started before the action
  // and would paint the old state): it takes the newest ticket, so the older answer is dropped.
  // Resolves to the summary it read, or null when the read failed or a newer one took its place.
  const readHead = useCallback((force = false) => {
    if (inFlightRef.current && !force) return Promise.resolve(null)
    inFlightRef.current = true
    latestRef.current += 1
    const ticket = latestRef.current
    return automationsApi.fetchRuns({ limit: PAGE, summary: 1 }).then(
      (body) => {
        if (ticket !== latestRef.current) return null
        const summary = body.summary ?? null
        setState({ status: 'ready', runs: body.runs, summary, error: null })
        return summary
      },
      (error) => {
        if (ticket !== latestRef.current) return null
        setState((current) => (current.status === 'ready' ? { ...current, error } : { ...current, status: 'failed', error }))
        return null
      },
    ).finally(() => {
      if (ticket === latestRef.current) inFlightRef.current = false
    })
  }, [])

  useEffect(() => {
    readHead()
    const stop = pollWhileVisible(() => readHead())
    return () => {
      latestRef.current += 1
      // The read that is out no longer counts: a new mount (React's StrictMode does one at once) must not wait for it.
      inFlightRef.current = false
      stop()
    }
  }, [readHead])

  const retry = useCallback(() => {
    setState((current) => (current.status === 'failed' ? { ...current, status: 'loading', error: null } : current))
    return readHead()
  }, [readHead])

  // Every action on a run is followed by a read of the head: the row shows what the server now says, never a guess.
  const act = useCallback(
    (call) => call.then((answer) => {
      readHead(true)
      return answer
    }, (error) => {
      // A 409 (the run is no longer waiting) means the list in memory is stale.
      if (error?.status === 409) readHead(true)
      throw error
    }),
    [readHead],
  )
  const cancel = useCallback((runId) => act(automationsApi.cancelRun(runId)), [act])
  const retryNow = useCallback((runId) => act(automationsApi.retryNow(runId)), [act])
  const continueRun = useCallback((runId) => act(automationsApi.continueRun(runId)), [act])
  const switchAgent = useCallback((runId, agentId) => act(automationsApi.switchAgent(runId, agentId)), [act])
  // `endedAt`: given for a failure, which is then also marked as seen on this device. Marked inside the call, so the
  // mark is there before the read that follows.
  const ack = useCallback((runId, endedAt) => act(automationsApi.ackRun(runId).then((answer) => {
    markRunSeen(runId, endedAt)
    return answer
  })), [act])

  // The decision of the person on an ended run, and its undoing. Two of them on the same run go out one after the other:
  // the server applies them in the order they arrive, and an undo that overtook its decision would be lost.
  //   -> { run, summary }: the run the server answered, and a promise of the summary read right after it
  const decide = useCallback((runId, send) => {
    const previous = decisionsRef.current.get(runId)
    const call = previous ? previous.then(send) : send()
    const settled = call.then(() => {}, () => {})
    decisionsRef.current.set(runId, settled)
    settled.then(() => {
      if (decisionsRef.current.get(runId) === settled) decisionsRef.current.delete(runId)
    })
    return call.then((run) => ({ run, summary: readHead(true) }), (error) => {
      // 409 (it is not an ended run) and 404 (it is gone): the list in memory is stale.
      if (error?.status === 409 || error?.status === 404) readHead(true)
      throw error
    })
  }, [readHead])
  const triage = useCallback((runId, outcome) => decide(runId, () => automationsApi.triageRun(runId, outcome)), [decide])
  const untriage = useCallback((runId) => decide(runId, () => automationsApi.untriageRun(runId)), [decide])

  return useMemo(
    () => ({ ...state, refetch: retry, cancel, retryNow, continueRun, switchAgent, ack, triage, untriage }),
    [state, retry, cancel, retryNow, continueRun, switchAgent, ack, triage, untriage],
  )
}

const VIEW_OF_ID = Object.fromEntries(RUN_VIEWS.map((item) => [item.id, item]))
const newPage = () => ({
  state: 'loading', runs: [], cursor: null, older: false, error: null, loadingMore: false, moreError: null,
  // The read whose answer still counts (null: none), and how many times the list was replaced under a "load more".
  reading: null, epoch: 0,
})
const cursorOf = (body) => (body.next_before === null || body.next_before === undefined ? null : { before: body.next_before, beforeId: body.next_before_id })

// Whether a row in memory would sit above `last` (the end of a fresh first page) in the order of the server. Such a row
// is not in that page, so it left the tab.
function sortsAbove(run, last) {
  if (typeof run.sort_at !== 'number' || typeof last.sort_at !== 'number') return false
  return run.sort_at > last.sort_at || (run.sort_at === last.sort_at && String(run.id) > String(last.id))
}

// Puts a fresh first page into what is in memory. A paged tab keeps the older rows below it (nothing vanishes or repeats
// when new runs push the others down); the queues, and a list that fits in one page, are simply replaced.
function applyFirstPage(page, body, paged) {
  const fresh = body.runs
  const cursor = cursorOf(body)
  // The two lists touch only at a row that is still in its place (same id, same `sort_at`). Without one, more than a page of
  // new runs arrived, and keeping the old rows would hide the gap. A row that moved up (a failure that repeated, a run just
  // triaged) is in both lists and proves nothing.
  const placeOf = new Map(fresh.map((run) => [run.id, run.sort_at]))
  const joined = paged && cursor !== null && page.runs.some((run) => placeOf.has(run.id) && placeOf.get(run.id) === run.sort_at)
  if (joined) {
    const last = fresh[fresh.length - 1]
    const tail = page.runs.filter((run) => !placeOf.has(run.id) && !sortsAbove(run, last))
    page.runs = [...fresh, ...tail]
    // With rows kept below the fresh page, the cursor in memory already marks the end of them.
    if (tail.length === 0) {
      page.cursor = cursor
      page.older = false
    }
    return
  }
  page.runs = fresh
  page.cursor = cursor
  page.older = false
  page.epoch += 1
}

// The list of one tab of "Execuções", filtered by the server (`view`, and optionally one automation). Each tab and
// automation keeps its own list, so going back to one shows it at once and reads it again. Only the first page is polled.
//   view: an id of RUN_VIEWS, or null (nothing is read: the address is still being resolved)
//   -> { state: 'idle' | 'loading' | 'ready' | 'failed', runs, error, truncated, hasMore, reachedEnd, loadingMore,
//        moreError, refetch, loadMore, decide, shown }
//   truncated: the server has more than a queue shows; reachedEnd: older pages were loaded, down to the last one
//   loadMore() -> Promise of the ids it added, or null when it failed
//   decide(runId, triage, send): shows the run as triaged (or not, with null) at once, and calls `send`, which goes to
//     the server; a refusal puts the run back and rejects. shown(run): a run of elsewhere, with that same view applied.
export function useRunTab({ view, automationId = null }) {
  const pagesRef = useRef(new Map())
  const pendingRef = useRef(new Map())
  const targetRef = useRef(null)
  const [version, repaint] = useReducer((count) => count + 1, 0)
  const key = view ? `${view}|${automationId ?? ''}` : null
  targetRef.current = view ? { key, view, automationId: automationId || undefined, ...VIEW_OF_ID[view] } : null

  const read = useCallback((force = false) => {
    const target = targetRef.current
    if (!target) return Promise.resolve()
    if (!pagesRef.current.has(target.key)) pagesRef.current.set(target.key, newPage())
    const page = pagesRef.current.get(target.key)
    if (page.reading && !force) return Promise.resolve()
    const ticket = {}
    page.reading = ticket
    return automationsApi.fetchRuns({ view: target.view, automationId: target.automationId, limit: target.limit }).then(
      (body) => {
        if (page.reading !== ticket) return
        page.reading = null
        applyFirstPage(page, body, target.paged)
        page.state = 'ready'
        page.error = null
        repaint()
      },
      (error) => {
        if (page.reading !== ticket) return
        page.reading = null
        // A list already on screen stays while a poll fails; only the first read can fail the tab.
        if (page.state !== 'ready') page.state = 'failed'
        page.error = error
        repaint()
      },
    )
  }, [])

  useEffect(() => {
    if (!key) return undefined
    const pages = pagesRef.current
    read()
    const stop = pollWhileVisible(() => read())
    return () => {
      stop()
      // The answer of a tab that was left does not count: it is read again on the way back.
      const page = pages.get(key)
      if (page) page.reading = null
    }
  }, [key, read])

  const refetch = useCallback(() => {
    const page = pagesRef.current.get(targetRef.current?.key)
    if (page?.state === 'failed') {
      page.state = 'loading'
      repaint()
    }
    return read(true)
  }, [read])

  const loadMore = useCallback(() => {
    const target = targetRef.current
    const page = pagesRef.current.get(target?.key)
    if (!target?.paged || !page?.cursor || page.loadingMore) return Promise.resolve([])
    const { epoch } = page
    page.loadingMore = true
    page.moreError = null
    repaint()
    return automationsApi.fetchRuns({ view: target.view, automationId: target.automationId, limit: target.limit, ...page.cursor }).then(
      (body) => {
        page.loadingMore = false
        repaint()
        if (page.epoch !== epoch) return []
        const known = new Set(page.runs.map((run) => run.id))
        const added = body.runs.filter((run) => !known.has(run.id))
        page.runs = [...page.runs, ...added]
        page.cursor = cursorOf(body)
        page.older = true
        return added.map((run) => run.id)
      },
      (error) => {
        page.loadingMore = false
        page.moreError = error
        repaint()
        return null
      },
    )
  }, [])

  const decide = useCallback((runId, triage, send) => {
    const pending = { triage }
    pendingRef.current.set(runId, pending)
    repaint()
    // Two decisions in a row on one run: only the last one still has something to take off the screen.
    const settle = () => {
      if (pendingRef.current.get(runId) !== pending) return false
      pendingRef.current.delete(runId)
      return true
    }
    return send().then((answer) => {
      // Every list in memory learns it, and a read that left before the decision no longer counts: neither may paint the
      // old state back once the pending mark is gone.
      for (const page of pagesRef.current.values()) {
        page.reading = null
        page.runs = page.runs.map((run) => (run.id === runId ? { ...run, ...answer?.run, triage } : run))
      }
      const last = settle()
      repaint()
      if (last) read(true)
      return answer
    }, (error) => {
      settle()
      repaint()
      read(true)
      throw error
    })
  }, [read])

  const shown = useCallback((run) => {
    const pending = run && pendingRef.current.get(run.id)
    return pending ? { ...run, triage: pending.triage } : run
  }, [])

  const page = key ? pagesRef.current.get(key) ?? null : null
  const pageRuns = page?.runs
  const runs = useMemo(
    () => (pageRuns ?? []).map(shown).filter((run) => viewOf(run) === view),
    // `version` stands for the pending decisions, which live in a ref.
    [pageRuns, view, shown, version],
  )
  const paged = Boolean(view && VIEW_OF_ID[view].paged)
  return {
    state: key ? page?.state ?? 'loading' : 'idle',
    runs,
    error: page?.error ?? null,
    truncated: !paged && Boolean(page?.cursor),
    hasMore: paged && Boolean(page?.cursor),
    reachedEnd: paged && Boolean(page?.older) && !page.cursor,
    loadingMore: page?.loadingMore ?? false,
    moreError: page?.moreError ?? null,
    refetch,
    loadMore,
    decide,
    shown,
  }
}

const NO_RUN = { id: null, state: 'idle', run: null }

// One run by its id (the "?run=" of an address), whichever tab it is in. While it is active it is read again every 3 s.
//   -> { state: 'idle' | 'loading' | 'ready' | 'missing' | 'failed', run, refetch, patch }
export function useRunById(id) {
  const [answer, setAnswer] = useState(NO_RUN)
  const ticketRef = useRef(0)

  const read = useCallback(() => {
    ticketRef.current += 1
    const ticket = ticketRef.current
    return automationsApi.fetchRun(id).then(
      (run) => {
        if (ticket === ticketRef.current) setAnswer({ id, state: 'ready', run })
      },
      (error) => {
        if (ticket !== ticketRef.current) return
        // The run already on screen stays while a later read fails.
        setAnswer((current) => (current.id === id && current.state === 'ready' ? current : { id, state: error?.status === 404 ? 'missing' : 'failed', run: null }))
      },
    )
  }, [id])

  useEffect(() => {
    if (id) read()
    return () => {
      ticketRef.current += 1
    }
  }, [id, read])

  // The answer of another id is never shown, not even for one render.
  const current = !id ? NO_RUN : answer.id === id ? answer : { id, state: 'loading', run: null }
  const watching = current.run !== null && isActive(current.run)
  useEffect(() => (watching ? pollWhileVisible(read) : undefined), [watching, read])

  const refetch = useCallback(() => {
    setAnswer(NO_RUN)
    return read()
  }, [read])
  // What an action of the person answered, without another read.
  const patch = useCallback((runId, fields) => {
    setAnswer((now) => (now.run?.id === runId ? { ...now, run: { ...now.run, ...fields } } : now))
  }, [])
  return { state: current.state, run: current.run, refetch, patch }
}
