import { describe, it, expect, vi, afterEach } from 'vitest'
import { monitorApi } from './monitorApi.js'

// The front half of the contract test of the grids (C24.3): the same paths, verbs and body keys that the backend's
// test_monitor_grids_api.py::test_contract_shapes checks on the server.

function jsonResponse(body, { ok = true, status = 200 } = {}) {
  return { ok, status, json: async () => body }
}

const calls = (spy) => spy.mock.calls.map(([url, init]) => [
  url, init?.method ?? 'GET', init?.body === undefined ? undefined : JSON.parse(init.body),
])

afterEach(() => vi.restoreAllMocks())

describe('monitorApi grid routes (C24.3)', () => {
  it.each([
    ['fetchGrids', [{ source: 'automations' }], 'GET', '/api/monitor/grids?source=automations', undefined],
    ['fetchGrids', [{ source: 'project', workspaceKey: 'Pessoal/a b' }], 'GET', '/api/monitor/grids?source=project&workspace_key=Pessoal%2Fa+b', undefined],
    ['createGrid', [{ source: 'automations', name: 'Grade 2' }], 'POST', '/api/monitor/grids', { source: 'automations', name: 'Grade 2' }],
    [
      'createGrid',
      [{ source: 'project', workspaceKey: '.w3', name: 'Grade 1', panels: [{ kind: 'chat', ref: { run_id: 'r1' } }], index: 0 }],
      'POST', '/api/monitor/grids',
      { source: 'project', workspace_key: '.w3', name: 'Grade 1', panels: [{ kind: 'chat', ref: { run_id: 'r1' } }], index: 0 },
    ],
    ['fetchGrids', [{ source: 'dashboard' }], 'GET', '/api/monitor/grids?source=dashboard', undefined],
    [
      'createGrid',
      [{ source: 'dashboard', name: 'Grade 1', panels: [], index: 2, kind: 'chat_grid', auto: { origins: { projects: 12.5 }, workspace_keys: null }, removedKeys: ['r1'] }],
      'POST', '/api/monitor/grids',
      { source: 'dashboard', name: 'Grade 1', panels: [], index: 2, kind: 'chat_grid', auto: { origins: { projects: 12.5 }, workspace_keys: null }, removed_keys: ['r1'] },
    ],
    ['fetchSavedGrids', [], 'GET', '/api/monitor/saved-grids', undefined],
    ['importSavedGrids', [['g_1']], 'POST', '/api/monitor/saved-grids/import', { ids: ['g_1'] }],
    ['discardSavedGrids', [[{ id: 'g_1', revision: 2, name: 'Dev' }]], 'POST', '/api/monitor/saved-grids/discard', { grids: [{ id: 'g_1', revision: 2 }] }],
    ['deleteGrid', ['g_1', 3], 'DELETE', '/api/monitor/grids/g_1?revision=3', undefined],
    ['pinGrid', ['automations', [{ kind: 'terminal', ref: { run_id: 'r1' } }]], 'POST', '/api/monitor/grids/automations/pin', { panels: [{ kind: 'terminal', ref: { run_id: 'r1' } }] }],
    ['updateGrid', ['g_1', { name: 'Dev' }], 'PATCH', '/api/monitor/grids/g_1', { name: 'Dev' }],
    ['updateGrid', ['g_1', { auto: null }], 'PATCH', '/api/monitor/grids/g_1', { auto: null }],
    ['pinGrid', ['g_1', [], { overflow: true }], 'POST', '/api/monitor/grids/g_1/pin', { panels: [], overflow: true }],
    ['createGrid', [{ source: 'dashboard', name: 'Back', overflow: true }], 'POST', '/api/monitor/grids', { source: 'dashboard', name: 'Back', overflow: true }],
    ['fetchActivity', [{ source: 'dashboard', includeAll: true }], 'GET', '/api/monitor/activity?source=dashboard&include=all', undefined],
    ['swapGrid', ['g1', 'a', 'b'], 'POST', '/api/monitor/grids/g1/swap', { in: 'a', out: 'b' }],
    ['unpinGrid', ['automations', ['r1']], 'POST', '/api/monitor/grids/automations/unpin', { keys: ['r1'] }],
    ['moveGrid', ['g_1', 'earlier'], 'POST', '/api/monitor/grids/g_1/move', { direction: 'earlier' }],
  ])('%s %j asks %s %s', async (method, args, verb, url, body) => {
    const spy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(jsonResponse({}))
    await monitorApi[method](...args)
    expect(calls(spy)).toEqual([[url, verb, body]])
  })

  it('sends the writes as JSON', async () => {
    const spy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(jsonResponse({}))
    await monitorApi.pinGrid('automations', [])
    expect(spy.mock.calls[0][1].headers).toEqual({ 'Content-Type': 'application/json' })
  })

  it('never sends a workspace_key for the automations, nor any field it was not given', async () => {
    const spy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(jsonResponse({}))
    await monitorApi.createGrid({ source: 'automations', workspaceKey: 'ignored', name: 'Grade 3' })
    expect(Object.keys(JSON.parse(spy.mock.calls[0][1].body)).sort()).toEqual(['name', 'source'])
  })

  it('encodes the id of a grid in the path', async () => {
    const spy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(jsonResponse({}))
    await monitorApi.updateGrid('project:a/b?c#d', { name: 'X' })
    await monitorApi.pinGrid('project:a/b', [])
    await monitorApi.deleteGrid('project:a b', 1)
    expect(spy.mock.calls.map(([url]) => url)).toEqual([
      '/api/monitor/grids/project%3Aa%2Fb%3Fc%23d',
      '/api/monitor/grids/project%3Aa%2Fb/pin',
      '/api/monitor/grids/project%3Aa%20b?revision=1',
    ])
  })

  it('keeps the activity route as it was', async () => {
    const spy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(jsonResponse({ rows: [] }))
    await monitorApi.fetchActivity({ source: 'project', workspaceKey: 'Pessoal' })
    expect(calls(spy)).toEqual([['/api/monitor/activity?source=project&workspace_key=Pessoal&include=all', 'GET', undefined]])
  })

  it('the legacy whole-list routes left the client', () => {
    expect(monitorApi.fetchLayout).toBeUndefined()
    expect(monitorApi.putLayout).toBeUndefined()
    expect(Object.keys(monitorApi).sort()).toEqual([
      'createGrid', 'deleteGrid', 'discardSavedGrids', 'fetchActivity', 'fetchGrids', 'fetchSavedGrids', 'importSavedGrids', 'moveGrid', 'pinGrid', 'swapGrid', 'unpinGrid', 'updateGrid',
    ])
  })
})

describe('monitorApi errors', () => {
  it('a refusal carries status, code, field and the whole body (the 409 brings the current grid)', async () => {
    const current = { id: 'g_1', name: 'Grade 2', revision: 4, panels: [] }
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(jsonResponse(
      { code: 'layout_conflict', detail: 'the grid changed since it was read', layout: current }, { ok: false, status: 409 },
    ))
    await expect(monitorApi.deleteGrid('g_1', 3)).rejects.toMatchObject({
      status: 409, code: 'layout_conflict', field: null, body: { layout: current }, message: 'the grid changed since it was read',
    })
  })

  it('a 422 carries its field', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(jsonResponse(
      { code: 'layout_name_invalid', detail: 'bad name', field: 'name' }, { ok: false, status: 422 },
    ))
    await expect(monitorApi.updateGrid('g_1', { name: '' })).rejects.toMatchObject({ status: 422, code: 'layout_name_invalid', field: 'name' })
  })

  it('a body that is not JSON leaves code and body null', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue({ ok: false, status: 502, json: async () => { throw new SyntaxError('html') } })
    await expect(monitorApi.fetchGrids({ source: 'automations' })).rejects.toMatchObject({ status: 502, code: null, body: null, message: 'HTTP 502' })
  })

  it('a request with no answer rejects with no status', async () => {
    vi.spyOn(globalThis, 'fetch').mockRejectedValue(new TypeError('Failed to fetch'))
    const error = await monitorApi.pinGrid('automations', []).catch((reason) => reason)
    expect(error).toBeInstanceOf(TypeError)
    expect(error.status).toBeUndefined()
  })
})
