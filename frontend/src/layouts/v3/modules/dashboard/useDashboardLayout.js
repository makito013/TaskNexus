import { useCallback, useMemo, useRef, useState } from 'react'
import { monitorApi } from '../../../../services/monitorApi.js'
import { createSessionsPoll } from '../../sessions/sessionsPoll.js'
import { MAX_PANELS, MAX_TERMINAL_PANELS, countTerminals, panelKey } from '../monitor/activityModel.js'
import { WAITING_WIDGET_NAME } from './dashboardText.js'

// The widgets of the Dashboard, in order: the ONE caller of the grid routes in this module (dashboardWriteGuard.test.js).
//
//   useDashboardLayout({ onLateRemoval }?) -> {
//     status: 'loading' | 'ready' | 'failed', retrying, layouts, limits,
//     watch(),    // starts reading (now, every 7 s, on focus and when the tab becomes visible); returns stop
//     retry(),
//     addGrid(name, origins?), addWaiting(), move(id, direction), remove(id), restore(layout),
//     pin(id, panels) (over the caps too: the new ones wait for a seat), unpin(id, keys) (at most 12 keys),
//     swap(id, incoming, outgoing) (panel keys), update(id, { name?, auto? }),
//     refresh(),  // reads the list in turn with the writes -> { ok: true, layouts } (layouts null: it could not)
//   }
//
// The writes resolve { ok: true, layout } or { ok: false, code } and never reject. A move adds { position, total } (from
// 1); `existing: true` says the "waiting" widget was already there and nothing was sent. Codes of this device: 'gone'
// (the widget already left the list here), 'too_many_layouts', 'request_failed'; any other is the server's.
//
// - No network before watch(): the hook lives in the shell, but only the open screen reads. After stop() the list and
//   the writes go on working (the "Desfazer" of a toast works on any screen).
// - The writes run one at a time, always over the latest list. A read never waits for them nor they for it: a read that
//   crossed a write is dropped, because its list may be older than the answer of the write.
// - A write with no answer (or a 5xx) may have reached the server: the list is read again, in the same turn, to tell.
// - When that read fails too, a removal answers 'request_failed' and its copy is kept. onLateRemoval(layout) is called
//   once a later list, or a 404, shows that the widget did leave; a removal or a move that finds it out answers 'gone'.
const SOURCE = 'dashboard'
export const DEFAULT_DASHBOARD_LIMITS = Object.freeze({ max_layouts: 8, max_name_length: 24 })

const INITIAL = Object.freeze({ status: 'loading', layouts: Object.freeze([]), limits: DEFAULT_DASHBOARD_LIMITS })
const FAILED = Object.freeze({ ok: false, code: 'request_failed' })
const GONE = Object.freeze({ ok: false, code: 'gone' })
const TOO_MANY = Object.freeze({ ok: false, code: 'too_many_layouts' })

const isLayout = (value) => Boolean(value) && typeof value === 'object' && typeof value.id === 'string'
const isLayoutList = (value) => Array.isArray(value) && value.every(isLayout)

function limitsOf(value) {
  const limits = { ...DEFAULT_DASHBOARD_LIMITS }
  for (const key of Object.keys(limits)) {
    if (Number.isInteger(value?.[key]) && value[key] > 0) limits[key] = value[key]
  }
  return limits
}

const sameJson = (left, right) => JSON.stringify(left) === JSON.stringify(right)

// JSON with the keys of every object in order, so two equal contents are equal texts.
const canonical = (value) => JSON.stringify(value ?? null, (_key, entry) => (
  entry && typeof entry === 'object' && !Array.isArray(entry)
    ? Object.fromEntries(Object.keys(entry).sort().map((name) => [name, entry[name]]))
    : entry
))

const kindOf = (layout) => layout.kind ?? 'chat_grid'
const contentOf = (layout) => canonical([layout.name, kindOf(layout), layout.panels ?? [], layout.auto, layout.removed_keys ?? []])
const waitingOf = (layouts) => layouts.find((layout) => kindOf(layout) === 'waiting')

// `stored` is `{ origins: { origin: since } }`, `sent` is `{ origins: [origin] }`; both null when off.
const sameOrigins = (stored, sent) => canonical(Object.keys(stored?.origins ?? {}).sort()) === canonical([...(sent?.origins ?? [])].sort())

async function sendWrite(call) {
  const answer = await call()
  if (!isLayoutList(answer?.layouts) || !isLayout(answer.layout)) throw new Error('unreadable answer of a grid write')
  return answer
}

export function useDashboardLayout({ onLateRemoval } = {}) {
  const [state, setState] = useState(INITIAL)
  const [retrying, setRetrying] = useState(false)

  const listRef = useRef(null) // null until the first list arrives
  const limitsRef = useRef(DEFAULT_DASHBOARD_LIMITS)
  // Moves on at the start and the end of a write and with every list applied: a poll read counts only if it did not.
  const versionRef = useRef(0)
  const queueRef = useRef(Promise.resolve())
  const pollRef = useRef(null)
  const retryingRef = useRef(false)
  const unconfirmedRef = useRef(new Map()) // id -> the copy of a widget whose removal had no answer
  const onLateRemovalRef = useRef(onLateRemoval)
  onLateRemovalRef.current = onLateRemoval

  // Compared by content, never by `revision`: a move changes the order and no revision.
  const commit = useCallback((layouts, limits = limitsRef.current) => {
    versionRef.current += 1
    if (listRef.current === null || !sameJson(listRef.current, layouts)) listRef.current = layouts
    if (!sameJson(limitsRef.current, limits)) limitsRef.current = limits
    const next = { status: 'ready', layouts: listRef.current, limits: limitsRef.current }
    setState((current) => (
      current.status === 'ready' && current.layouts === next.layouts && current.limits === next.limits ? current : next
    ))
  }, [])

  const confirmRemoval = useCallback((id) => {
    const layout = unconfirmedRef.current.get(id)
    if (unconfirmedRef.current.delete(id)) onLateRemovalRef.current?.(layout)
  }, [])

  // Every list of the server comes in here: it also tells how the unconfirmed removals ended. A list edited on this
  // device proves nothing about them and goes straight to commit().
  const receive = useCallback((layouts, limits) => {
    commit(layouts, limits)
    const present = new Set(layouts.map((layout) => layout.id))
    for (const id of [...unconfirmedRef.current.keys()]) {
      if (present.has(id)) unconfirmedRef.current.delete(id)
      else confirmRemoval(id)
    }
  }, [commit, confirmRemoval])

  const fetchList = useCallback(async () => {
    try {
      const answer = await monitorApi.fetchGrids({ source: SOURCE })
      return isLayoutList(answer?.layouts) ? { layouts: answer.layouts, limits: limitsOf(answer.limits) } : null
    } catch {
      return null // the caller tells the person
    }
  }, [])

  // ---- reading

  const pollRead = useCallback(async () => {
    if (document.hidden) return
    const version = versionRef.current
    const read = await fetchList()
    if (version !== versionRef.current) return
    if (read) receive(read.layouts, read.limits)
    else if (listRef.current === null) setState({ ...INITIAL, status: 'failed' })
  }, [receive, fetchList])

  const watch = useCallback(() => {
    if (listRef.current === null) setState(INITIAL)
    const poll = createSessionsPoll({ run: pollRead })
    const onFocus = () => { void poll.trigger() }
    pollRef.current = poll
    window.addEventListener('focus', onFocus)
    poll.start()
    return () => {
      poll.stop()
      window.removeEventListener('focus', onFocus)
      if (pollRef.current === poll) pollRef.current = null
    }
  }, [pollRead])

  // The status stays 'failed' meanwhile, so the button that was pressed stays on the screen.
  const retry = useCallback(async () => {
    if (retryingRef.current) return
    retryingRef.current = true
    setRetrying(true)
    await pollRef.current?.trigger()
    retryingRef.current = false
    setRetrying(false)
  }, [])

  // ---- writing

  const enqueue = useCallback((task) => {
    const job = queueRef.current.then(async () => {
      if (listRef.current === null) return FAILED
      versionRef.current += 1
      try {
        return await task()
      } catch {
        return FAILED
      } finally {
        versionRef.current += 1
      }
    })
    queueRef.current = job
    return job
  }, [])

  // A read inside the turn of a write: it always counts. -> the list, or null when it could not be read.
  const reread = useCallback(async () => {
    const read = await fetchList()
    if (!read) return null
    receive(read.layouts, read.limits)
    return listRef.current
  }, [receive, fetchList])

  // Sends one write. `landed(layouts)` looks for its effect in the list when no answer came back; `refused(error)` does
  // what a refusal of the server asks for; `unknown()` runs when nothing tells whether the write arrived.
  const send = useCallback(async ({ call, landed, refused, unknown }) => {
    let answer
    try {
      answer = await sendWrite(call)
    } catch (error) {
      if (error?.status < 500) {
        await refused?.(error)
        return { ok: false, code: error.code ?? 'request_failed' }
      }
      const layouts = await reread()
      // Without that read, a poll that landed during the write may already show it.
      const layout = landed(layouts ?? listRef.current)
      if (layout) return { ok: true, layout }
      if (!layouts) unknown?.()
      return FAILED
    }
    receive(answer.layouts)
    // Only an "add" says who found no seat.
    return { ok: true, layout: answer.layout, ...(answer.waiting_keys && { waitingKeys: answer.waiting_keys }) }
  }, [receive, reread])

  const create = useCallback((body, matches) => {
    const before = new Set(listRef.current.map((layout) => layout.id))
    return send({
      call: () => monitorApi.createGrid({ source: SOURCE, ...body }),
      landed: (layouts) => layouts.find((layout) => !before.has(layout.id) && matches(layout)),
      refused: (error) => (error.code === 'too_many_layouts' ? reread() : null),
    })
  }, [send, reread])

  const isFull = () => listRef.current.length >= limitsRef.current.max_layouts

  // The widget left on another device: it goes from the list here too, even if the list cannot be read.
  const dropGone = useCallback(async (id) => {
    if (await reread()) return
    commit(listRef.current.filter((layout) => layout.id !== id))
    confirmRemoval(id)
  }, [commit, confirmRemoval, reread])

  // The answer of a write on a widget whose removal was unconfirmed (`wasUnconfirmed`): if the widget is out of the list,
  // onLateRemoval already told, and it was this device that took it out.
  const settled = (wasUnconfirmed, id, result) => (
    wasUnconfirmed && !listRef.current.some((layout) => layout.id === id) ? GONE : result
  )

  const addGrid = useCallback((name, origins = []) => enqueue(async () => {
    // The place may have been opened by another device.
    if (isFull()) await reread()
    if (isFull()) return TOO_MANY
    const trimmed = name.trim()
    const body = { name: trimmed, kind: 'chat_grid' }
    if (origins.length > 0) body.auto = { origins }
    return create(body, (layout) => layout.name === trimmed && kindOf(layout) === 'chat_grid')
  }), [enqueue, reread, create])

  // The server does not keep the "waiting" widget unique: the list is read right before.
  const addWaiting = useCallback(() => enqueue(async () => {
    if (!(await reread())) return FAILED
    const existing = waitingOf(listRef.current)
    if (existing) return { ok: true, layout: existing, existing: true }
    if (isFull()) return TOO_MANY
    return create({ name: WAITING_WIDGET_NAME, kind: 'waiting' }, (layout) => kindOf(layout) === 'waiting')
  }), [enqueue, reread, create])

  // Writes a removed widget again, from the copy the server handed back: a new id, everything else as it was. The poll
  // may be stopped (the undo works on any screen), so the list is always read first.
  const restore = useCallback((layout) => enqueue(async () => {
    if (!(await reread())) return FAILED
    const kind = kindOf(layout)
    const existing = kind === 'waiting' ? waitingOf(listRef.current) : null
    if (existing) return { ok: true, layout: existing, existing: true }
    if (isFull()) return TOO_MANY
    const panels = layout.panels ?? []
    const body = { name: layout.name, kind, panels, removedKeys: layout.removed_keys ?? [] }
    // A grid with a tray comes back with all of it.
    if (panels.length > MAX_PANELS || countTerminals(panels) > MAX_TERMINAL_PANELS) body.overflow = true
    if (Number.isInteger(layout.position)) body.index = layout.position
    if (layout.auto) body.auto = layout.auto
    // Without an answer only an equal grid is this one: this copy is the only one left.
    const content = contentOf(layout)
    return create(body, (candidate) => contentOf(candidate) === content)
  }), [enqueue, reread, create])

  const move = useCallback((id, direction) => enqueue(async () => {
    const index = listRef.current.findIndex((layout) => layout.id === id)
    if (index < 0) return GONE
    const target = index + (direction === 'earlier' ? -1 : 1)
    const wasUnconfirmed = unconfirmedRef.current.has(id)
    let result = { ok: true, layout: listRef.current[index] }
    if (target >= 0 && target < listRef.current.length) {
      result = await send({
        call: () => monitorApi.moveGrid(id, direction),
        landed: (layouts) => (layouts[target]?.id === id ? layouts[target] : null),
        refused: (error) => (error.status === 404 ? dropGone(id) : null),
      })
    }
    if (!result.ok) return settled(wasUnconfirmed, id, result)
    const { length: total } = listRef.current
    return { ...result, position: listRef.current.findIndex((layout) => layout.id === id) + 1, total }
  }), [enqueue, send, dropGone])

  const remove = useCallback((id) => enqueue(async () => {
    const position = listRef.current.findIndex((layout) => layout.id === id)
    if (position < 0) return GONE
    const layout = { ...listRef.current[position], position }
    const wasUnconfirmed = unconfirmedRef.current.has(id)
    const result = await send({
      call: () => monitorApi.deleteGrid(id, layout.revision),
      landed: (layouts) => (layouts.some((other) => other.id === id) ? null : layout),
      unknown: () => unconfirmedRef.current.set(id, layout),
      refused: (error) => {
        if (error.status === 404) return dropGone(id)
        const current = error.body?.layout
        // It changed on another device: the person sees it as it is now and decides again.
        if (error.code === 'layout_conflict' && isLayout(current)) {
          unconfirmedRef.current.delete(id)
          commit(listRef.current.map((other) => (other.id === id ? current : other)))
        }
        return null
      },
    })
    return settled(wasUnconfirmed, id, result)
  }), [enqueue, send, dropGone, commit])

  // One write on the panels or the rule of a grid. `done(layout)`: its effect is already there.
  const writeGrid = useCallback((id, call, done) => enqueue(async () => {
    if (!listRef.current.some((layout) => layout.id === id)) return GONE
    return send({
      call,
      landed: (layouts) => layouts.find((layout) => layout.id === id && done(layout)),
      refused: (error) => (error.status === 404 ? dropGone(id) : null),
    })
  }), [enqueue, send, dropGone])

  // Pinning twice changes nothing, so an answer that got lost is asked for again: only it says who found no seat and who
  // had already ended.
  const pin = useCallback((id, panels) => writeGrid(
    id,
    async () => {
      const call = () => sendWrite(() => monitorApi.pinGrid(id, panels, { overflow: true }))
      try {
        return await call()
      } catch (error) {
        if (error?.status < 500) throw error
        return call()
      }
    },
    (layout) => panels.every((panel) => (layout.panels ?? []).some((stored) => panelKey(stored) === panelKey(panel))),
  ), [writeGrid])

  const unpin = useCallback((id, keys) => writeGrid(
    id,
    () => monitorApi.unpinGrid(id, keys),
    (layout) => !(layout.panels ?? []).some((stored) => keys.includes(panelKey(stored)))
      && keys.every((key) => (layout.removed_keys ?? []).includes(key)),
  ), [writeGrid])

  const swap = useCallback((id, incoming, outgoing) => writeGrid(
    id,
    () => monitorApi.swapGrid(id, incoming, outgoing),
    // The one that left is out of the stored panels or the last of them.
    (layout) => {
      const keys = (layout.panels ?? []).map(panelKey)
      return keys.includes(incoming) && (!keys.includes(outgoing) || keys.at(-1) === outgoing)
    },
  ), [writeGrid])

  const update = useCallback((id, changes) => writeGrid(
    id,
    () => monitorApi.updateGrid(id, changes),
    (layout) => (changes.name === undefined || layout.name === changes.name)
      && (changes.auto === undefined || sameOrigins(layout.auto, changes.auto)),
  ), [writeGrid])

  // The grids of the monitors the Dashboard replaced. -> [{ id, name, source, workspace_key, panel_count, revision }] or null.
  const savedGrids = useCallback(async () => {
    try {
      const answer = await monitorApi.fetchSavedGrids()
      return Array.isArray(answer?.grids) ? answer.grids : null
    } catch {
      return null // offered again the next time the Dashboard opens
    }
  }, [])

  // -> { ok, grids: the ones still saved, created }
  const importSavedGrids = useCallback((ids) => enqueue(async () => {
    try {
      const answer = await monitorApi.importSavedGrids(ids)
      if (!isLayoutList(answer?.layouts)) throw new Error('unreadable answer of an import')
      receive(answer.layouts)
      return { ok: true, grids: answer.grids, created: answer.created }
    } catch {
      await reread() // it may have arrived
      return FAILED
    }
  }), [enqueue, receive, reread])

  const discardSavedGrids = useCallback((grids) => enqueue(async () => {
    const answer = await monitorApi.discardSavedGrids(grids)
    return { ok: true, grids: answer.grids }
  }), [enqueue])

  const refresh = useCallback(() => enqueue(async () => ({ ok: true, layouts: await reread() })), [enqueue, reread])

  const { status, layouts, limits } = state
  return useMemo(
    () => ({ status, retrying, layouts, limits, watch, retry, addGrid, addWaiting, move, remove, restore, pin, unpin, swap, update, refresh, savedGrids, importSavedGrids, discardSavedGrids }),
    [status, retrying, layouts, limits, watch, retry, addGrid, addWaiting, move, remove, restore, pin, unpin, swap, update, refresh, savedGrids, importSavedGrids, discardSavedGrids],
  )
}
