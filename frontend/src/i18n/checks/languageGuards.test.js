// The suite of the app is written in pt-BR and jsdom answers en-US: these two guards keep it that way.
import { afterEach, expect, it, vi } from 'vitest'
import { browserLanguageRead } from './rules.js'
import { problemsIn, productionSources } from './sources.js'

vi.mock('../languages.js', async (importOriginal) => {
  const original = await importOriginal()
  return { ...original, AVAILABLE_LANGUAGES: original.LANGUAGES.map(({ code }) => code) }
})

afterEach(() => window.localStorage.clear())

it('importing i18n gives pt-BR, with the browser in English, every language released and another one chosen', async () => {
  window.localStorage.setItem('tasknexus.language', 'fr')
  expect(navigator.languages[0]).toBe('en-US')
  const { getLanguage } = await import('../index.js')
  const { resolveLanguage } = await import('../languagePreference.js')
  expect(resolveLanguage()).toBe('fr')
  expect(getLanguage()).toBe('pt-BR')
})

it('only languagePreference.js reads the language of the browser', () => {
  const sources = productionSources().filter(({ file, source }) => file !== 'i18n/languagePreference.js' && source.includes('navigator'))
  expect(problemsIn(sources, browserLanguageRead)).toEqual([])
})

it.each(['navigator.language', 'window.navigator?.languages', "navigator['language']"])('would flag %s', (source) => {
  expect(browserLanguageRead(source)).toHaveLength(1)
})
