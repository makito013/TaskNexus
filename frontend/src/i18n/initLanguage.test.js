import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { getLanguage, getLanguageBoot, initLanguage, LANGUAGE_TIMEOUT_MS, resetLanguage, t } from './index.js'
import { loadCatalog } from './catalogs.js'

vi.mock('./catalogs.js', async (importOriginal) => {
  const original = await importOriginal()
  return { ...original, loadCatalog: vi.fn(original.loadCatalog) }
})

describe('initLanguage', () => {
  let put
  beforeEach(() => {
    put = vi.fn()
    vi.stubGlobal('caches', { open: async () => ({ put }) })
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    window.localStorage.setItem('tasknexus.i18nPreview', '1')
  })
  afterEach(async () => {
    await resetLanguage()
    loadCatalog.mockClear()
    vi.useRealTimers()
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
    window.localStorage.clear()
    window.history.replaceState(null, '', '/')
  })
  const storedForPush = async () => {
    await vi.waitFor(() => expect(put).toHaveBeenCalled())
    return put.mock.calls[0][1].text()
  }

  it('opens in pt-BR, with nothing to download, while the languages are hidden', async () => {
    window.localStorage.removeItem('tasknexus.i18nPreview')
    window.localStorage.setItem('tasknexus.language', 'en')
    expect(await initLanguage()).toMatchObject({ language: 'pt-BR', failed: false })
    expect(loadCatalog).not.toHaveBeenCalled()
    expect(getLanguage()).toBe('pt-BR')
    expect(await storedForPush()).toBe('pt-BR')
  })

  it('opens in the detected language without storing it as a choice', async () => {
    expect(await initLanguage()).toMatchObject({ language: 'en', failed: false })
    expect(t('common:missingText')).toBe('Text unavailable')
    expect(document.documentElement.lang).toBe('en')
    expect(window.localStorage.getItem('tasknexus.language')).toBeNull()
    expect(await storedForPush()).toBe('en')
  })

  it('turns the preview on from the address', async () => {
    window.localStorage.clear()
    window.history.replaceState(null, '', '/?i18nPreview=1')
    expect(await initLanguage()).toMatchObject({ language: 'en' })
  })

  it('opens in pt-BR and keeps the choice when the catalog fails', async () => {
    window.localStorage.setItem('tasknexus.language', 'fr')
    loadCatalog.mockRejectedValueOnce(new Error('chunk'))
    expect(await initLanguage()).toMatchObject({ language: 'fr', failed: true })
    expect(getLanguageBoot().failed).toBe(true)
    expect(getLanguage()).toBe('pt-BR')
    expect(document.documentElement.lang).toBe('pt-BR')
    expect(window.localStorage.getItem('tasknexus.language')).toBe('fr')
    expect(await storedForPush()).toBe('fr')
  })

  it('gives up after the limit and ignores a catalog that comes later', async () => {
    vi.useFakeTimers()
    let arrive
    loadCatalog.mockReturnValueOnce(new Promise((resolve) => { arrive = resolve }))
    const opening = initLanguage()
    await vi.advanceTimersByTimeAsync(LANGUAGE_TIMEOUT_MS)
    expect(await opening).toEqual({ language: 'en', failed: true, elapsedMs: LANGUAGE_TIMEOUT_MS })
    arrive({ common: { missingText: 'late' } })
    await vi.advanceTimersByTimeAsync(0)
    expect(getLanguage()).toBe('pt-BR')
    expect(t('common:missingText')).toBe('Texto indisponível')
  })

  it('goes back to pt-BR for the V2 without touching the choice', async () => {
    window.localStorage.setItem('tasknexus.language', 'en')
    await initLanguage()
    await resetLanguage()
    expect(getLanguage()).toBe('pt-BR')
    expect(document.documentElement.lang).toBe('pt-BR')
    expect(window.localStorage.getItem('tasknexus.language')).toBe('en')
    expect(put).toHaveBeenCalledTimes(1)
  })
})
