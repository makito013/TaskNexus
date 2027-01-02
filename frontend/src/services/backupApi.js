// Client of `/api/backup/*`. A refusal throws an Error with { status, code, mappings } and a `message` ready for the
// screen; no answer at all throws the same Error with `status` null.
const BASE = '/api/backup'

const NO_ANSWER = 'O servidor não respondeu. Confira a conexão e tente de novo.'
const NOT_ALLOWED = 'O servidor recusou o pedido: este endereço não pode fazer isso.'

function failure(message, { status = null, code = null, mappings = [] } = {}) {
  return Object.assign(new Error(message), { status, code, mappings })
}

async function request(path, init) {
  let response
  try {
    response = await fetch(`${BASE}${path}`, init)
  } catch {
    throw failure(NO_ANSWER)
  }
  let body = null
  try {
    body = await response.json()
  } catch {
    /* non-JSON body (a proxy, a restart) */
  }
  if (response.ok && body) return body
  // The 422 of FastAPI itself has a list here, and the 403 of the request guard a text that is not for the screen.
  const detail = body?.detail?.code ? body.detail : null
  const message = response.status === 403 ? NOT_ALLOWED : detail?.message
  throw failure(message || `O servidor respondeu com um erro (HTTP ${response.status}).`, {
    status: response.status, code: detail?.code ?? null, mappings: detail?.mappings ?? [],
  })
}

const postJson = (body) => ({ method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
const segment = encodeURIComponent

export const backupApi = {
  startExport: (password) => request('/exports', postJson({ password })),
  fetchExport: (exportId) => request(`/exports/${segment(exportId)}`),
  // For the browser to open, never for fetch: the file can be huge, and the server erases it after one download.
  exportDownloadUrl: (exportId) => `${BASE}/exports/${segment(exportId)}/download`,

  stageImport(file, password) {
    const form = new FormData()
    form.append('password', password)
    form.append('file', file)
    return request('/imports', { method: 'POST', body: form })
  },
  // mappings: [{ from_prefix, to_prefix }]
  confirmImport: (stagingId, mappings, confirmReplace) => request(
    `/imports/${segment(stagingId)}/confirm`, postJson({ path_mappings: mappings, confirm_replace: confirmReplace }),
  ),
  // { last_import: null | { imported_at, secrets_status, agents_to_reconfigure: [{ id, name }] } }
  fetchLastImport: () => request('/last-import'),
  // pending: the confirmed import the next restart applies (or null), with what its notices need.
  // last_error: { failed_at } when the last restart could not apply one (or null).
  fetchImportState: () => request('/import-state'),
  // Also takes back a confirmed import, until the server restarts.
  discardImport: (stagingId) => request(`/imports/${segment(stagingId)}`, { method: 'DELETE' }),
}
