import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render } from '@testing-library/react'
import { changeLanguage, getLanguage, installCatalog, showLanguage, t, Trans } from './index.js'
import { AVAILABLE_LANGUAGES, BASE_LANGUAGE, LANGUAGES } from './languages.js'
import { loadCatalog } from './catalogs.js'

const SAMPLE = {
  waiting_zero: '{{count}} pendentes',
  waiting_one: '{{count}} pendente',
  waiting_other: '{{count}} pendentes',
  greeting: 'Oi, {{name}}',
  rich: 'Abrir <1>{{name}}</1> agora',
  onlyBase: 'Só em português',
}
installCatalog('pt-BR', { board: SAMPLE })

afterEach(async () => {
  cleanup()
  await showLanguage(BASE_LANGUAGE)
  window.localStorage.clear()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('i18n core', () => {
  it('is ready in pt-BR on import, whatever the browser speaks', () => {
    expect(navigator.languages[0]).toBe('en-US')
    expect(getLanguage()).toBe('pt-BR')
    expect(t('common:missingText')).toBe('Texto indisponível')
  })

  it.each([[0, '0 pendentes'], [1, '1 pendente'], [2, '2 pendentes'], [1_000_000, '1000000 pendentes']])(
    'picks the plural form of %i',
    (count, text) => expect(t('board:waiting', { count })).toBe(text),
  )

  it('leaves what the person wrote untouched', () => {
    for (const name of ['{{x}}', '$t(common:missingText)', '<b>a</b>', 'a & b']) {
      expect(t('board:greeting', { name })).toBe(`Oi, ${name}`)
    }
  })

  it('renders markup of the text, never markup of a value', () => {
    const name = '<1>x</1> <b>y</b> {{z}}'
    const { container } = render(<Trans i18nKey="board:rich" values={{ name }} components={{ 1: <strong /> }} />)
    expect(container.textContent).toBe(`Abrir ${name} agora`)
    expect(container.querySelectorAll('strong')).toHaveLength(1)
    expect(container.querySelector('b')).toBeNull()
  })

  it('never shows a key, an object or an unfilled variable', () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    expect(t('board:nope.title')).toBe('Texto indisponível')
    expect(t('nope:nope')).toBe('Texto indisponível')
    installCatalog('pt-BR', { board: { group: { inner: 'x' } } })
    expect(t('board:group')).toBe('Texto indisponível')
    expect(t('board:greeting')).toBe('Oi, —')
    expect(error).toHaveBeenCalled()
  })

  it.each([[undefined], [null], ['']])('never renders a blank for the key %j', (key) => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    expect(t(key)).toBe('Texto indisponível')
    const { container } = render(<Trans i18nKey={key} />)
    expect(container.textContent).toBe('Texto indisponível')
  })

  it('treats a null variable as a missing one, in t and in Trans', () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    installCatalog('pt-BR', { board: { farewell: 'Tchau, {{who}}', richFarewell: 'Tchau, <1>{{who}}</1>' } })
    expect(t('board:farewell', { who: null })).toBe('Tchau, —')
    const { container } = render(<Trans i18nKey="board:richFarewell" values={{ who: null }} components={{ 1: <strong /> }} />)
    expect(container.textContent).toBe('Tchau, —')
    expect(error).toHaveBeenCalled()
    expect(t('board:farewell', { who: 0 })).toBe('Tchau, 0')
    expect(t('board:farewell', { who: '' })).toBe('Tchau, ')
  })

  it('shows another language once its catalog is installed, falling back to pt-BR', async () => {
    installCatalog('en', await loadCatalog('en'))
    await showLanguage('en')
    expect(t('common:missingText')).toBe('Text unavailable')
    expect(t('board:onlyBase')).toBe('Só em português')
    expect(document.documentElement.lang).toBe('en')
  })
})

it('has one catalog per language, with the gaps filled', async () => {
  for (const { code } of LANGUAGES.filter((language) => language.code !== BASE_LANGUAGE)) {
    expect((await loadCatalog(code)).common.missingText).toBeTruthy()
  }
  expect((await loadCatalog('pt-PT')).common.missingText).toBe('Texto indisponível')
  expect((await loadCatalog('es')).common.missingText).toBe('Text unavailable')
})

describe('changeLanguage', () => {
  it('stores the choice and reloads', async () => {
    const reload = vi.fn()
    expect(await changeLanguage('en', { reload })).toEqual({ ok: true, reloading: true })
    expect(window.localStorage.getItem('tasknexus.language')).toBe('en')
    expect(reload).toHaveBeenCalledTimes(1)
  })

  it('goes back to pt-BR, which is embedded, from another language', async () => {
    installCatalog('en', await loadCatalog('en'))
    await showLanguage('en')
    const reload = vi.fn()
    expect(await changeLanguage('pt-BR', { reload })).toEqual({ ok: true, reloading: true })
    expect(window.localStorage.getItem('tasknexus.language')).toBe('pt-BR')
    expect(reload).toHaveBeenCalledTimes(1)
  })

  it('changes nothing when the catalog does not load', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const reload = vi.fn()
    expect(await changeLanguage('xx', { reload })).toEqual({ ok: false, reason: 'load_failed' })
    expect(window.localStorage.getItem('tasknexus.language')).toBeNull()
    expect(reload).not.toHaveBeenCalled()
  })

  it('stops when beforeReload says no, before storing', async () => {
    const reload = vi.fn()
    expect(await changeLanguage('en', { reload, beforeReload: async () => false })).toEqual({ ok: false, reason: 'cancelled' })
    expect(window.localStorage.getItem('tasknexus.language')).toBeNull()
    expect(reload).not.toHaveBeenCalled()
  })

  it('does not reload when the browser refuses the storage', async () => {
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('blocked') })
    const reload = vi.fn()
    expect(await changeLanguage('en', { reload })).toEqual({ ok: false, reason: 'not_saved' })
    expect(reload).not.toHaveBeenCalled()
  })

  it('does not wait for a slow cache: the page reloads in the choice it stored', async () => {
    vi.stubGlobal('caches', { open: async () => ({ put: () => new Promise(() => {}) }) })
    const reload = vi.fn()
    expect(await changeLanguage('en', { reload })).toEqual({ ok: true, reloading: true })
    expect(reload).toHaveBeenCalledTimes(1)
  })

  it('leaves nothing to come back to when the choice that replaces another one fails', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    vi.stubGlobal('caches', { open: () => new Promise(() => {}) })
    const reload = vi.fn()
    const first = changeLanguage('en', { reload })
    const second = changeLanguage('xx', { reload })
    expect(await first).toEqual({ ok: false, reason: 'superseded' })
    expect(await second).toEqual({ ok: false, reason: 'load_failed' })
    expect(window.localStorage.getItem('tasknexus.language')).toBeNull()
    expect(reload).not.toHaveBeenCalled()
  })

  it('lets the last choice win; the current language stores and cancels the load in progress', async () => {
    const reload = vi.fn()
    const first = changeLanguage('en', { reload })
    const second = changeLanguage('pt-BR', { reload })
    expect(await first).toEqual({ ok: false, reason: 'superseded' })
    expect(await second).toEqual({ ok: true, reloading: false })
    expect(window.localStorage.getItem('tasknexus.language')).toBe('pt-BR')
    expect(reload).not.toHaveBeenCalled()
  })
})

it('offers only pt-BR until the release', () => {
  expect(AVAILABLE_LANGUAGES).toEqual(['pt-BR'])
})
