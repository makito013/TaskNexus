import { describe, it, expect, vi, afterEach } from 'vitest'
import { automationsApi } from './automationsApi.js'

function jsonResponse(body, { ok = true, status = 200 } = {}) {
  return { ok, status, json: async () => body }
}

afterEach(() => vi.restoreAllMocks())

describe('automationsApi routes', () => {
  it.each([
    ['fetchCapabilities', [], 'GET', '/api/automations/capabilities'],
    ['fetchAutomations', [], 'GET', '/api/automations'],
    ['fetchAutomation', [7], 'GET', '/api/automations/7'],
    ['fetchRun', ['3f9c'], 'GET', '/api/automations/runs/3f9c'],
    ['fetchRuns', [{ status: 'running', limit: 50 }], 'GET', '/api/automations/runs?status=running&limit=50'],
    ['fetchRuns', [{ automationId: 3, before: 12.5 }], 'GET', '/api/automations/runs?automation_id=3&before=12.5'],
    ['fetchRuns', [], 'GET', '/api/automations/runs'],
    ['fetchRuns', [{ view: 'errors', limit: 50, before: 12.5, beforeId: 'a' }], 'GET', '/api/automations/runs?view=errors&limit=50&before=12.5&before_id=a'],
    ['fetchRuns', [{ limit: 50, summary: 1 }], 'GET', '/api/automations/runs?limit=50&summary=1'],
    ['triageRun', ['3f9c', 'done'], 'POST', '/api/automations/runs/3f9c/triage'],
    ['untriageRun', ['3f9c'], 'DELETE', '/api/automations/runs/3f9c/triage'],
    ['fetchCardOptions', [{ q: '#132' }], 'GET', '/api/automations/card-options?q=%23132&limit=20'],
    ['fetchCardOptions', [{}], 'GET', '/api/automations/card-options?limit=20'],
    ['fetchCommands', [{ folderRef: 'a/b', agentId: 'claude-main' }], 'GET', '/api/automations/commands?folder_ref=a%2Fb&agent_id=claude-main'],
    // Lot 3.5 (C19.8): without a folder (the card's folder, or no project chosen yet) the global commands.
    ['fetchCommands', [{ agentId: 'claude-main' }], 'GET', '/api/automations/commands?agent_id=claude-main'],
    ['fetchCommands', [{ folderRef: null, agentId: 'claude-main' }], 'GET', '/api/automations/commands?agent_id=claude-main'],
    ['fetchAgentOptions', ['3f9c'], 'GET', '/api/automations/runs/3f9c/agent-options'],
    ['retryNow', ['3f9c'], 'POST', '/api/automations/runs/3f9c/retry-now'],
    ['ackRun', ['3f9c'], 'POST', '/api/automations/runs/3f9c/ack'],
    ['switchAgent', ['3f9c', 'claude-podesubir'], 'POST', '/api/automations/runs/3f9c/switch-agent'],
  ])('%s %j asks %s %s', async (method, args, verb, url) => {
    const spy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(jsonResponse({}))
    await automationsApi[method](...args)
    expect(spy.mock.calls[0][0]).toBe(url)
    expect(spy.mock.calls[0][1]?.method ?? 'GET').toBe(verb)
  })

  it('new routes hit the right urls and carry the body they must', async () => {
    const spy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(jsonResponse({}))
    await automationsApi.switchAgent('a/b', 'claude-podesubir')
    await automationsApi.retryNow('a/b')
    await automationsApi.triageRun('a/b', 'error')
    await automationsApi.untriageRun('a/b')
    expect(spy.mock.calls.map(([url, init]) => [url, init.method, init.body])).toEqual([
      ['/api/automations/runs/a%2Fb/switch-agent', 'POST', '{"agent_id":"claude-podesubir"}'],
      ['/api/automations/runs/a%2Fb/retry-now', 'POST', undefined],
      ['/api/automations/runs/a%2Fb/triage', 'POST', '{"outcome":"error"}'],
      ['/api/automations/runs/a%2Fb/triage', 'DELETE', undefined],
    ])
  })

  it('reads the 204 of the ack as no body and a 409 as an error with its code', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce({ ok: true, status: 204, json: async () => { throw new SyntaxError('empty') } })
    await expect(automationsApi.ackRun('x')).resolves.toBeNull()
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(jsonResponse({ code: 'run_not_waiting', detail: 'not waiting' }, { ok: false, status: 409 }))
    await expect(automationsApi.retryNow('x')).rejects.toMatchObject({ status: 409, code: 'run_not_waiting' })
  })

  it('sends the writes as JSON with the right verb', async () => {
    const spy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(jsonResponse({}))
    await automationsApi.createAutomation({ name: 'A' })
    await automationsApi.updateAutomation(7, { name: 'B' })
    await automationsApi.setEnabled(7, false)
    await automationsApi.runNow(7, { card_id: 132, params: { target_column: 'Em revisão' } })
    await automationsApi.cancelRun('3f9c')
    const calls = spy.mock.calls.map(([url, init]) => [url, init.method, init.body])
    expect(calls).toEqual([
      ['/api/automations', 'POST', '{"name":"A"}'],
      ['/api/automations/7', 'PUT', '{"name":"B"}'],
      ['/api/automations/7', 'PATCH', '{"enabled":false}'],
      ['/api/automations/7/runs', 'POST', '{"card_id":132,"params":{"target_column":"Em revisão"}}'],
      ['/api/automations/runs/3f9c/cancel', 'POST', undefined],
    ])
    expect(spy.mock.calls[0][1].headers).toEqual({ 'Content-Type': 'application/json' })
  })

  it('previews through the server: snake_case body, card_id only when there is one', async () => {
    const spy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(jsonResponse({ mode: 'inline_data', text: 'x', problems: [] }))
    await automationsApi.previewCommand({ agentId: 'claude-main', command: '/a {{card.id}}', params: { p: '1' } })
    await automationsApi.previewCommand({ agentId: 'claude-main', command: 'x', cardId: 132 })
    expect(JSON.parse(spy.mock.calls[0][1].body)).toEqual({ agent_id: 'claude-main', command: '/a {{card.id}}', params: { p: '1' } })
    expect(JSON.parse(spy.mock.calls[1][1].body)).toEqual({ agent_id: 'claude-main', command: 'x', params: {}, card_id: 132 })
  })

  it('schedule routes hit the right urls with the right bodies', async () => {
    const spy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(jsonResponse({}))
    await automationsApi.getScheduleInfo()
    await automationsApi.putTimezone('America/New_York')
    await automationsApi.putTimezone(null)
    await automationsApi.schedulePreview({ triggerConfig: { kind: 'daily', at: '09:00', skip_missed: false } })
    await automationsApi.schedulePreview({ triggerConfig: { kind: 'before_due', days_before: 2 }, folderRef: '.w5/.p52', automationId: 12 })
    const calls = spy.mock.calls.map(([url, init]) => [url, init?.method ?? 'GET', init?.body])
    expect(calls[0].slice(0, 2)).toEqual(['/api/automations/schedule-info', 'GET'])
    expect(calls[1]).toEqual(['/api/automations/timezone', 'PUT', '{"name":"America/New_York"}'])
    expect(calls[2]).toEqual(['/api/automations/timezone', 'PUT', '{"name":null}'])
    expect(calls[3][0]).toBe('/api/automations/schedule-preview')
    expect(JSON.parse(calls[3][2])).toEqual({ trigger_config: { kind: 'daily', at: '09:00', skip_missed: false } })
    expect(JSON.parse(calls[4][2])).toEqual({ trigger_config: { kind: 'before_due', days_before: 2 }, folder_ref: '.w5/.p52', automation_id: 12 })
  })

  it('schedule preview of the card folder without a filter sends use_card_folder and no folder (lot 3.5)', async () => {
    const spy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(jsonResponse({}))
    await automationsApi.schedulePreview({ triggerConfig: { kind: 'before_due', days_before: 1 }, folderRef: null, useCardFolder: true })
    expect(JSON.parse(spy.mock.calls[0][1].body)).toEqual({ trigger_config: { kind: 'before_due', days_before: 1 }, use_card_folder: true })
  })

  it('passes the abort signal to fetch', async () => {
    const spy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(jsonResponse([]))
    const controller = new AbortController()
    await automationsApi.fetchCardOptions({ q: 'a' }, { signal: controller.signal })
    expect(spy.mock.calls[0][1].signal).toBe(controller.signal)
  })

  it('answers null to a 204 (delete)', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue({ ok: true, status: 204, json: async () => { throw new Error('no body') } })
    await expect(automationsApi.deleteAutomation(7)).resolves.toBeNull()
  })
})

describe('automationsApi errors', () => {
  it('rejects with code, detail, field, status and the whole body', async () => {
    const body = { code: 'run_already_active', detail: 'already running', field: 'card_id', run_id: '1a2b' }
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(jsonResponse(body, { ok: false, status: 409 }))
    await expect(automationsApi.runNow(7, { card_id: 1 })).rejects.toMatchObject({
      message: 'already running', status: 409, code: 'run_already_active', detail: 'already running', field: 'card_id', body,
    })
  })

  it('leaves field null when the server names none', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(jsonResponse({ code: 'automation_not_found', detail: 'automation not found' }, { ok: false, status: 404 }))
    await expect(automationsApi.fetchAutomation(9)).rejects.toMatchObject({ code: 'automation_not_found', field: null })
  })

  it('falls back to the HTTP status when the body is not JSON', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue({ ok: false, status: 502, json: async () => { throw new SyntaxError('x') } })
    await expect(automationsApi.fetchAutomations()).rejects.toMatchObject({ message: 'HTTP 502', status: 502, code: null, field: null, body: null })
  })

  it('does not trust a non-string code or detail', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(jsonResponse({ code: { a: 1 }, detail: ['x'], field: 7 }, { ok: false, status: 422 }))
    await expect(automationsApi.fetchAutomations()).rejects.toMatchObject({ message: 'HTTP 422', code: null, detail: null, field: null })
  })

  it('lets a network failure and an abort through untouched', async () => {
    vi.spyOn(globalThis, 'fetch').mockRejectedValue(new TypeError('Failed to fetch'))
    await expect(automationsApi.fetchCapabilities()).rejects.toThrow('Failed to fetch')
  })
})
