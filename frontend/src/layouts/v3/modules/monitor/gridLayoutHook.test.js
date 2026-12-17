import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest'
import { renderHook, waitFor, act } from '@testing-library/react'
import { monitorApi } from '../../../../services/monitorApi.js'
import { ACTIVE_GRIDS_KEY, readActiveGrid, resetMonitorPrefsMemoryForTests, writeActiveGrid } from './monitorPrefs.js'
import { GRID_NOTICE, REREAD_MIN_INTERVAL_MS, defaultGridId, gridText, useMonitorLayout } from './useMonitorLayout.js'

// The one writer of the named grids (C26.1), with monitorApi spied: the server is the spy's answers.

const LIMITS = { max_layouts: 8, max_panels: 12, max_terminal_panels: 6, max_name_length: 24 }
const grid = (id, { name = id, position = 0, revision = 1, panels = [] } = {}) => ({
  id, name, source: 'automations', workspace_key: null, position, revision, persisted: revision > 0, panels, updated_at: revision ? 1 : null,
})
const virtualDefault = () => grid('automations', { name: 'Grade 1', revision: 0 })
const listOf = (...layouts) => ({ source: 'automations', workspace_key: null, layouts, limits: LIMITS })
const written = (layout, ...layouts) => ({ layout, layouts })
const chat = (id) => ({ kind: 'chat', ref: { run_id: id } })
const terminal = (id) => ({ kind: 'terminal', ref: { run_id: id } })
const refusal = (status, code, body = {}) => Object.assign(new Error(code), { status, code, field: null, body: { code, ...body } })
const offline = () => new TypeError('Failed to fetch')

const A = grid('automations', { name: 'Grade 1', position: 0, revision: 2, panels: [chat('x')] })
const B = grid('g_b', { name: 'Grade 2', position: 1, revision: 1 })
const C = grid('g_c', { name: 'Grade 3', position: 2, revision: 1 })

const WRITES = ['createGrid', 'renameGrid', 'deleteGrid', 'pinGrid', 'unpinGrid', 'moveGrid']

function spyWrites() {
  return Object.fromEntries(WRITES.map((name) => [name, vi.spyOn(monitorApi, name).mockRejectedValue(new Error(`unexpected ${name}`))]))
}

async function mount(firstList, scope = { source: 'automations' }) {
  const fetchGrids = vi.spyOn(monitorApi, 'fetchGrids').mockResolvedValue(firstList)
  const writes = spyWrites()
  const hook = renderHook((props) => useMonitorLayout(props), { initialProps: scope })
  await waitFor(() => expect(hook.result.current.status).toBe('ready'))
  return { ...hook, fetchGrids, writes }
}

let now = 1_000_000
beforeEach(() => {
  window.localStorage.clear()
  resetMonitorPrefsMemoryForTests()
  now = 1_000_000
  vi.spyOn(Date, 'now').mockImplementation(() => now)
})
afterEach(() => vi.restoreAllMocks())

describe('useMonitorLayout: reading', () => {
  it('reads the list once and never writes on mount', async () => {
    const { result, fetchGrids, writes } = await mount(listOf(virtualDefault()), { source: 'project', workspaceKey: '.w3' })
    expect(fetchGrids).toHaveBeenCalledTimes(1)
    expect(fetchGrids).toHaveBeenCalledWith({ source: 'project', workspaceKey: '.w3' })
    for (const spy of Object.values(writes)) expect(spy).not.toHaveBeenCalled()
    expect(result.current).toMatchObject({ activeId: 'automations', panels: [], busy: false, notice: null, undo: null, limits: LIMITS })
    expect(window.localStorage.getItem(ACTIVE_GRIDS_KEY)).toBeNull()
  })

  it('the scope key of the active grid is the id of the default grid', () => {
    expect(defaultGridId('automations', null)).toBe('automations')
    expect(defaultGridId('project', '.w3')).toBe('project:.w3')
  })

  it('opens the grid this device chose last for the source', async () => {
    writeActiveGrid('automations', 'g_b')
    const { result } = await mount(listOf(A, B))
    expect(result.current.activeId).toBe('g_b')
    expect(result.current.active).toEqual(B)
  })

  it('falls back to the first grid when the stored active one is gone, silently', async () => {
    writeActiveGrid('automations', 'g_gone')
    const { result } = await mount(listOf(A, B))
    expect(result.current.activeId).toBe('automations')
    expect(result.current.panels).toEqual([chat('x')])
    expect(result.current.notice).toBeNull()
  })

  it('select keeps the choice on this device only', async () => {
    const { result, writes } = await mount(listOf(A, B))
    act(() => result.current.select('g_b'))
    expect(result.current.activeId).toBe('g_b')
    expect(readActiveGrid('automations')).toBe('g_b')
    act(() => result.current.select('g_unknown'))
    expect(result.current.activeId).toBe('g_b')
    for (const spy of Object.values(writes)) expect(spy).not.toHaveBeenCalled()
  })

  it('a failed first read says so, writes nothing, and retry reads again', async () => {
    vi.spyOn(monitorApi, 'fetchGrids').mockRejectedValueOnce(offline()).mockResolvedValue(listOf(A))
    const writes = spyWrites()
    const { result } = renderHook(() => useMonitorLayout({ source: 'automations' }))
    await waitFor(() => expect(result.current.status).toBe('failed'))
    let outcome
    await act(async () => {
      outcome = await result.current.pin([chat('y')])
    })
    expect(outcome).toEqual({ ok: false, code: 'layout_not_ready' })
    expect(writes.pinGrid).not.toHaveBeenCalled()
    await act(async () => {
      await result.current.retry()
    })
    expect(result.current.status).toBe('ready')
    expect(result.current.layouts).toEqual([A])
  })

  it('writes nothing while the first read is still pending', async () => {
    let finishRead
    vi.spyOn(monitorApi, 'fetchGrids').mockReturnValue(new Promise((resolve) => { finishRead = resolve }))
    const writes = spyWrites()
    const { result } = renderHook(() => useMonitorLayout({ source: 'automations' }))
    let outcome
    act(() => {
      outcome = result.current.pin([chat('y')])
    })
    await act(async () => {
      finishRead(listOf(A))
    })
    await expect(outcome).resolves.toEqual({ ok: false, code: 'layout_not_ready' })
    expect(writes.pinGrid).not.toHaveBeenCalled()
    expect(result.current.panels).toEqual([chat('x')])
  })

  it('re-reads on visibilitychange at most once every 2 s', async () => {
    const { fetchGrids } = await mount(listOf(A))
    const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible')
    await act(async () => {
      document.dispatchEvent(new Event('visibilitychange'))
    })
    expect(fetchGrids).toHaveBeenCalledTimes(1)
    now += REREAD_MIN_INTERVAL_MS
    await act(async () => {
      document.dispatchEvent(new Event('visibilitychange'))
      window.dispatchEvent(new Event('focus'))
    })
    expect(fetchGrids).toHaveBeenCalledTimes(2)
    now += REREAD_MIN_INTERVAL_MS
    visibility.mockReturnValue('hidden')
    await act(async () => {
      document.dispatchEvent(new Event('visibilitychange'))
    })
    expect(fetchGrids).toHaveBeenCalledTimes(2)
    visibility.mockReturnValue('visible')
    await act(async () => {
      window.dispatchEvent(new Event('focus'))
    })
    expect(fetchGrids).toHaveBeenCalledTimes(3)
  })

  it('a new source drops the answers of the old one and its undo', async () => {
    const { result, rerender, fetchGrids, writes } = await mount(listOf(A, B))
    writes.deleteGrid.mockResolvedValue(written(B, A))
    await act(async () => {
      await result.current.remove('g_b')
    })
    expect(result.current.undo).not.toBeNull()
    let finishOld
    fetchGrids.mockReturnValueOnce(new Promise((resolve) => { finishOld = resolve }))
    now += REREAD_MIN_INTERVAL_MS
    await act(async () => {
      window.dispatchEvent(new Event('focus'))
    })
    expect(fetchGrids).toHaveBeenCalledTimes(2)
    const project = { ...grid('project:.w3', { name: 'Grade 1' }), source: 'project', workspace_key: '.w3' }
    fetchGrids.mockResolvedValue({ ...listOf(project), source: 'project', workspace_key: '.w3' })
    rerender({ source: 'project', workspaceKey: '.w3' })
    expect(result.current.status).toBe('loading')
    expect(result.current.undo).toBeNull()
    await waitFor(() => expect(result.current.status).toBe('ready'))
    await act(async () => {
      finishOld(listOf(A, B, C))
    })
    expect(result.current.layouts).toEqual([project])
    expect(result.current.activeId).toBe('project:.w3')
  })
})

describe('useMonitorLayout: writes', () => {
  it('pins to the active grid and replaces the whole list with the response', async () => {
    writeActiveGrid('automations', 'g_b')
    const { result, writes } = await mount(listOf(A, B))
    const pinnedB = { ...B, revision: 2, panels: [terminal('t1')] }
    const renamedA = { ...A, name: 'Server name' }
    writes.pinGrid.mockResolvedValue(written(pinnedB, A, pinnedB))
    let outcome
    await act(async () => {
      outcome = await result.current.pin([terminal('t1'), terminal('t1')])
    })
    expect(writes.pinGrid).toHaveBeenCalledWith('g_b', [terminal('t1')])
    expect(outcome).toMatchObject({ ok: true, layout: pinnedB })
    expect(result.current.panels).toEqual([terminal('t1')])
    expect(result.current.notice).toBeNull()
    writes.unpinGrid.mockResolvedValue(written({ ...pinnedB, revision: 3, panels: [] }, renamedA, { ...pinnedB, revision: 3, panels: [] }))
    await act(async () => {
      await result.current.unpin('t1')
    })
    expect(writes.unpinGrid).toHaveBeenCalledWith('g_b', ['t1'])
    expect(result.current.layouts.map((layout) => layout.name)).toEqual(['Server name', 'Grade 2'])
    expect(result.current.panels).toEqual([])
  })

  it('pins nothing already pinned and asks nothing then', async () => {
    const { result, writes } = await mount(listOf(A))
    let outcome
    await act(async () => {
      outcome = await result.current.pin([chat('x')])
    })
    expect(outcome).toEqual({ ok: true, layout: A })
    expect(writes.pinGrid).not.toHaveBeenCalled()
  })

  it('refuses a 7th terminal or a 13th panel before asking the server, and pins nothing', async () => {
    const six = ['1', '2', '3', '4', '5', '6'].map(terminal)
    const full = grid('automations', { panels: [...six, ...['a', 'b', 'c', 'd', 'e'].map(chat)] })
    const { result, writes } = await mount(listOf(full))
    let outcome
    await act(async () => {
      outcome = await result.current.pin([terminal('7')])
    })
    expect(outcome).toEqual({ ok: false, code: 'too_many_terminal_panels' })
    await act(async () => {
      outcome = await result.current.pin([chat('f'), chat('g')])
    })
    expect(outcome).toEqual({ ok: false, code: 'too_many_panels' })
    expect(writes.pinGrid).not.toHaveBeenCalled()
    expect(result.current.panels).toHaveLength(11)
  })

  it('a refusal of the server hands its code back, keeps the grid and shows no notice', async () => {
    const { result, writes } = await mount(listOf(A))
    writes.pinGrid.mockRejectedValue(refusal(422, 'too_many_panels'))
    let outcome
    await act(async () => {
      outcome = await result.current.pin([chat('y')])
    })
    expect(outcome).toEqual({ ok: false, code: 'too_many_panels' })
    expect(result.current.layouts).toEqual([A])
    expect(result.current.notice).toBeNull()
  })

  it('serializes writes of this device', async () => {
    const { result, writes } = await mount(listOf(A))
    let finishFirst
    const afterFirst = { ...A, revision: 3, panels: [chat('x'), chat('y')] }
    const afterSecond = { ...A, revision: 4, panels: [chat('y')] }
    writes.pinGrid.mockReturnValueOnce(new Promise((resolve) => { finishFirst = () => resolve(written(afterFirst, afterFirst)) }))
    writes.unpinGrid.mockResolvedValue(written(afterSecond, afterSecond))
    let both
    act(() => {
      both = Promise.all([result.current.pin([chat('y')]), result.current.unpin('x')])
    })
    await waitFor(() => expect(writes.pinGrid).toHaveBeenCalledTimes(1))
    expect(result.current.busy).toBe(true)
    expect(writes.unpinGrid).not.toHaveBeenCalled()
    await act(async () => {
      finishFirst()
      await both
    })
    expect(writes.unpinGrid).toHaveBeenCalledWith('automations', ['x'])
    expect(result.current.panels).toEqual([chat('y')])
    expect(result.current.busy).toBe(false)
    expect(result.current.notice).toBeNull()
  })

  it('a re-read answered after a write never brings back the older list', async () => {
    const { result, writes, fetchGrids } = await mount(listOf(A))
    const pinned = { ...A, revision: 3, panels: [chat('x'), chat('y')] }
    let finishPin
    writes.pinGrid.mockReturnValueOnce(new Promise((resolve) => { finishPin = () => resolve(written(pinned, pinned)) }))
    fetchGrids.mockResolvedValue(listOf(pinned))
    let pinning
    act(() => {
      pinning = result.current.pin([chat('y')])
    })
    now += REREAD_MIN_INTERVAL_MS
    await act(async () => {
      window.dispatchEvent(new Event('focus'))
    })
    expect(fetchGrids).toHaveBeenCalledTimes(1)
    await act(async () => {
      finishPin()
      await pinning
    })
    await waitFor(() => expect(fetchGrids).toHaveBeenCalledTimes(2))
    expect(result.current.panels).toEqual([chat('x'), chat('y')])
    expect(result.current.notice).toBeNull()
  })

  it('creates "Grade N" with the smallest free N at the end and makes it active', async () => {
    const named = [A, grid('g_b', { name: 'Grade 3', position: 1 })]
    const { result, writes } = await mount(listOf(...named))
    const created = grid('g_new', { name: 'Grade 2', position: 2 })
    writes.createGrid.mockResolvedValue(written(created, ...named, created))
    let outcome
    await act(async () => {
      outcome = await result.current.create()
    })
    expect(writes.createGrid).toHaveBeenCalledWith({ source: 'automations', workspaceKey: null, name: 'Grade 2' })
    expect(outcome).toMatchObject({ ok: true, layout: created })
    expect(result.current.activeId).toBe('g_new')
    expect(result.current.notice).toBeNull()
  })

  it('refuses a 9th grid before asking the server', async () => {
    const eight = Array.from({ length: 8 }, (_unused, index) => grid(index ? `g_${index}` : 'automations', { position: index }))
    const { result, writes } = await mount(listOf(...eight))
    let outcome
    await act(async () => {
      outcome = await result.current.create()
    })
    expect(outcome).toEqual({ ok: false, code: 'too_many_layouts' })
    expect(writes.createGrid).not.toHaveBeenCalled()
    expect(gridText.tooManyLayouts(result.current.limits.max_layouts)).toBe('Limite de 8 grades. Exclua uma para criar outra.')
  })

  it('renames with the trimmed name, refuses an empty or long one locally, and a failure shows no notice', async () => {
    const { result, writes } = await mount(listOf(A))
    const renamed = { ...A, revision: 3, name: '<img src=x onerror=1>' }
    writes.renameGrid.mockResolvedValueOnce(written(renamed, renamed)).mockRejectedValueOnce(offline())
    let outcome
    await act(async () => {
      outcome = await result.current.rename('automations', '  <img src=x onerror=1>  ')
    })
    expect(writes.renameGrid).toHaveBeenCalledWith('automations', '<img src=x onerror=1>')
    expect(outcome).toMatchObject({ ok: true, layout: renamed })
    expect(result.current.active.name).toBe('<img src=x onerror=1>')
    for (const name of ['   ', 'x'.repeat(25)]) {
      await act(async () => {
        outcome = await result.current.rename('automations', name)
      })
      expect(outcome).toEqual({ ok: false, code: 'layout_name_invalid' })
    }
    await act(async () => {
      outcome = await result.current.rename('automations', '👨‍💻 Dev')
    })
    expect(outcome).toEqual({ ok: false, code: 'request_failed' })
    expect(writes.renameGrid).toHaveBeenCalledTimes(2)
    expect(result.current.notice).toBeNull()
  })

  it('moving its own grid announces nothing, and at the edge asks nothing', async () => {
    const { result, writes } = await mount(listOf(A, B))
    writes.moveGrid.mockResolvedValue(written({ ...B, position: 0 }, { ...B, position: 0 }, { ...A, position: 1 }))
    let outcome
    await act(async () => {
      outcome = await result.current.move('g_b', 'earlier')
    })
    expect(writes.moveGrid).toHaveBeenCalledWith('g_b', 'earlier')
    expect(outcome.ok).toBe(true)
    expect(result.current.layouts.map((layout) => layout.id)).toEqual(['g_b', 'automations'])
    expect(result.current.notice).toBeNull()
    await act(async () => {
      outcome = await result.current.move('g_b', 'earlier')
    })
    expect(outcome.ok).toBe(true)
    expect(writes.moveGrid).toHaveBeenCalledTimes(1)
  })
})

describe('useMonitorLayout: delete and undo', () => {
  it('deletes with the known revision, lands on the neighbour and offers the undo', async () => {
    writeActiveGrid('automations', 'g_b')
    const { result, writes } = await mount(listOf(A, B, C))
    const serverB = { ...B, panels: [chat('kept')] }
    writes.deleteGrid.mockResolvedValue(written(serverB, A, { ...C, position: 1 }))
    let outcome
    await act(async () => {
      outcome = await result.current.remove('g_b')
    })
    expect(writes.deleteGrid).toHaveBeenCalledWith('g_b', 1)
    expect(outcome).toMatchObject({ ok: true, layout: serverB })
    expect(result.current.activeId).toBe('g_c')
    expect(result.current.undo).toEqual({ layout: serverB, refusal: null })
    expect(result.current.notice).toBeNull()
  })

  it('deleting the last grid of the list lands on the previous one', async () => {
    writeActiveGrid('automations', 'g_b')
    const { result, writes } = await mount(listOf(A, B))
    writes.deleteGrid.mockResolvedValue(written(B, A))
    await act(async () => {
      await result.current.remove('g_b')
    })
    expect(result.current.activeId).toBe('automations')
  })

  it('the last grid is refused before asking the server', async () => {
    const { result, writes } = await mount(listOf(A))
    let outcome
    await act(async () => {
      outcome = await result.current.remove('automations')
    })
    expect(outcome).toEqual({ ok: false, code: 'last_layout' })
    expect(writes.deleteGrid).not.toHaveBeenCalled()
    expect(result.current.notice).toMatchObject({ kind: 'last_layout', text: 'A última grade não pode ser excluída.', speech: null })
  })

  it('undo recreates the grid from the server body with name, panels and index', async () => {
    writeActiveGrid('automations', 'g_b')
    const { result, writes } = await mount(listOf(A, B, C))
    const serverB = { ...B, name: 'Server B', panels: [chat('kept'), terminal('t')] }
    writes.deleteGrid.mockResolvedValue(written(serverB, A, { ...C, position: 1 }))
    await act(async () => {
      await result.current.remove('g_b')
    })
    const restored = grid('g_new', { name: 'Server B', position: 1, panels: serverB.panels })
    writes.createGrid.mockResolvedValue(written(restored, A, restored, { ...C, position: 2 }))
    let outcome
    await act(async () => {
      outcome = await result.current.undoRemove()
    })
    expect(writes.createGrid).toHaveBeenCalledWith({
      source: 'automations', workspaceKey: null, name: 'Server B', panels: [chat('kept'), terminal('t')], index: 1,
    })
    expect(outcome).toMatchObject({ ok: true, layout: restored })
    expect(result.current.undo).toBeNull()
    expect(result.current.activeId).toBe('g_new')
    expect(result.current.notice).toBeNull()
    expect(gridText.restored(outcome.layout.name)).toBe('Grade “Server B” restaurada.')
  })

  it('undo refused by the cap keeps the undo strip', async () => {
    const seven = Array.from({ length: 7 }, (_unused, index) => grid(index ? `g_${index}` : 'automations', { position: index }))
    const gone = grid('g_gone', { name: 'Gone', position: 7 })
    const { result, writes } = await mount(listOf(...seven, gone))
    writes.deleteGrid.mockResolvedValue(written(gone, ...seven))
    await act(async () => {
      await result.current.remove('g_gone')
    })
    writes.createGrid.mockRejectedValue(refusal(422, 'too_many_layouts'))
    const text = 'Não deu para restaurar: já há 8 grades. Exclua uma e toque em Desfazer de novo.'
    let outcome
    await act(async () => {
      outcome = await result.current.undoRemove()
    })
    expect(outcome).toEqual({ ok: false, code: 'too_many_layouts' })
    expect(result.current.undo).toEqual({ layout: gone, refusal: { code: 'too_many_layouts', text, speech: text } })
  })

  it('undo at the cap known locally asks nothing and keeps the strip', async () => {
    const eight = Array.from({ length: 8 }, (_unused, index) => grid(index ? `g_${index}` : 'automations', { position: index }))
    const nine = grid('g_9', { position: 8 })
    const { result, writes } = await mount(listOf(...eight, nine))
    writes.deleteGrid.mockResolvedValue(written(nine, ...eight))
    await act(async () => {
      await result.current.remove('g_9')
    })
    let outcome
    await act(async () => {
      outcome = await result.current.undoRemove()
    })
    expect(outcome).toEqual({ ok: false, code: 'too_many_layouts' })
    expect(writes.createGrid).not.toHaveBeenCalled()
    expect(result.current.undo.layout).toEqual(nine)
    act(() => result.current.dismissUndo())
    expect(result.current.undo).toBeNull()
  })
})

describe('useMonitorLayout: another device (C26.4, C147)', () => {
  it('announces a change from another device when revision jumps', async () => {
    const { result, writes } = await mount(listOf(A))
    const both = { ...A, revision: 4, panels: [chat('x'), chat('z'), chat('y')] }
    writes.pinGrid.mockResolvedValue(written(both, both))
    await act(async () => {
      await result.current.pin([chat('y')])
    })
    expect(result.current.panels).toEqual([chat('x'), chat('z'), chat('y')])
    expect(result.current.notice).toMatchObject({
      kind: 'merged', text: 'Atualizada com mudanças de outro aparelho.', speech: 'Grade atualizada com mudanças de outro aparelho.',
    })
    act(() => result.current.dismissNotice())
    expect(result.current.notice).toBeNull()
  })

  it('announces a grid another device created, seen in the answer of a write', async () => {
    const { result, writes } = await mount(listOf(A))
    const pinned = { ...A, revision: 3, panels: [chat('x'), chat('y')] }
    writes.pinGrid.mockResolvedValue(written(pinned, pinned, B))
    await act(async () => {
      await result.current.pin([chat('y')])
    })
    expect(result.current.notice?.kind).toBe('merged')
  })

  it('the first pin on the virtual default announces nothing', async () => {
    const { result, writes } = await mount(listOf(virtualDefault()))
    const materialized = { ...virtualDefault(), revision: 1, persisted: true, panels: [chat('y')] }
    writes.pinGrid.mockResolvedValue(written(materialized, materialized))
    await act(async () => {
      await result.current.pin([chat('y')])
    })
    expect(writes.pinGrid).toHaveBeenCalledWith('automations', [chat('y')])
    expect(result.current.panels).toEqual([chat('y')])
    expect(result.current.notice).toBeNull()
  })

  it('the first create on the virtual default announces nothing', async () => {
    const { result, writes } = await mount(listOf(virtualDefault()))
    const materialized = { ...virtualDefault(), revision: 1, persisted: true }
    const created = grid('g_new', { name: 'Grade 2', position: 1 })
    writes.createGrid.mockResolvedValue(written(created, materialized, created))
    await act(async () => {
      await result.current.create()
    })
    expect(result.current.layouts).toEqual([materialized, created])
    expect(result.current.activeId).toBe('g_new')
    expect(result.current.notice).toBeNull()
  })

  it('a rename made elsewhere is announced on focus re-read', async () => {
    const { result, fetchGrids } = await mount(listOf(A, B))
    fetchGrids.mockResolvedValue(listOf(A, { ...B, name: 'Renamed', revision: 2 }))
    now += REREAD_MIN_INTERVAL_MS
    await act(async () => {
      window.dispatchEvent(new Event('focus'))
    })
    await waitFor(() => expect(result.current.layouts[1].name).toBe('Renamed'))
    expect(result.current.notice?.kind).toBe('merged')
  })

  it('a move made elsewhere is announced on re-read; the same list again is not', async () => {
    const { result, fetchGrids } = await mount(listOf(A, B))
    fetchGrids.mockResolvedValue(listOf(A, B))
    now += REREAD_MIN_INTERVAL_MS
    await act(async () => {
      window.dispatchEvent(new Event('focus'))
    })
    expect(result.current.notice).toBeNull()
    fetchGrids.mockResolvedValue(listOf({ ...B, position: 0 }, { ...A, position: 1 }))
    now += REREAD_MIN_INTERVAL_MS
    await act(async () => {
      window.dispatchEvent(new Event('focus'))
    })
    await waitFor(() => expect(result.current.notice?.kind).toBe('merged'))
  })

  it('the active grid deleted elsewhere, seen on re-read, lands on its neighbour with the notice', async () => {
    writeActiveGrid('automations', 'g_b')
    const { result, fetchGrids } = await mount(listOf(A, B, C))
    fetchGrids.mockResolvedValue(listOf(A, { ...C, position: 1 }))
    now += REREAD_MIN_INTERVAL_MS
    await act(async () => {
      window.dispatchEvent(new Event('focus'))
    })
    await waitFor(() => expect(result.current.activeId).toBe('g_c'))
    expect(result.current.notice).toMatchObject({
      kind: 'deleted_elsewhere',
      text: 'Esta grade foi excluída em outro aparelho. Você está agora em “Grade 3”.',
      speech: 'Esta grade foi excluída em outro aparelho.',
    })
  })

  it('on 404 re-reads, falls to the neighbour and never retries the write elsewhere', async () => {
    writeActiveGrid('automations', 'g_b')
    const { result, writes, fetchGrids } = await mount(listOf(A, B, C))
    writes.pinGrid.mockRejectedValue(refusal(404, 'layout_not_found'))
    fetchGrids.mockResolvedValue(listOf(A, { ...C, position: 1 }))
    let outcome
    await act(async () => {
      outcome = await result.current.pin([chat('y')])
    })
    expect(outcome).toEqual({ ok: false, code: 'layout_not_found' })
    expect(writes.pinGrid).toHaveBeenCalledTimes(1)
    expect(writes.pinGrid).toHaveBeenCalledWith('g_b', [chat('y')])
    expect(writes.createGrid).not.toHaveBeenCalled()
    expect(fetchGrids).toHaveBeenCalledTimes(2)
    expect(result.current.layouts.map((layout) => layout.id)).toEqual(['automations', 'g_c'])
    expect(result.current.activeId).toBe('g_c')
    expect(readActiveGrid('automations')).toBe('g_c')
    expect(result.current.notice).toMatchObject({ kind: 'deleted_elsewhere', speech: GRID_NOTICE.deleted_elsewhere.speech })
  })

  // The phone's "Organizar" writes to any grid: a 404 on a grid that is not the active one must not say "Você está agora
  // em" (the active did not change), and the active stays.
  it('on 404 for a grid that is not the active one keeps the active and names the grid that went', async () => {
    const { result, writes, fetchGrids } = await mount(listOf(A, B, C))
    writes.renameGrid.mockRejectedValue(refusal(404, 'layout_not_found'))
    fetchGrids.mockResolvedValue(listOf(A, { ...C, position: 1 }))
    let outcome
    await act(async () => {
      outcome = await result.current.rename('g_b', 'Novo')
    })
    expect(outcome).toEqual({ ok: false, code: 'layout_not_found' })
    expect(writes.renameGrid).toHaveBeenCalledTimes(1)
    expect(result.current.activeId).toBe('automations')
    expect(readActiveGrid('automations')).toBeNull()
    expect(result.current.layouts.map((layout) => layout.id)).toEqual(['automations', 'g_c'])
    expect(result.current.notice).toMatchObject({
      kind: 'other_deleted_elsewhere',
      text: 'A grade “Grade 2” foi excluída em outro aparelho.',
      speech: GRID_NOTICE.other_deleted_elsewhere.speech,
    })
    expect(result.current.notice.text).not.toMatch(/está agora/)
  })

  it('on 404 for another grid while the active one is gone too, lands on the neighbour of the active', async () => {
    writeActiveGrid('automations', 'g_b')
    const { result, writes, fetchGrids } = await mount(listOf(A, B, C))
    writes.moveGrid.mockRejectedValue(refusal(404, 'layout_not_found'))
    fetchGrids.mockResolvedValue(listOf(A))
    await act(async () => {
      await result.current.move('g_c', 'earlier')
    })
    expect(result.current.activeId).toBe('automations')
    expect(result.current.notice).toMatchObject({ kind: 'deleted_elsewhere', text: 'Esta grade foi excluída em outro aparelho. Você está agora em “Grade 1”.' })
  })

  it('on 409 layout_conflict keeps the grid and shows the current layout', async () => {
    writeActiveGrid('automations', 'g_b')
    const { result, writes } = await mount(listOf(A, B))
    const current = { ...B, revision: 5, panels: [chat('new')] }
    writes.deleteGrid.mockRejectedValue(refusal(409, 'layout_conflict', { layout: current }))
    let outcome
    await act(async () => {
      outcome = await result.current.remove('g_b')
    })
    expect(outcome).toEqual({ ok: false, code: 'layout_conflict' })
    expect(result.current.layouts).toEqual([A, current])
    expect(result.current.activeId).toBe('g_b')
    expect(result.current.panels).toEqual([chat('new')])
    expect(result.current.undo).toBeNull()
    expect(result.current.notice).toMatchObject({
      kind: 'delete_conflict',
      text: 'Esta grade mudou em outro aparelho. Confira antes de excluir.',
      speech: 'Esta grade mudou em outro aparelho. Confira antes de excluir.',
    })
    writes.deleteGrid.mockResolvedValue(written(current, A))
    await act(async () => {
      await result.current.remove('g_b')
    })
    expect(writes.deleteGrid).toHaveBeenLastCalledWith('g_b', 5)
  })

  it('a 409 last_layout from the server says so in place', async () => {
    const { result, writes } = await mount(listOf(A, B))
    writes.deleteGrid.mockRejectedValue(refusal(409, 'last_layout'))
    let outcome
    await act(async () => {
      outcome = await result.current.remove('g_b')
    })
    expect(outcome).toEqual({ ok: false, code: 'last_layout' })
    expect(result.current.notice?.kind).toBe('last_layout')
  })
})

describe('useMonitorLayout: failures', () => {
  it('a network failure keeps the list and offers retry that only re-reads', async () => {
    const { result, writes, fetchGrids } = await mount(listOf(A, B))
    writes.moveGrid.mockRejectedValue(offline())
    let outcome
    await act(async () => {
      outcome = await result.current.move('g_b', 'earlier')
    })
    expect(outcome).toEqual({ ok: false, code: 'request_failed' })
    expect(result.current.layouts).toEqual([A, B])
    expect(result.current.notice).toMatchObject({ kind: 'write_failed', text: 'Não consegui salvar a grade. Tente de novo.', speech: null })
    await act(async () => {
      await result.current.retry()
    })
    expect(fetchGrids).toHaveBeenCalledTimes(2)
    expect(writes.moveGrid).toHaveBeenCalledTimes(1)
    expect(result.current.notice).toBeNull()
    expect(result.current.status).toBe('ready')
  })

  it('a failing server (5xx) is a failed write too; an answer out of the contract is not applied', async () => {
    const { result, writes } = await mount(listOf(A))
    writes.pinGrid.mockRejectedValueOnce(refusal(500, 'internal_error')).mockResolvedValueOnce({ layouts: [] })
    let outcome
    await act(async () => {
      outcome = await result.current.pin([chat('y')])
    })
    expect(outcome).toEqual({ ok: false, code: 'internal_error' })
    expect(result.current.notice?.kind).toBe('write_failed')
    await act(async () => {
      outcome = await result.current.pin([chat('y')])
    })
    expect(outcome).toEqual({ ok: false, code: 'request_failed' })
    expect(result.current.layouts).toEqual([A])
  })

  it('a re-read that fails after a good one keeps the list', async () => {
    const { result, fetchGrids } = await mount(listOf(A))
    fetchGrids.mockRejectedValue(offline())
    now += REREAD_MIN_INTERVAL_MS
    await act(async () => {
      window.dispatchEvent(new Event('focus'))
    })
    expect(fetchGrids).toHaveBeenCalledTimes(2)
    expect(result.current.status).toBe('ready')
    expect(result.current.layouts).toEqual([A])
    expect(result.current.notice).toBeNull()
  })
})
