import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { StrictMode } from 'react'
import { act, cleanup, renderHook } from '@testing-library/react'
import { monitorApi } from '../../../../services/monitorApi.js'
import { createDashboardServer, installServer, noAnswer, refusal, waitingWidget, widget } from './dashboardFixtures.js'
import { useDashboardLayout } from './useDashboardLayout.js'

let hidden
let server
let api
let hook
let stop

const flush = (ms = 0) => act(() => vi.advanceTimersByTimeAsync(ms))
const now = () => hook.result.current
const ids = () => now().layouts.map((layout) => layout.id)
const run = async (action) => {
  let result
  await act(async () => { result = await action() })
  return result
}
const deferred = () => {
  let resolve
  let reject
  const promise = new Promise((yes, no) => { resolve = yes; reject = no })
  return { promise, resolve, reject }
}

function setHidden(value) {
  hidden = value
  document.dispatchEvent(new Event('visibilitychange'))
}

function setup(...rows) {
  server = createDashboardServer(...rows)
  api = installServer(vi, monitorApi, server)
  hook = renderHook(() => useDashboardLayout(), { wrapper: StrictMode })
}

async function open(...rows) {
  setup(...rows)
  act(() => { stop = now().watch() })
  await flush()
}

beforeEach(() => {
  vi.useFakeTimers()
  hidden = false
  vi.spyOn(document, 'hidden', 'get').mockImplementation(() => hidden)
})
afterEach(() => {
  stop?.()
  stop = null
  cleanup()
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('useDashboardLayout: reading', () => {
  it('reads nothing before watch()', async () => {
    setup(widget('a'))
    await flush(60000)
    window.dispatchEvent(new Event('focus'))
    await flush()
    expect(api.fetchGrids).not.toHaveBeenCalled()
    expect(now().status).toBe('loading')
  })

  it('asks for the widgets of the dashboard and hands them in order, with the limits of the server', async () => {
    await open(widget('a'), waitingWidget('w'))
    expect(api.fetchGrids).toHaveBeenCalledWith({ source: 'dashboard' })
    expect(now().status).toBe('ready')
    expect(ids()).toEqual(['a', 'w'])
    expect(now().limits).toEqual({ max_layouts: 8, max_name_length: 24 })
  })

  it('an empty list is ready', async () => {
    await open()
    expect(now().status).toBe('ready')
    expect(now().layouts).toEqual([])
  })

  it.each([
    ['no list', {}],
    ['a list of something else', { layouts: [1] }],
    ['a row without an id', { layouts: [{ name: 'x' }] }],
    ['nothing', null],
  ])('a malformed answer is a failure: %s', async (_label, answer) => {
    setup()
    api.fetchGrids.mockResolvedValue(answer)
    act(() => { stop = now().watch() })
    await flush()
    expect(now().status).toBe('failed')
  })

  it('a failure after a good read keeps the list, in silence', async () => {
    await open(widget('a'))
    api.fetchGrids.mockRejectedValue(noAnswer())
    await flush(7000)
    expect(now().status).toBe('ready')
    expect(ids()).toEqual(['a'])
  })

  it('retry keeps the failure on the screen while it tries, and fails or loads', async () => {
    setup(widget('a'))
    api.fetchGrids.mockRejectedValue(noAnswer())
    act(() => { stop = now().watch() })
    await flush()
    const answer = deferred()
    api.fetchGrids.mockReturnValueOnce(answer.promise)
    act(() => { now().retry() })
    expect([now().status, now().retrying]).toEqual(['failed', true])
    act(() => { now().retry() })
    answer.reject(noAnswer())
    await flush()
    expect([now().status, now().retrying]).toEqual(['failed', false])
    expect(api.fetchGrids).toHaveBeenCalledTimes(2)
    api.fetchGrids.mockImplementation(server.fetchGrids)
    await run(() => now().retry())
    expect([now().status, now().retrying]).toEqual(['ready', false])
  })

  it('keeps the same array when nothing changed', async () => {
    await open(widget('a'))
    const before = now()
    await flush(7000)
    expect(api.fetchGrids).toHaveBeenCalledTimes(2)
    expect(now()).toBe(before)
  })

  it('shows an order changed on another device with the same revisions', async () => {
    await open(widget('a'), widget('b'))
    await server.moveGrid('b', 'earlier')
    await flush(7000)
    expect(ids()).toEqual(['b', 'a'])
  })

  it('re-reads on focus, on becoming visible and every 7 s; never while hidden', async () => {
    await open()
    await flush(7000)
    expect(api.fetchGrids).toHaveBeenCalledTimes(2)
    window.dispatchEvent(new Event('focus'))
    await flush()
    expect(api.fetchGrids).toHaveBeenCalledTimes(3)
    setHidden(true)
    await flush(30000)
    expect(api.fetchGrids).toHaveBeenCalledTimes(3)
    setHidden(false)
    await flush()
    expect(api.fetchGrids).toHaveBeenCalledTimes(4)
  })

  it('stops after leaving, keeps the list, and reads again on coming back', async () => {
    await open(widget('a'))
    act(() => stop())
    await flush(60000)
    window.dispatchEvent(new Event('focus'))
    await flush()
    expect(api.fetchGrids).toHaveBeenCalledTimes(1)
    expect(ids()).toEqual(['a'])
    act(() => { stop = now().watch() })
    expect(now().status).toBe('ready')
    await flush()
    expect(api.fetchGrids).toHaveBeenCalledTimes(2)
  })

  it('coming back to a screen that had failed starts loading again', async () => {
    setup()
    api.fetchGrids.mockRejectedValue(noAnswer())
    act(() => { stop = now().watch() })
    await flush()
    act(() => stop())
    api.fetchGrids.mockReturnValue(new Promise(() => {}))
    act(() => { stop = now().watch() })
    expect(now().status).toBe('loading')
  })
})

describe('useDashboardLayout: reads and writes that cross', () => {
  it('drops a read that started before a write and answered after it', async () => {
    await open(widget('a'))
    const old = await server.fetchGrids()
    const answer = deferred()
    api.fetchGrids.mockReturnValueOnce(answer.promise)
    await flush(7000)
    const result = await run(() => now().addGrid('Nova'))
    expect(result.ok).toBe(true)
    answer.resolve(old)
    await flush()
    expect(now().layouts.map((layout) => layout.name)).toEqual(['Grade a', 'Nova'])
  })

  it('drops a read that started during a write and answered after it', async () => {
    await open(widget('a'))
    const old = await server.fetchGrids()
    const written = deferred()
    const answer = deferred()
    api.deleteGrid.mockImplementationOnce(async (...args) => { await written.promise; return server.deleteGrid(...args) })
    let removal
    act(() => { removal = now().remove('a') })
    await flush()
    api.fetchGrids.mockReturnValueOnce(answer.promise)
    window.dispatchEvent(new Event('focus'))
    await flush()
    written.resolve()
    await run(() => removal)
    answer.resolve(old)
    await flush()
    expect(ids()).toEqual([])
  })

  it('a re-read inside a write turn is applied even if a poll read landed meanwhile', async () => {
    await open(widget('a'), widget('b'))
    api.moveGrid.mockRejectedValueOnce(refusal(404, 'layout_not_found'))
    const turn = deferred()
    api.fetchGrids.mockReturnValueOnce(turn.promise)
    let moved
    act(() => { moved = now().move('a', 'later') })
    await flush()
    window.dispatchEvent(new Event('focus'))
    await flush()
    expect(api.fetchGrids).toHaveBeenCalledTimes(3)
    turn.resolve({ layouts: [widget('z')], limits: {} })
    await run(() => moved)
    expect(ids()).toEqual(['z'])
  })

  it('a read that never answers does not hold the writes', async () => {
    await open(widget('a'))
    api.fetchGrids.mockReturnValueOnce(new Promise(() => {}))
    await flush(7000)
    expect((await run(() => now().remove('a'))).ok).toBe(true)
    expect(ids()).toEqual([])
  })

  it('two quick moves go one after the other, each over the list the other left', async () => {
    await open(widget('a'), widget('b'), widget('c'))
    const first = deferred()
    api.moveGrid.mockImplementationOnce(async (...args) => { await first.promise; return server.moveGrid(...args) })
    let results
    act(() => { results = Promise.all([now().move('a', 'later'), now().move('a', 'later')]) })
    await flush()
    expect(api.moveGrid).toHaveBeenCalledTimes(1)
    first.resolve()
    const [one, two] = await run(() => results)
    expect([one.position, two.position, two.total]).toEqual([2, 3, 3])
    expect(ids()).toEqual(['b', 'c', 'a'])
  })
})

describe('useDashboardLayout: adding', () => {
  it('adds a named grid at the end', async () => {
    await open(widget('a'))
    const result = await run(() => now().addGrid('  Dev  '))
    expect(api.createGrid).toHaveBeenCalledWith({ source: 'dashboard', name: 'Dev', kind: 'chat_grid' })
    expect(result).toMatchObject({ ok: true, layout: { id: 'new1', name: 'Dev' } })
    expect(ids()).toEqual(['a', 'new1'])
  })

  it('adds the waiting widget with its name and kind, and nothing else', async () => {
    await open()
    const result = await run(() => now().addWaiting())
    expect(api.createGrid).toHaveBeenCalledWith({ source: 'dashboard', name: 'Esperando você', kind: 'waiting' })
    expect(result.existing).toBeUndefined()
    expect(result.layout.kind).toBe('waiting')
  })

  it('never posts a second waiting widget, not even one added on another device a moment ago', async () => {
    await open()
    server.rows = [waitingWidget('other')]
    const result = await run(() => now().addWaiting())
    expect(result).toMatchObject({ ok: true, existing: true, layout: { id: 'other' } })
    expect(api.createGrid).not.toHaveBeenCalled()
    expect(ids()).toEqual(['other'])
  })

  it('does not post the waiting widget when it cannot tell whether there is one', async () => {
    await open()
    api.fetchGrids.mockRejectedValueOnce(noAnswer())
    expect(await run(() => now().addWaiting())).toEqual({ ok: false, code: 'request_failed' })
    expect(api.createGrid).not.toHaveBeenCalled()
  })

  it('at the limit it sends nothing, unless another device opened a place', async () => {
    await open(...Array.from({ length: 8 }, (_, index) => widget(`g${index}`)))
    expect(await run(() => now().addGrid('X'))).toEqual({ ok: false, code: 'too_many_layouts' })
    expect(await run(() => now().addWaiting())).toEqual({ ok: false, code: 'too_many_layouts' })
    expect(api.createGrid).not.toHaveBeenCalled()
    server.rows.pop()
    expect((await run(() => now().addGrid('X'))).ok).toBe(true)
  })

  it('a refusal for the limit re-reads the list', async () => {
    await open(widget('a'))
    server.rows = Array.from({ length: 8 }, (_, index) => widget(`g${index}`))
    expect(await run(() => now().addGrid('X'))).toEqual({ ok: false, code: 'too_many_layouts' })
    expect(now().layouts).toHaveLength(8)
  })

  it('hands back the code of a refused name', async () => {
    await open()
    api.createGrid.mockRejectedValueOnce(refusal(422, 'layout_name_invalid'))
    expect(await run(() => now().addGrid('x'))).toEqual({ ok: false, code: 'layout_name_invalid' })
  })

  it.each([
    ['no answer', () => noAnswer()],
    ['a 502', () => refusal(502, null)],
  ])('a create with %s that landed is a success, one that did not is a failure', async (_label, error) => {
    await open(widget('a', { name: 'Dev' }))
    api.createGrid.mockImplementationOnce(async (body) => { await server.createGrid(body); throw error() })
    expect(await run(() => now().addGrid('Dev'))).toMatchObject({ ok: true, layout: { id: 'new1' } })
    api.createGrid.mockRejectedValueOnce(error())
    expect(await run(() => now().addGrid('Dev'))).toEqual({ ok: false, code: 'request_failed' })
    expect(ids()).toEqual(['a', 'new1'])
  })

  it('a create that landed is still a success when a poll read showed it first', async () => {
    await open()
    const answer = deferred()
    api.createGrid.mockImplementationOnce(async (body) => { await server.createGrid(body); return answer.promise })
    let added
    act(() => { added = now().addGrid('Dev') })
    await flush()
    window.dispatchEvent(new Event('focus'))
    await flush()
    expect(ids()).toEqual(['new1'])
    answer.reject(noAnswer())
    expect((await run(() => added)).ok).toBe(true)
  })

  it('refuses to write while the list was never read', async () => {
    setup()
    expect(await run(() => now().addGrid('x'))).toEqual({ ok: false, code: 'request_failed' })
    expect(api.createGrid).not.toHaveBeenCalled()
  })
})

describe('useDashboardLayout: moving and removing', () => {
  it('moves and says the new position; at the edge it sends nothing', async () => {
    await open(widget('a'), widget('b'))
    expect(await run(() => now().move('b', 'earlier'))).toMatchObject({ ok: true, position: 1, total: 2 })
    expect(ids()).toEqual(['b', 'a'])
    expect(await run(() => now().move('b', 'earlier'))).toMatchObject({ ok: true, position: 1 })
    expect(api.moveGrid).toHaveBeenCalledTimes(1)
  })

  it('a move with no answer that landed is a success, one that did not is a failure', async () => {
    await open(widget('a'), widget('b'))
    api.moveGrid.mockImplementationOnce(async (...args) => { await server.moveGrid(...args); throw noAnswer() })
    expect(await run(() => now().move('a', 'later'))).toMatchObject({ ok: true, position: 2, total: 2 })
    api.moveGrid.mockRejectedValueOnce(noAnswer())
    expect(await run(() => now().move('a', 'earlier'))).toEqual({ ok: false, code: 'request_failed' })
    expect(ids()).toEqual(['b', 'a'])
  })

  it('deletes with the revision it read, down to the last widget', async () => {
    await open(widget('a', { revision: 4 }))
    const result = await run(() => now().remove('a'))
    expect(api.deleteGrid).toHaveBeenCalledWith('a', 4)
    expect(result).toMatchObject({ ok: true, layout: { id: 'a', position: 0 } })
    expect(now()).toMatchObject({ status: 'ready', layouts: [] })
  })

  it('a second removal of the same widget sends nothing', async () => {
    await open(widget('a'))
    let results
    await act(async () => { results = await Promise.all([now().remove('a'), now().remove('a')]) })
    expect(results.map((result) => result.code)).toEqual([undefined, 'gone'])
    expect(api.deleteGrid).toHaveBeenCalledTimes(1)
  })

  it('delete 409 puts the current grid in place and does not retry; the second try sends the new revision', async () => {
    await open(widget('a'), widget('b'))
    server.rows[0] = { ...server.rows[0], name: 'Renomeada', revision: 2 }
    expect(await run(() => now().remove('a'))).toEqual({ ok: false, code: 'layout_conflict' })
    expect(api.deleteGrid).toHaveBeenCalledTimes(1)
    expect(now().layouts[0]).toMatchObject({ id: 'a', name: 'Renomeada', revision: 2 })
    expect((await run(() => now().remove('a'))).ok).toBe(true)
    expect(api.deleteGrid).toHaveBeenLastCalledWith('a', 2)
  })

  it('delete 404 and move 404 re-read and report it gone', async () => {
    await open(widget('a'), widget('b'), widget('c'))
    server.rows = [server.rows[2]]
    expect(await run(() => now().remove('a'))).toEqual({ ok: false, code: 'layout_not_found' })
    expect(ids()).toEqual(['c'])
    await server.createGrid({ name: 'D' })
    await flush(7000)
    server.rows.shift()
    api.fetchGrids.mockRejectedValueOnce(noAnswer())
    expect(await run(() => now().move('c', 'later'))).toEqual({ ok: false, code: 'layout_not_found' })
    expect(ids()).toEqual(['new1'])
  })

  it('a delete with no answer that landed is a success with the local copy, one that did not is a failure', async () => {
    const panels = [{ kind: 'chat', ref: { run_id: 'r1' } }]
    await open(widget('a'), widget('b', { panels }))
    api.deleteGrid.mockImplementationOnce(async (...args) => { await server.deleteGrid(...args); throw noAnswer() })
    expect(await run(() => now().remove('b'))).toMatchObject({ ok: true, layout: { id: 'b', position: 1, panels } })
    api.deleteGrid.mockRejectedValueOnce(noAnswer())
    expect(await run(() => now().remove('a'))).toEqual({ ok: false, code: 'request_failed' })
    expect(ids()).toEqual(['a'])
  })
})

describe('useDashboardLayout: a removal nobody confirmed', () => {
  it('is a success when a poll read had already shown it before the answer was lost', async () => {
    await open(widget('a'), widget('b'))
    const answer = deferred()
    api.deleteGrid.mockImplementationOnce(async (...args) => { await server.deleteGrid(...args); return answer.promise })
    let removal
    act(() => { removal = now().remove('a') })
    await flush()
    window.dispatchEvent(new Event('focus'))
    await flush()
    expect(ids()).toEqual(['b'])
    api.fetchGrids.mockRejectedValueOnce(noAnswer())
    answer.reject(noAnswer())
    expect(await run(() => removal)).toMatchObject({ ok: true, layout: { id: 'a', position: 0 } })
  })
})

describe('useDashboardLayout: undoing', () => {
  const full = widget('b', {
    name: 'Dev', panels: [{ kind: 'chat', ref: { run_id: 'r1' } }],
    auto: { origins: { projects: 12.5, automations: 3 }, workspace_keys: ['acme'] }, removed_keys: ['r2'],
  })

  it('restore sends kind, panels, index, dated auto and removed_keys', async () => {
    await open(widget('a'), full, widget('c'))
    const { layout } = await run(() => now().remove('b'))
    const result = await run(() => now().restore(layout))
    expect(api.createGrid).toHaveBeenCalledWith({
      source: 'dashboard', name: 'Dev', kind: 'chat_grid', index: 1, panels: full.panels, auto: full.auto, removedKeys: ['r2'],
    })
    expect(result).toMatchObject({ ok: true, layout: { id: 'new1' } })
    expect(ids()).toEqual(['a', 'new1', 'c'])
  })

  it('a manual grid travels without auto', async () => {
    await open(widget('a'))
    const { layout } = await run(() => now().remove('a'))
    await run(() => now().restore(layout))
    expect(api.createGrid.mock.calls[0][0]).not.toHaveProperty('auto')
  })

  it('works after the screen was left, over a fresh list', async () => {
    await open(widget('a'), widget('b'))
    const { layout } = await run(() => now().remove('a'))
    act(() => stop())
    server.rows = Array.from({ length: 8 }, (_, index) => widget(`g${index}`))
    expect(await run(() => now().restore(layout))).toEqual({ ok: false, code: 'too_many_layouts' })
    expect(api.createGrid).not.toHaveBeenCalled()
    server.rows.pop()
    expect((await run(() => now().restore(layout))).ok).toBe(true)
  })

  it('never posts a second waiting widget', async () => {
    await open(waitingWidget('w'))
    const { layout } = await run(() => now().remove('w'))
    server.rows = [waitingWidget('other')]
    expect(await run(() => now().restore(layout))).toMatchObject({ ok: true, existing: true, layout: { id: 'other' } })
    expect(api.createGrid).not.toHaveBeenCalled()
  })

  it('does not post when the list cannot be read', async () => {
    await open(widget('a'))
    const { layout } = await run(() => now().remove('a'))
    api.fetchGrids.mockRejectedValueOnce(noAnswer())
    expect(await run(() => now().restore(layout))).toEqual({ ok: false, code: 'request_failed' })
    expect(api.createGrid).not.toHaveBeenCalled()
  })

  it('an undo with no answer is not confused with a same-name grid made elsewhere', async () => {
    await open(full)
    const { layout } = await run(() => now().remove('b'))
    api.createGrid.mockImplementationOnce(async () => { await server.createGrid({ name: 'Dev' }); throw noAnswer() })
    expect(await run(() => now().restore(layout))).toEqual({ ok: false, code: 'request_failed' })
  })

  it('an undo with no answer that landed is a success, whatever the order of the keys', async () => {
    await open(full)
    const { layout } = await run(() => now().remove('b'))
    api.createGrid.mockImplementationOnce(async (body) => {
      await server.createGrid({ ...body, auto: { workspace_keys: ['acme'], origins: { automations: 3, projects: 12.5 } } })
      throw noAnswer()
    })
    expect(await run(() => now().restore(layout))).toMatchObject({ ok: true, layout: { id: 'new1' } })
  })
})

describe('useDashboardLayout: panels and rule of a grid', () => {
  const panel = { kind: 'chat', ref: { chat_session_key: 'c1' } }
  const auto = { origins: { projects: 1 }, workspace_keys: null }

  it('pins, unpins and updates, showing the list of each answer', async () => {
    await open(widget('a', { auto }))
    expect(await run(() => now().pin('a', [panel]))).toMatchObject({ ok: true })
    expect(now().layouts[0].panels).toEqual([panel])
    expect(await run(() => now().unpin('a', ['c1']))).toMatchObject({ ok: true })
    expect(now().layouts[0]).toMatchObject({ panels: [], removed_keys: ['c1'] })
    expect(await run(() => now().update('a', { auto: null }))).toMatchObject({ ok: true })
    expect(api.updateGrid).toHaveBeenCalledWith('a', { auto: null })
    expect(now().layouts[0].auto).toBeNull()
  })

  it.each([
    ['pinGrid', (value) => value.pin('a', [panel])],
    ['unpinGrid', (value) => value.unpin('a', ['c1'])],
    ['updateGrid', (value) => value.update('a', { name: 'Dev', auto: { origins: ['automations'], workspace_keys: null } })],
  ])('%s with no answer that landed is a success', async (route, write) => {
    await open(widget('a', { auto }))
    const stored = server[route]
    api[route].mockImplementationOnce(async (...args) => { await stored(...args); throw noAnswer() })
    expect(await run(() => write(now()))).toMatchObject({ ok: true })
  })

  it.each([
    ['pinGrid', (value) => value.pin('a', [panel])],
    ['unpinGrid', (value) => value.unpin('a', ['c1'])],
    ['updateGrid', (value) => value.update('a', { name: 'Dev' })],
  ])('%s with no answer and no effect is a failure', async (route, write) => {
    await open(widget('a', { auto, panels: route === 'unpinGrid' ? [{ kind: 'chat', ref: { chat_session_key: 'c1' } }] : [] }))
    api[route].mockRejectedValueOnce(noAnswer()).mockRejectedValueOnce(noAnswer())
    expect(await run(() => write(now()))).toEqual({ ok: false, code: 'request_failed' })
  })

  it('a pin whose answer got lost is asked again, and says who found no seat', async () => {
    await open(widget('a', { auto }))
    api.pinGrid
      .mockImplementationOnce(async (...args) => { await server.pinGrid(...args); throw noAnswer() })
      .mockImplementationOnce(async (...args) => ({ ...await server.pinGrid(...args), waiting_keys: ['c1'] }))
    expect(await run(() => now().pin('a', [panel]))).toMatchObject({ ok: true, waitingKeys: ['c1'] })
    expect(now().layouts[0].panels).toEqual([panel])
  })

  it('a pin that was refused is not sent again', async () => {
    await open(widget('a', { auto }))
    api.pinGrid.mockRejectedValueOnce(refusal(409, 'too_many_panels'))
    expect(await run(() => now().pin('a', [panel]))).toEqual({ ok: false, code: 'too_many_panels' })
    expect(api.pinGrid).toHaveBeenCalledTimes(1)
  })

  it.each([
    ['landed', true],
    ['did not land', false],
  ])('a swap with no answer that %s', async (_label, landed) => {
    const chat = (key) => ({ kind: 'chat', ref: { chat_session_key: key } })
    await open(widget('a', { auto, panels: [chat('out'), chat('in')] }))
    api.swapGrid.mockImplementationOnce(async (...args) => {
      if (landed) await server.swapGrid(...args)
      throw noAnswer()
    })
    expect((await run(() => now().swap('a', 'in', 'out'))).ok).toBe(landed)
  })

  it('a grid that left on another device answers "gone" and leaves the list', async () => {
    await open(widget('a'))
    server.rows = []
    expect(await run(() => now().pin('a', [panel]))).toEqual({ ok: false, code: 'layout_not_found' })
    expect(ids()).toEqual([])
    expect(await run(() => now().unpin('a', ['c1']))).toEqual({ ok: false, code: 'gone' })
  })
})
