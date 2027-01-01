import { describe, it, expect, vi, afterEach } from 'vitest'
import { api } from './api.js'

const respond = (body, status = 200) => vi.spyOn(globalThis, 'fetch').mockResolvedValue(
  { ok: status < 400, status, json: async () => body },
)
const sentBody = (fetchSpy) => JSON.parse(fetchSpy.mock.calls.at(-1)[1].body)
const failureOf = (promise) => promise.then(() => { throw new Error('should have been refused') }, (error) => error)

describe('board files api', () => {
  afterEach(() => vi.restoreAllMocks())

  it('reads the period and the usage', async () => {
    const fetchSpy = respond({ done_files_retention_days: 30 })
    await expect(api.fetchBoardSettings()).resolves.toEqual({ done_files_retention_days: 30 })
    expect(fetchSpy).toHaveBeenLastCalledWith('/api/settings/board')
    await api.fetchBoardFilesUsage()
    expect(fetchSpy).toHaveBeenLastCalledWith('/api/board/files/usage')
  })

  it('saves the period without the confirmation unless it is given', async () => {
    const fetchSpy = respond({ done_files_retention_days: 30 })
    await api.updateBoardSettings(30)
    expect(fetchSpy.mock.calls[0][0]).toBe('/api/settings/board')
    expect(fetchSpy.mock.calls[0][1].method).toBe('PUT')
    expect(sentBody(fetchSpy)).toEqual({ done_files_retention_days: 30, confirm_expired: false })
    await api.updateBoardSettings(30, { confirmExpired: true })
    expect(sentBody(fetchSpy)).toEqual({ done_files_retention_days: 30, confirm_expired: true })
  })

  it('purges with the as_of exactly as it came', async () => {
    const fetchSpy = respond({ deleted_files: 1, freed_bytes: 10, failed_files: 0, skipped_files: 0 })
    await expect(api.purgeBoardFiles(1767096000.123456)).resolves.toMatchObject({ deleted_files: 1 })
    expect(fetchSpy.mock.calls[0][0]).toBe('/api/board/files/purge')
    expect(fetchSpy.mock.calls[0][1].method).toBe('POST')
    expect(sentBody(fetchSpy)).toEqual({ as_of: 1767096000.123456 })
  })

  it('carries the code and the numbers of a structured 409', async () => {
    respond({ detail: { code: 'confirmation_required', message: 'Já existem arquivos vencidos.', files: 3, bytes: 2048 } }, 409)
    expect(await failureOf(api.updateBoardSettings(1))).toMatchObject({
      status: 409, code: 'confirmation_required', message: 'Já existem arquivos vencidos.', files: 3, bytes: 2048,
    })
  })

  it('has the code but no numbers when the refusal has none', async () => {
    respond({ detail: { code: 'unsafe_instance', message: 'Nada foi apagado.' } }, 409)
    expect(await failureOf(api.purgeBoardFiles(1))).toMatchObject({ code: 'unsafe_instance', files: null, bytes: null })
  })

  it('has no code for the list of a 422, nor for a body that is not JSON', async () => {
    respond({ detail: [{ msg: 'Input should be a valid integer' }] }, 422)
    expect(await failureOf(api.updateBoardSettings(-1))).toMatchObject({
      status: 422, code: null, message: 'Falha ao salvar configuração do board',
    })
    vi.spyOn(globalThis, 'fetch').mockResolvedValue({ ok: false, status: 502, json: async () => { throw new SyntaxError('html') } })
    expect(await failureOf(api.fetchBoardFilesUsage())).toMatchObject({ status: 502, code: null })
  })

  it('lets a network failure through', async () => {
    vi.spyOn(globalThis, 'fetch').mockRejectedValue(new TypeError('Failed to fetch'))
    await expect(api.purgeBoardFiles(1)).rejects.toThrow('Failed to fetch')
  })
})
