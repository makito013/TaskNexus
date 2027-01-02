// Client of the automations REST (contract C4 of the automations plan) and of the helpers of the editor.
// Kept out of api.js on purpose (as workspacesApi.js is): only the v3 module of Automações imports it, and only its
// writing hooks (useAutomations.js, useRuns.js, useScheduleInfo.js) call the writes; the others, useAttentionRuns.js
// among them, only read (see automationWriteGuard.test.js).
//
// Every error of the server has the body `{ code, detail, field? , run_id? }` at the top level. A failed call rejects
// with an Error that carries `status`, `code`, `detail`, `field` and the whole `body` (the 409 `run_already_active`
// brings the id of the active run in `body.run_id`). A body that is not JSON leaves `code` null.
const BASE = '/api/automations'

function jsonRequest(method, body) {
  return { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }
}

async function request(path, init = {}, { signal } = {}) {
  const response = await fetch(`${BASE}${path}`, signal ? { ...init, signal } : init)
  if (!response.ok) throw await failure(response)
  // 204 (delete) has no body.
  if (response.status === 204) return null
  return response.json()
}

async function failure(response) {
  let body = null
  try {
    body = await response.json()
  } catch {
    /* non-JSON body */
  }
  const detail = typeof body?.detail === 'string' ? body.detail : null
  const error = new Error(detail || `HTTP ${response.status}`)
  error.status = response.status
  error.code = typeof body?.code === 'string' ? body.code : null
  error.detail = detail
  error.field = typeof body?.field === 'string' ? body.field : null
  error.body = body && typeof body === 'object' ? body : null
  return error
}

function query(params) {
  const search = new URLSearchParams()
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== null && value !== '') search.set(key, String(value))
  }
  const text = search.toString()
  return text ? `?${text}` : ''
}

export const automationsApi = {
  // What each agent can do, the variables, the tools and the closed list of reason codes.
  fetchCapabilities() {
    return request('/capabilities')
  },

  fetchAutomations() {
    return request('')
  },

  fetchAutomation(id) {
    return request(`/${encodeURIComponent(id)}`)
  },

  createAutomation(input) {
    return request('', jsonRequest('POST', input))
  },

  updateAutomation(id, input) {
    return request(`/${encodeURIComponent(id)}`, jsonRequest('PUT', input))
  },

  setEnabled(id, enabled) {
    return request(`/${encodeURIComponent(id)}`, jsonRequest('PATCH', { enabled }))
  },

  deleteAutomation(id) {
    return request(`/${encodeURIComponent(id)}`, { method: 'DELETE' })
  },

  // body: { card_id?, params? }. 201 with the run; 409 `run_already_active` carries `body.run_id`.
  runNow(id, body = {}) {
    return request(`/${encodeURIComponent(id)}/runs`, jsonRequest('POST', body))
  },

  // { runs, next_before, next_before_id, summary? }. `view` is a tab of the runs (active, attention, errors, done);
  // `status` is one run status (never both). `before` + `beforeId` are the cursor the previous page answered. `summary: 1`
  // adds { attention, attention_capped, active }, counted over every run.
  fetchRuns({ view, status, automationId, limit, before, beforeId, summary } = {}, options) {
    return request(`/runs${query({ view, status, automation_id: automationId, limit, before, before_id: beforeId, summary })}`, {}, options)
  },

  fetchRun(runId) {
    return request(`/runs/${encodeURIComponent(runId)}`)
  },

  // 202 with { status }.
  cancelRun(runId) {
    return request(`/runs/${encodeURIComponent(runId)}/cancel`, { method: 'POST' })
  },

  // A run that waits for its next attempt: 202 with the run (`status: queued`); 404 `run_not_found`, 409 `run_not_waiting`.
  retryNow(runId) {
    return request(`/runs/${encodeURIComponent(runId)}/retry-now`, { method: 'POST' })
  },

  // A paused run whose questions are all answered goes on without waiting the 90 seconds: 202 with the run (`status:
  // queued`); 404 `run_not_found`, 409 `run_not_paused` or `questions_pending`.
  continueRun(runId) {
    return request(`/runs/${encodeURIComponent(runId)}/continue`, { method: 'POST' })
  },

  // Another agent for the rest of this run only: 200 with the run; 409 `run_not_waiting`; 422 `agent_unavailable`,
  // `agent_kind_unsupported` or `capability_unsupported` (with `field`).
  switchAgent(runId, agentId) {
    return request(`/runs/${encodeURIComponent(runId)}/switch-agent`, jsonRequest('POST', { agent_id: agentId }))
  },

  // The agents a waiting run may move to: { agents: [{ id, name, kind, current, compatible, reason?, field? }] }.
  fetchAgentOptions(runId, options) {
    return request(`/runs/${encodeURIComponent(runId)}/agent-options`, {}, options)
  },

  // Clears the "pede atenção" mark of a run: 204.
  ackRun(runId) {
    return request(`/runs/${encodeURIComponent(runId)}/ack`, { method: 'POST' })
  },

  // The person's decision on an ended run (`outcome`: done or error): 200 with the run; 404 `run_not_found`; 409
  // `run_not_finished` or `run_not_triageable`. Idempotent.
  triageRun(runId, outcome) {
    return request(`/runs/${encodeURIComponent(runId)}/triage`, jsonRequest('POST', { outcome }))
  },

  // Takes that decision back: 200 with the run, which returns to the tab it came from. Idempotent.
  untriageRun(runId) {
    return request(`/runs/${encodeURIComponent(runId)}/triage`, { method: 'DELETE' })
  },

  // The cards of the picker: at most `limit` (the server caps it at 50), never the whole board. `q` is a title
  // fragment or "#132".
  fetchCardOptions({ q, limit = 20 } = {}, options) {
    return request(`/card-options${query({ q, limit })}`, {}, options)
  },

  // The commands an agent knows: [{ name, description, argument_hint, source, handling }] with `handling` dispatch, ui
  // or terminal_only (lot 3.5, C19.8). Without `folderRef` (null leaves the query) only the global ones.
  fetchCommands({ folderRef = null, agentId }, options) {
    return request(`/commands${query({ folder_ref: folderRef, agent_id: agentId })}`, {}, options)
  },

  // What the agent would receive: { mode, text, env, problems }. Rendered by the server (the same templating the
  // runner uses); the client never builds it.
  previewCommand({ agentId, command, params, cardId }, options) {
    const body = { agent_id: agentId, command, params: params ?? {} }
    if (cardId !== undefined && cardId !== null) body.card_id = cardId
    return request('/preview', jsonRequest('POST', body), options)
  },

  // Phase 3 (contract C17). The time zone of the server and the clock it reads: { server_now, timezone, limits }.
  getScheduleInfo(options) {
    return request('/schedule-info', {}, options)
  },

  // The one write of the time zone. `name` is an IANA name, or null for the automatic one. 200 with
  // { timezone, server_now }; 422 `timezone_invalid` (`field: "name"`) or `tzdata_missing`.
  putTimezone(name) {
    return request('/timezone', jsonRequest('PUT', { name }))
  },

  // The next instants of a rule, and (before_due) the cards that enter now: { timezone, server_now, next, cards, problems }.
  // A read, although it is a POST: nothing is saved. `folderRef` limits the cards to its workspace; `automationId` anchors an interval.
  schedulePreview({ triggerConfig, folderRef, cardFilter, useCardFolder = false, automationId }, options) {
    const body = { trigger_config: triggerConfig }
    if (folderRef) body.folder_ref = folderRef
    if (cardFilter) body.card_filter = cardFilter
    if (useCardFolder) body.use_card_folder = true
    if (automationId !== undefined && automationId !== null) body.automation_id = automationId
    return request('/schedule-preview', jsonRequest('POST', body), options)
  },
}
