import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  allowedLanguages, applyPreviewFromAddress, detectLanguage, readLanguagePreference, rememberLanguageForPush, resolveLanguage,
  writeLanguagePreference,
} from './languagePreference.js'

const speak = (...languages) => vi.spyOn(navigator, 'languages', 'get').mockReturnValue(languages)

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  window.localStorage.clear()
})

describe('detectLanguage', () => {
  it.each([
    ['pt', 'pt-BR'], ['pt-BR', 'pt-BR'], ['PT_br', 'pt-BR'], ['pt-Latn-BR', 'pt-BR'],
    ['pt-PT', 'pt-PT'], ['pt-AO', 'pt-PT'], ['pt-MZ', 'pt-PT'],
    ['en', 'en'], ['en-GB', 'en'], ['es-MX', 'es'], ['fr-CA', 'fr'], ['it-CH', 'it'],
    ['zh', 'zh-CN'], ['zh-CN', 'zh-CN'], ['zh-Hans-SG', 'zh-CN'], ['zh-TW', 'zh-CN'], ['zh-Hant-HK', 'zh-CN'],
    ['de', null], ['eng', null], ['est', null], ['', null], [undefined, null],
  ])('maps %s to %s', (tag, language) => expect(detectLanguage([tag])).toBe(language))

  it('takes the first supported language of the list', () => {
    expect(detectLanguage(['de-DE', 'de', 'en-US'])).toBe('en')
    expect(detectLanguage(['de', 'pt-BR'])).toBe('pt-BR')
    expect(detectLanguage(['ja'])).toBeNull()
    expect(detectLanguage([])).toBeNull()
    expect(detectLanguage(undefined)).toBeNull()
  })
})

describe('resolveLanguage', () => {
  it('stays in pt-BR while the languages are hidden, without looking at the browser', () => {
    const languages = speak('en-US')
    writeLanguagePreference('en')
    expect(resolveLanguage()).toBe('pt-BR')
    expect(languages).not.toHaveBeenCalled()
  })

  it('follows the choice, then the browser, then English', () => {
    applyPreviewFromAddress('?i18nPreview=1')
    speak('fr-FR')
    expect(resolveLanguage()).toBe('fr')
    expect(readLanguagePreference()).toBeNull()
    writeLanguagePreference('it')
    expect(resolveLanguage()).toBe('it')
    writeLanguagePreference('klingon')
    expect(resolveLanguage()).toBe('fr')
    speak('de')
    expect(resolveLanguage()).toBe('en')
  })

  it('uses navigator.language when the list is empty', () => {
    applyPreviewFromAddress('?i18nPreview=1')
    speak()
    vi.spyOn(navigator, 'language', 'get').mockReturnValue('es-AR')
    expect(resolveLanguage()).toBe('es')
  })

  it('survives a blocked storage', () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new Error('blocked') })
    expect(resolveLanguage()).toBe('pt-BR')
    expect(readLanguagePreference()).toBeNull()
  })
})

describe('preview', () => {
  it('is turned on and off by the address', () => {
    applyPreviewFromAddress('?i18nPreview=1&x=2')
    expect(allowedLanguages()).toEqual(['pt-BR', 'pt-PT', 'en', 'es', 'fr', 'it', 'zh-CN', 'en-XA'])
    applyPreviewFromAddress('?x=2')
    expect(allowedLanguages()).toHaveLength(8)
    applyPreviewFromAddress('?i18nPreview=0')
    expect(allowedLanguages()).toEqual(['pt-BR'])
  })
})

describe('rememberLanguageForPush', () => {
  it('does nothing without the Cache API', async () => {
    expect(typeof caches).toBe('undefined')
    await expect(rememberLanguageForPush('fr')).resolves.toBeUndefined()
  })

  it('stores the language and never rejects', async () => {
    const put = vi.fn()
    vi.stubGlobal('caches', { open: vi.fn().mockResolvedValue({ put }) })
    await rememberLanguageForPush('fr')
    expect(put.mock.calls[0][0]).toBe('/__language')
    expect(await put.mock.calls[0][1].text()).toBe('fr')

    vi.spyOn(console, 'warn').mockImplementation(() => {})
    vi.stubGlobal('caches', { open: vi.fn().mockRejectedValue(new Error('denied')) })
    await expect(rememberLanguageForPush('fr')).resolves.toBeUndefined()
  })
})
