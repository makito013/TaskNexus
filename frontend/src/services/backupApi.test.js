import { afterEach, describe, expect, it, vi } from 'vitest'
import { backupApi } from './backupApi.js'

const answer = (status, body) => ({ ok: status < 400, status, json: async () => body })
const answerWith = (...args) => vi.stubGlobal('fetch', vi.fn().mockResolvedValue(answer(...args)))
const failureOf = (promise) => promise.then(() => null, (error) => error)

describe('backupApi', () => {
  afterEach(() => vi.unstubAllGlobals())

  it('sends the file and the password of an import as a form', async () => {
    answerWith(200, { staging_id: 's1' })
    const file = new File(['x'], 'a.tnxbak')
    await backupApi.stageImport(file, 'secret')
    const [url, init] = fetch.mock.calls[0]
    expect([url, init.method, init.body.get('password'), init.body.get('file').name]).toEqual(['/api/backup/imports', 'POST', 'secret', 'a.tnxbak'])
    // The browser writes the boundary of the form.
    expect(init.headers).toBeUndefined()
  })

  it('sends the mappings and the confirmation', async () => {
    answerWith(202, { restart_required: true })
    await backupApi.confirmImport('s1', [{ from_prefix: 'C:\\a', to_prefix: '/a' }], true)
    const [url, init] = fetch.mock.calls[0]
    expect(url).toBe('/api/backup/imports/s1/confirm')
    expect(JSON.parse(init.body)).toEqual({ path_mappings: [{ from_prefix: 'C:\\a', to_prefix: '/a' }], confirm_replace: true })
  })

  it('throws the refusal of the server with its code, message and mappings', async () => {
    const mappings = [{ from_prefix: 'C:\\a', to_prefix: '', code: 'home_root', message: 'Escolha uma subpasta.' }]
    answerWith(422, { detail: { code: 'invalid_mapping', message: 'Não pode ser usada.', mappings } })
    expect(await failureOf(backupApi.confirmImport('s1', [], true)))
      .toMatchObject({ status: 422, code: 'invalid_mapping', message: 'Não pode ser usada.', mappings })
  })

  it.each([
    ['the list of FastAPI', 422, { detail: [{ msg: 'field required' }] }, 'O servidor respondeu com um erro (HTTP 422).'],
    ['the request guard', 403, { detail: { code: 'origin_not_allowed', message: 'origin not allowed' } }, 'O servidor recusou o pedido: este endereço não pode fazer isso.'],
  ])('never shows a text that is not for the screen: %s', async (_name, status, body, message) => {
    answerWith(status, body)
    expect((await failureOf(backupApi.startExport('x'))).message).toBe(message)
  })

  it('says when there was no answer', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('Failed to fetch')))
    expect(await failureOf(backupApi.fetchExport('e1'))).toMatchObject({ status: null, code: null, message: expect.stringContaining('não respondeu') })
  })
})
