import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { monitorApi } from '../../../../services/monitorApi.js'
import { MAX_PANELS, MAX_TERMINAL_PANELS, countTerminals, panelKey } from './activityModel.js'
import { useActiveGrid } from './monitorPrefs.js'

// The named grids of one source (contract C24, C26.1): the ONE caller of the grid routes of monitorApi
// (monitorWriteGuard.test.js). The file keeps its name because the guard and C26.1 name it.
//
//   useMonitorLayout({ source, workspaceKey }) -> {
//     status: 'loading' | 'ready' | 'failed',
//     layouts, limits, activeId, active, panels,   // panels = active.panels
//     busy,                                        // a write of this device is queued or in flight
//     notice,                                      // null | { id, kind, text, speech } (GRID_NOTICE)
//     undo,                                        // null | { layout, refusal: null | { code, text, speech } }
//     select(id), create(), rename(id, name), remove(id), undoRemove(), dismissUndo(), dismissNotice(),
//     move(id, direction), pin(panels), unpin(key, gridId?), retry(),
//   }
//
// A screen that shows several grids of a scope at once still calls this hook ONCE and takes each grid from `layouts` (a
// second instance would read the writes of the first as another device's). `unpin(key)` takes the panel off the active
// grid; `unpin(key, gridId)` off that grid, whichever is active: a grid the list lacks is 'layout_not_found', never
// another one, and the write is always sent, also for a key that is not in its `panels` (the server decides).
//
// The writes resolve { ok: true, layout } (the grid the server wrote: created, renamed, moved, deleted, restored or pinned
// into) or { ok: false, code }; none of them rejects. Codes of this device: 'layout_not_ready' (the list was not read yet,
// or the source changed meanwhile), 'too_many_layouts', 'too_many_panels', 'too_many_terminal_panels',
// 'layout_name_invalid', 'last_layout', 'nothing_to_undo', 'request_failed' (no answer, or an answer that is not the
// contract's); any other is the server's.
//
// - Writes and reads of this device run one after the other in one queue (C138): a re-read asked before a write is
//   answered before that write is sent, so an older list never replaces a newer one. Nothing is written before the first
//   read. Each answer replaces the whole list: that is how a device that lagged behind receives what another one did.
// - Re-read (GET only): on mount, when the tab becomes visible again and on the window's focus, at most once every
//   REREAD_MIN_INTERVAL_MS (A10). No polling.
// - A change made by another device (C26.4, C147) shows the 'merged' notice: a grid whose revision grew by more than this
//   device's own write explains, or ids that differ from what this device expected (on a re-read, also their order). The
//   first read and a grid still virtual on this device (revision 0) never count.
// - The active grid is per device (monitorPrefs). A stored one the list lacks falls back to the first grid silently (CA05);
//   the active grid deleted elsewhere falls to its neighbour with the 'deleted_elsewhere' notice; another grid found
//   deleted by a write (404) keeps the active one and shows 'other_deleted_elsewhere'.
export const REREAD_MIN_INTERVAL_MS = 2000

export const DEFAULT_GRID_LIMITS = Object.freeze({
  max_layouts: 8, max_panels: MAX_PANELS, max_terminal_panels: MAX_TERMINAL_PANELS, max_name_length: 24,
})

// The id of the default grid of a scope, which is also the scope key of the active grid in monitorPrefs.
export function defaultGridId(source, workspaceKey) {
  return source === 'project' ? `project:${workspaceKey}` : 'automations'
}

const panelCount = (count) => `${count} ${count === 1 ? 'painel' : 'painéis'}`

// The texts of the grids (06-tl.md, table 0.6): the one source for the components and the screen.
export const gridText = {
  created: (name) => `Grade “${name}” criada.`,
  opened: (name, count) => `Grade “${name}” aberta. ${panelCount(count)}.`,
  moved: (name, position, total) => `“${name}” movida para a posição ${position} de ${total}.`,
  deleted: (name) => `Grade “${name}” excluída. Há um botão Desfazer na barra de grades.`,
  restored: (name) => `Grade “${name}” restaurada.`,
  pinned: (title, name) => `“${title}” fixado na grade “${name}”.`,
  unpinned: (title, name) => `“${title}” solto da grade “${name}”.`,
  tooManyLayouts: (max) => `Limite de ${max} grades. Exclua uma para criar outra.`,
  nameEmpty: 'Digite um nome para a grade.',
  nameTooLong: (length) => `Use até 24 caracteres. Este tem ${length}.`,
  nameRefused: 'Use um nome de 1 a 24 caracteres, sem caracteres invisíveis.',
  undoRefused: (max) => `Não deu para restaurar: já há ${max} grades. Exclua uma e toque em Desfazer de novo.`,
}

// notice.kind -> what the notice says. `speech` null: the block speaks for itself (role="alert") or says nothing.
export const GRID_NOTICE = {
  merged: { text: () => 'Atualizada com mudanças de outro aparelho.', speech: 'Grade atualizada com mudanças de outro aparelho.' },
  deleted_elsewhere: {
    text: (neighbour) => `Esta grade foi excluída em outro aparelho. Você está agora em “${neighbour}”.`,
    speech: 'Esta grade foi excluída em outro aparelho.',
  },
  // A grid that is not the active one (the phone's "Organizar" writes to any grid): the active one does not change.
  other_deleted_elsewhere: {
    // Without a known name (the gone grid was never read here) the sentence names none.
    text: (name) => (name ? `A grade “${name}” foi excluída em outro aparelho.` : 'Uma grade foi excluída em outro aparelho.'),
    speech: 'Uma grade foi excluída em outro aparelho.',
  },
  delete_conflict: {
    text: () => 'Esta grade mudou em outro aparelho. Confira antes de excluir.',
    speech: 'Esta grade mudou em outro aparelho. Confira antes de excluir.',
  },
  last_layout: { text: () => 'A última grade não pode ser excluída.', speech: null },
  write_failed: { text: () => 'Não consegui salvar a grade. Tente de novo.', speech: null },
}

const EMPTY = Object.freeze([])
const INITIAL = { status: 'loading', layouts: EMPTY, limits: DEFAULT_GRID_LIMITS }
const NOT_READY = { ok: false, code: 'layout_not_ready' }
const DIRECTIONS = ['earlier', 'later']

const isGrid = (value) => Boolean(value) && typeof value === 'object' && typeof value.id === 'string'
const withPanels = (layout) => (Array.isArray(layout.panels) ? layout : { ...layout, panels: [] })

// The list of an answer, or null when it is not the contract's (the server never sends an empty list).
function gridsOf(value) {
  if (!Array.isArray(value) || value.length === 0 || !value.every(isGrid)) return null
  return value.map(withPanels)
}

function limitsOf(value) {
  const limits = { ...DEFAULT_GRID_LIMITS }
  for (const key of Object.keys(limits)) {
    if (Number.isInteger(value?.[key]) && value[key] > 0) limits[key] = value[key]
  }
  return limits
}

const idsOf = (layouts) => layouts.map((layout) => layout.id)
const sameSet = (left, right) => left.length === right.length && left.every((id) => right.includes(id))

// The stored choice when the list has it, else the first grid (CA05).
const effectiveActiveId = (layouts, storedId) => (
  layouts.some((layout) => layout.id === storedId) ? storedId : layouts[0]?.id ?? null
)

// The grid that takes the place of `goneId`: the one now at its old index, or the previous one if it was the last.
function neighbourOf(known, goneId, next) {
  const index = Math.max(0, known.findIndex((layout) => layout.id === goneId))
  return next[Math.min(index, next.length - 1)]
}

// Whether `next` holds a change this device did not make. `ownId`: the grid this device just wrote (its revision may grow
// by one). `expectedIds`: the ids this device expects after its own write; without it (a re-read) the order counts too.
function changedElsewhere(known, next, { ownId = null, expectedIds = null } = {}) {
  const knownById = new Map(known.map((layout) => [layout.id, layout]))
  const revisionJumped = next.some((layout) => {
    const before = knownById.get(layout.id)
    if (!before || !(before.revision > 0)) return false
    return layout.revision > before.revision + (layout.id === ownId ? 1 : 0)
  })
  if (revisionJumped) return true
  if (expectedIds) return !sameSet(idsOf(next), expectedIds)
  return idsOf(next).join('\n') !== idsOf(known).join('\n')
}

// "Grade N" with the smallest N no grid of the list is named after.
function nextGridName(layouts) {
  const names = new Set(layouts.map((layout) => String(layout.name ?? '').trim()))
  let number = 1
  while (names.has(`Grade ${number}`)) number += 1
  return `Grade ${number}`
}

const uniqueByKey = (panels) => {
  const seen = new Set()
  return panels.filter((panel) => {
    const key = panelKey(panel)
    if (key === null || seen.has(key)) return false
    seen.add(key)
    return true
  })
}

// An error that is not a refusal of the contract: no answer at all, or the server failing.
const isFailure = (error) => !error?.code || !(error.status < 500)

export function useMonitorLayout({ source, workspaceKey = null } = {}) {
  const scopeId = defaultGridId(source, workspaceKey)
  const [storedActiveId, chooseActive] = useActiveGrid(scopeId)
  const [state, setState] = useState(INITIAL)
  const [notice, setNotice] = useState(null)
  const [undo, setUndo] = useState(null)
  const [pendingWrites, setPendingWrites] = useState(0)

  const aliveRef = useRef(true)
  const scopeRef = useRef({ source, workspaceKey })
  const listRef = useRef(null) // the list as far as this device knows; null until the first read
  const limitsRef = useRef(DEFAULT_GRID_LIMITS)
  const queueRef = useRef(Promise.resolve())
  const generationRef = useRef(0)
  const lastReadRef = useRef(0)
  const noticeSeqRef = useRef(0)
  const undoRef = useRef(null)
  const activeIdRef = useRef(null)
  const chooseRef = useRef(chooseActive)

  const layouts = state.layouts
  const activeId = effectiveActiveId(layouts, storedActiveId)
  scopeRef.current = { source, workspaceKey }
  activeIdRef.current = activeId
  chooseRef.current = chooseActive

  const show = useCallback((kind, ...args) => {
    noticeSeqRef.current += 1
    const { text, speech } = GRID_NOTICE[kind]
    setNotice({ id: noticeSeqRef.current, kind, text: text(...args), speech })
  }, [])

  const keepUndo = useCallback((value) => {
    undoRef.current = value
    setUndo(value)
  }, [])

  const commit = useCallback((next, limits = limitsRef.current) => {
    listRef.current = next
    limitsRef.current = limits
    setState({ status: 'ready', layouts: next, limits })
  }, [])

  const select = useCallback((id) => {
    if (!listRef.current?.some((layout) => layout.id === id)) return
    setNotice(null)
    chooseRef.current(id)
  }, [])

  // The grid `goneId` is gone from the server. The active one: lands on its neighbour. Another one, with the active still
  // there: the active stays and the notice names the grid that went.
  const landAfterGone = useCallback((known, goneId, next) => {
    const activeId = activeIdRef.current
    if (goneId !== activeId && next.some((layout) => layout.id === activeId)) {
      const gone = known.find((layout) => layout.id === goneId)
      show('other_deleted_elsewhere', gone?.name ?? '')
      return
    }
    const landing = neighbourOf(known, goneId === activeId ? goneId : activeId, next)
    chooseRef.current(landing.id)
    show('deleted_elsewhere', landing.name)
  }, [show])

  // A new list from the server, compared with what this device knew. `removedId`: the grid this device deleted itself.
  const settle = useCallback((known, next, { ownId = null, expectedIds = null, removedId = null } = {}) => {
    const activeBefore = activeIdRef.current
    commit(next)
    const activeGone = activeBefore !== removedId && known.some((layout) => layout.id === activeBefore)
      && !next.some((layout) => layout.id === activeBefore)
    if (activeGone) landAfterGone(known, activeBefore, next)
    else if (changedElsewhere(known, next, { ownId, expectedIds })) show('merged')
  }, [commit, landAfterGone, show])

  const isCurrent = useCallback((generation) => generation === generationRef.current && aliveRef.current, [])

  // Every read and write of this device takes its turn here; a job of an older scope does nothing.
  const enqueue = useCallback((task, { write }) => {
    const generation = generationRef.current
    if (write) setPendingWrites((count) => count + 1)
    const job = queueRef.current
      .then(() => (isCurrent(generation) ? task(generation) : NOT_READY))
      .catch(() => ({ ok: false, code: 'request_failed' }))
      .finally(() => {
        if (write && isCurrent(generation)) setPendingWrites((count) => count - 1)
      })
    queueRef.current = job
    return job
  }, [isCurrent])

  const readTask = useCallback(async (generation) => {
    let answer
    try {
      answer = await monitorApi.fetchGrids(scopeRef.current)
    } catch (error) {
      if (isCurrent(generation) && listRef.current === null) setState({ ...INITIAL, status: 'failed' })
      return { ok: false, code: error?.code ?? 'request_failed' }
    }
    if (!isCurrent(generation)) return NOT_READY
    const next = gridsOf(answer?.layouts)
    if (!next) {
      if (listRef.current === null) setState({ ...INITIAL, status: 'failed' })
      return { ok: false, code: 'request_failed' }
    }
    const known = listRef.current
    if (known === null) commit(next, limitsOf(answer.limits))
    else {
      limitsRef.current = limitsOf(answer.limits)
      settle(known, next)
    }
    return { ok: true }
  }, [commit, settle, isCurrent])

  const reread = useCallback(() => {
    lastReadRef.current = Date.now()
    return enqueue(readTask, { write: false })
  }, [enqueue, readTask])

  // A refusal of the server (C26.4): 404 lands on the neighbour after a re-read (inside the same turn of the queue) and
  // never retries the operation on another grid; 409 `layout_conflict` shows the current grid; 409 `last_layout` says so;
  // no answer or a failing server offers "Tentar de novo"; a 422 hands its code back (the component shows it in place).
  const refused = useCallback(async (generation, known, gridId, error, quiet) => {
    const code = error?.code ?? 'request_failed'
    if (code === 'layout_not_found') {
      lastReadRef.current = Date.now()
      const answer = await monitorApi.fetchGrids(scopeRef.current).catch(() => null)
      if (!isCurrent(generation)) return NOT_READY
      const without = known.filter((layout) => layout.id !== gridId)
      const next = gridsOf(answer?.layouts) ?? (without.length > 0 ? without : known)
      commit(next, answer ? limitsOf(answer.limits) : limitsRef.current)
      landAfterGone(known, gridId, next)
    } else if (code === 'layout_conflict') {
      const current = error?.body?.layout
      if (isGrid(current)) commit(known.map((layout) => (layout.id === current.id ? withPanels(current) : layout)))
      show('delete_conflict')
    } else if (code === 'last_layout') {
      show('last_layout')
    } else if (isFailure(error) && !quiet) {
      show('write_failed')
    }
    return { ok: false, code }
  }, [commit, landAfterGone, show, isCurrent])

  // Sends one write and folds its answer (or its refusal) into the list. `expect(answer)` -> the ids this device expects
  // after its own write. `quiet`: a failure shows no 'write_failed' notice (the caller shows its own message).
  const send = useCallback(async (generation, known, { gridId, call, ownId = null, expect = () => idsOf(known), removedId = null, quiet = false }) => {
    let answer
    try {
      answer = await call()
    } catch (error) {
      return isCurrent(generation) ? refused(generation, known, gridId, error, quiet) : NOT_READY
    }
    if (!isCurrent(generation)) return NOT_READY
    const next = gridsOf(answer?.layouts)
    if (!next || !isGrid(answer.layout)) {
      if (!quiet) show('write_failed')
      return { ok: false, code: 'request_failed' }
    }
    settle(known, next, { ownId, expectedIds: expect(answer), removedId })
    return { ok: true, layout: withPanels(answer.layout), layouts: next }
  }, [settle, show, refused, isCurrent])

  // A write that takes its turn in the queue: `plan(generation, known)` runs on the latest list. Before the first read (or
  // while a new source is loading) nothing is queued at all.
  const write = useCallback((plan) => {
    if (listRef.current === null) return Promise.resolve(NOT_READY)
    setNotice(null)
    return enqueue((generation) => (listRef.current === null ? NOT_READY : plan(generation, listRef.current)), { write: true })
  }, [enqueue])

  const activeOf = (known) => known.find((layout) => layout.id === activeIdRef.current) ?? known[0]

  const pin = useCallback((panels) => write((generation, known) => {
    const grid = activeOf(known)
    const taken = new Set(grid.panels.map(panelKey))
    const fresh = uniqueByKey(Array.isArray(panels) ? panels : []).filter((panel) => !taken.has(panelKey(panel)))
    if (fresh.length === 0) return { ok: true, layout: grid }
    const merged = [...grid.panels, ...fresh]
    if (merged.length > limitsRef.current.max_panels) return { ok: false, code: 'too_many_panels' }
    if (countTerminals(merged) > limitsRef.current.max_terminal_panels) return { ok: false, code: 'too_many_terminal_panels' }
    return send(generation, known, { gridId: grid.id, ownId: grid.id, call: () => monitorApi.pinGrid(grid.id, fresh) })
  }), [write, send])

  const unpin = useCallback((key, gridId) => write((generation, known) => {
    const named = gridId !== undefined
    const grid = named ? known.find((layout) => layout.id === gridId) : activeOf(known)
    if (!grid) return { ok: false, code: 'layout_not_found' }
    if (!named && !grid.panels.some((panel) => panelKey(panel) === key)) return { ok: true, layout: grid }
    return send(generation, known, { gridId: grid.id, ownId: grid.id, call: () => monitorApi.unpinGrid(grid.id, [key]) })
  }), [write, send])

  const create = useCallback(() => write((generation, known) => {
    if (known.length >= limitsRef.current.max_layouts) return { ok: false, code: 'too_many_layouts' }
    const { source: scopeSource, workspaceKey: scopeKey } = scopeRef.current
    return send(generation, known, {
      gridId: null,
      call: () => monitorApi.createGrid({ source: scopeSource, workspaceKey: scopeKey, name: nextGridName(known) }),
      expect: (answer) => [...idsOf(known), answer.layout.id],
    }).then((outcome) => {
      if (outcome.ok) chooseRef.current(outcome.layout.id)
      return outcome
    })
  }), [write, send])

  // The dialog validates first (gridText.nameEmpty / nameTooLong); this check only spares a request that must fail.
  const rename = useCallback((id, name) => write((generation, known) => {
    const grid = known.find((layout) => layout.id === id)
    if (!grid) return { ok: false, code: 'layout_not_found' }
    const trimmed = typeof name === 'string' ? name.trim() : ''
    const length = [...trimmed].length
    if (length === 0 || length > limitsRef.current.max_name_length) return { ok: false, code: 'layout_name_invalid' }
    if (trimmed === grid.name) return { ok: true, layout: grid }
    return send(generation, known, { gridId: id, ownId: id, quiet: true, call: () => monitorApi.renameGrid(id, trimmed) })
  }), [write, send])

  const remove = useCallback((id) => write((generation, known) => {
    const grid = known.find((layout) => layout.id === id)
    if (!grid) return { ok: false, code: 'layout_not_found' }
    if (known.length <= 1) {
      show('last_layout')
      return { ok: false, code: 'last_layout' }
    }
    const wasActive = activeIdRef.current === id
    return send(generation, known, {
      gridId: id,
      removedId: id,
      call: () => monitorApi.deleteGrid(id, grid.revision),
      expect: () => idsOf(known).filter((other) => other !== id),
    }).then((outcome) => {
      if (!outcome.ok) return outcome
      if (wasActive) chooseRef.current(neighbourOf(known, id, outcome.layouts).id)
      keepUndo({ layout: outcome.layout, refusal: null })
      return outcome
    })
  }), [write, send, show, keepUndo])

  // Recreates the deleted grid from the body the DELETE answered (name, panels, position): a new id (A4), made active.
  const undoRemove = useCallback(() => write((generation, known) => {
    const pending = undoRef.current
    if (!pending) return { ok: false, code: 'nothing_to_undo' }
    const max = limitsRef.current.max_layouts
    const refuse = () => {
      const text = gridText.undoRefused(max)
      keepUndo({ ...pending, refusal: { code: 'too_many_layouts', text, speech: text } })
      return { ok: false, code: 'too_many_layouts' }
    }
    if (known.length >= max) return refuse()
    const { source: scopeSource, workspaceKey: scopeKey } = scopeRef.current
    const { name, panels, position } = pending.layout
    return send(generation, known, {
      gridId: null,
      call: () => monitorApi.createGrid({
        source: scopeSource, workspaceKey: scopeKey, name, panels, ...(Number.isInteger(position) ? { index: position } : {}),
      }),
      expect: (answer) => [...idsOf(known), answer.layout.id],
    }).then((outcome) => {
      if (outcome.ok) {
        keepUndo(null)
        chooseRef.current(outcome.layout.id)
      } else if (outcome.code === 'too_many_layouts') return refuse()
      return outcome
    })
  }), [write, send, keepUndo])

  const move = useCallback((id, direction) => write((generation, known) => {
    const index = known.findIndex((layout) => layout.id === id)
    if (index < 0) return { ok: false, code: 'layout_not_found' }
    if (!DIRECTIONS.includes(direction)) return { ok: false, code: 'validation_error' }
    const target = direction === 'earlier' ? index - 1 : index + 1
    if (target < 0 || target >= known.length) return { ok: true, layout: known[index] }
    return send(generation, known, { gridId: id, call: () => monitorApi.moveGrid(id, direction) })
  }), [write, send])

  const dismissUndo = useCallback(() => keepUndo(null), [keepUndo])
  const dismissNotice = useCallback(() => setNotice(null), [])

  // Reads the list again (never repeats a write that failed: moving twice is not the same as once).
  const retry = useCallback(() => {
    setNotice(null)
    if (listRef.current === null) setState(INITIAL)
    return reread()
  }, [reread])

  // A new scope: a new generation, a new queue, nothing of the old one survives (its answers are dropped).
  useEffect(() => {
    aliveRef.current = true
    generationRef.current += 1
    queueRef.current = Promise.resolve()
    listRef.current = null
    limitsRef.current = DEFAULT_GRID_LIMITS
    undoRef.current = null
    setState(INITIAL)
    setNotice(null)
    setUndo(null)
    setPendingWrites(0)
    reread()
    return () => {
      aliveRef.current = false
    }
  }, [scopeId, reread])

  useEffect(() => {
    const onReturn = () => {
      if (document.visibilityState === 'hidden') return
      if (Date.now() - lastReadRef.current < REREAD_MIN_INTERVAL_MS) return
      reread()
    }
    document.addEventListener('visibilitychange', onReturn)
    window.addEventListener('focus', onReturn)
    return () => {
      document.removeEventListener('visibilitychange', onReturn)
      window.removeEventListener('focus', onReturn)
    }
  }, [reread])

  const active = layouts.find((layout) => layout.id === activeId) ?? null
  return useMemo(() => ({
    status: state.status,
    layouts,
    limits: state.limits,
    activeId,
    active,
    panels: active?.panels ?? EMPTY,
    busy: pendingWrites > 0,
    notice,
    undo,
    select, create, rename, remove, undoRemove, dismissUndo, dismissNotice, move, pin, unpin, retry,
  }), [
    state.status, layouts, state.limits, activeId, active, pendingWrites, notice, undo,
    select, create, rename, remove, undoRemove, dismissUndo, dismissNotice, move, pin, unpin, retry,
  ])
}
