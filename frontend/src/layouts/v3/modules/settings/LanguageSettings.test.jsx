import { StrictMode } from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { loadCatalog } from '../../../../i18n/catalogs.js'
import { getLanguageBoot, installCatalog, resetLanguage, showLanguage } from '../../../../i18n/index.js'
import StatusAnnouncer from '../../components/StatusAnnouncer/StatusAnnouncer.jsx'
import GeneralSettings from './GeneralSettings.jsx'
import LanguageSettings, { CHANGED_STORAGE_KEY, LOADING_TEXT_DELAY_MS } from './LanguageSettings.jsx'

vi.mock('../../../../i18n/catalogs.js', async (importOriginal) => {
  const original = await importOriginal()
  return { ...original, loadCatalog: vi.fn(original.loadCatalog) }
})
vi.mock('../../../../i18n/index.js', async (importOriginal) => {
  const original = await importOriginal()
  return { ...original, getLanguageBoot: vi.fn(original.getLanguageBoot) }
})

const STORED = 'tasknexus.language'
const NAMES = ['Português (Brasil)', 'Português (Portugal)', 'English', 'Español', 'Français', 'Italiano', '中文（简体）']
const stored = () => window.localStorage.getItem(STORED)
const mark = () => window.sessionStorage.getItem(CHANGED_STORAGE_KEY)
const option = (name) => screen.getByRole('button', { name })
const pressed = () => screen.getAllByRole('button', { pressed: true }).map((node) => node.textContent)
const status = () => screen.getByRole('status').textContent
const click = (node) => act(async () => { fireEvent.click(node) })

// A catalog that arrives, or fails, when the test says so.
function heldCatalog() {
  let settle
  loadCatalog.mockReturnValueOnce(new Promise((resolve, reject) => { settle = { resolve, reject } }))
  return settle
}

let reload
const setup = () => render(<StrictMode><LanguageSettings reload={reload} /></StrictMode>)

beforeEach(() => {
  reload = vi.fn()
  window.localStorage.setItem('tasknexus.i18nPreview', '1')
  vi.spyOn(console, 'warn').mockImplementation(() => {})
})
afterEach(async () => {
  cleanup()
  await resetLanguage()
  vi.useRealTimers()
  vi.restoreAllMocks()
  loadCatalog.mockClear()
  window.localStorage.clear()
  window.sessionStorage.clear()
})

describe('what is offered', () => {
  it('is nothing until the languages are released', () => {
    window.localStorage.clear()
    render(<GeneralSettings theme="light" />)
    expect(screen.getByRole('group', { name: 'Tema' })).toBeTruthy()
    expect(screen.queryByRole('group', { name: 'Idioma' })).toBeNull()
  })

  it('is the seven languages with the preview on, each written in its own, with the one on the screen marked', () => {
    render(<GeneralSettings theme="light" />)
    const buttons = within(screen.getByRole('group', { name: 'Idioma' })).getAllByRole('button')
    expect(buttons.map((node) => node.textContent)).toEqual(NAMES)
    expect(buttons.map((node) => node.firstChild.lang)).toEqual(['pt-BR', 'pt-PT', 'en', 'es', 'fr', 'it', 'zh-CN'])
    expect(pressed()).toEqual(['Português (Brasil)'])
  })

  it('marks the language on the screen, not the stored one', () => {
    window.localStorage.setItem(STORED, 'fr')
    setup()
    expect(pressed()).toEqual(['Português (Brasil)'])
  })
})

describe('choosing a language', () => {
  it('stores it and reloads the page, which is told what changed', async () => {
    setup()
    await click(option('English'))
    // The real catalog, not awaited by the click.
    await waitFor(() => expect(reload).toHaveBeenCalledTimes(1))
    expect(stored()).toBe('en')
    expect(mark()).toBe('en')
  })

  it('goes back to Portuguese from another language', async () => {
    installCatalog('en', await loadCatalog('en'))
    await showLanguage('en')
    setup()
    expect(pressed()).toEqual(['English'])
    await click(option('Português (Brasil)'))
    expect(stored()).toBe('pt-BR')
    expect(reload).toHaveBeenCalledTimes(1)
  })

  it('moves through the list without changing anything', () => {
    setup()
    option('English').focus()
    fireEvent.keyDown(option('English'), { key: 'ArrowDown' })
    fireEvent.focus(option('Español'))
    expect(loadCatalog).not.toHaveBeenCalled()
    expect(stored()).toBeNull()
  })

  it('only says it is loading when it takes long, and the list stays usable', async () => {
    vi.useFakeTimers()
    heldCatalog()
    setup()
    await click(option('Français'))
    expect(screen.getByRole('group').getAttribute('aria-busy')).toBe('true')
    expect(option('English').disabled).toBe(false)
    expect(pressed()).toEqual(['Português (Brasil)'])
    expect(status()).toBe('')
    act(() => vi.advanceTimersByTime(LOADING_TEXT_DELAY_MS))
    expect(status()).toBe('Carregando Français…')
  })

  it('stores the language on the screen without reloading, and gives up the one that was loading', async () => {
    const french = heldCatalog()
    setup()
    await click(option('Français'))
    await click(option('Português (Brasil)'))
    await act(async () => french.resolve({}))
    expect(stored()).toBe('pt-BR')
    expect(reload).not.toHaveBeenCalled()
    expect(mark()).toBeNull()
    expect(screen.getByRole('group').getAttribute('aria-busy')).toBeNull()
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('lets the last of two choices win, and a late failure of the first says nothing', async () => {
    const french = heldCatalog()
    const english = heldCatalog()
    setup()
    await click(option('Français'))
    await click(option('English'))
    await act(async () => french.reject(new Error('chunk')))
    expect(screen.queryByRole('alert')).toBeNull()
    expect(screen.getByRole('group').getAttribute('aria-busy')).toBe('true')
    await act(async () => english.resolve({}))
    expect(stored()).toBe('en')
    expect(reload).toHaveBeenCalledTimes(1)
  })

  it('changes nothing when the person leaves the screen before the catalog arrives', async () => {
    const french = heldCatalog()
    const { unmount } = setup()
    await click(option('Français'))
    unmount()
    await act(async () => french.resolve({}))
    expect(stored()).toBeNull()
    expect(reload).not.toHaveBeenCalled()
  })
})

describe('when it does not work', () => {
  it('keeps the language, offers to try again, and then to reload without storing the choice', async () => {
    loadCatalog.mockRejectedValueOnce(new Error('chunk')).mockRejectedValueOnce(new Error('chunk'))
    setup()
    await click(option('Français'))
    expect(screen.getByRole('alert').textContent).toBe('Não foi possível carregar Français. A tela continua em Português (Brasil).')
    expect(screen.getByRole('alert').querySelector('[lang="fr"]').textContent).toBe('Français')
    expect(pressed()).toEqual(['Português (Brasil)'])

    await click(option('Tentar de novo'))
    expect(document.activeElement).toBe(option('Français'))
    expect(screen.queryByRole('button', { name: 'Tentar de novo' })).toBeNull()
    expect(reload).not.toHaveBeenCalled()
    await click(option('Recarregar'))
    expect(reload).toHaveBeenCalledTimes(1)
    expect(stored()).toBeNull()
    expect(mark()).toBeNull()
  })

  it('works on the second try', async () => {
    loadCatalog.mockRejectedValueOnce(new Error('chunk'))
    setup()
    await click(option('Français'))
    await click(option('Tentar de novo'))
    await waitFor(() => expect(reload).toHaveBeenCalledTimes(1))
    expect(stored()).toBe('fr')
  })

  it('does not reload when the browser refuses to store the choice, and says so', async () => {
    setup()
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('denied') })
    await click(option('English'))
    expect(screen.getByRole('alert').textContent).toBe('Este navegador não salvou a escolha. A tela continua em Português (Brasil).')
    expect(reload).not.toHaveBeenCalled()
  })

  it('shows, without saying it again, that the app could not open in the chosen language', async () => {
    window.localStorage.setItem(STORED, 'fr')
    getLanguageBoot.mockReturnValue({ language: 'fr', failed: true, elapsedMs: 0 })
    const { unmount } = setup()
    expect(screen.getByText(/Não foi possível carregar/)).toBeTruthy()
    expect(screen.queryByRole('alert')).toBeNull()
    await click(option('Português (Brasil)'))
    expect(screen.queryByText(/Não foi possível carregar/)).toBeNull()
    expect(stored()).toBe('pt-BR')
    // Settled: coming back to the screen does not bring it back.
    unmount()
    setup()
    expect(screen.queryByText(/Não foi possível carregar/)).toBeNull()
    getLanguageBoot.mockReset()
  })
})

describe('after the reload', () => {
  const open = () => render(<StrictMode><StatusAnnouncer><LanguageSettings reload={reload} /></StatusAnnouncer></StrictMode>)
  const announced = () => document.querySelector('.v3-status-announcer').textContent

  it('says the change in the new language and gives the focus back to the list, once', async () => {
    installCatalog('en', await loadCatalog('en'))
    await showLanguage('en')
    window.sessionStorage.setItem(CHANGED_STORAGE_KEY, 'en')
    const { unmount } = open()
    expect(document.activeElement).toBe(option('English'))
    await waitFor(() => expect(announced()).toBe('Language changed to English.'))
    expect(mark()).toBeNull()
    unmount()
    open()
    expect(document.activeElement).toBe(document.body)
  })

  it('says nothing when the new language did not load', async () => {
    window.sessionStorage.setItem(CHANGED_STORAGE_KEY, 'fr')
    open()
    await act(() => new Promise((resolve) => setTimeout(resolve, 20)))
    expect(announced()).toBe('')
    expect(document.activeElement).toBe(document.body)
    expect(mark()).toBeNull()
  })
})
