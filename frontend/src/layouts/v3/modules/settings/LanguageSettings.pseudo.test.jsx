import { findUnmarkedTexts } from '../../../../test/pseudoLanguage.js'
import { act, fireEvent, render, screen } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import { LANGUAGES } from '../../../../i18n/languages.js'
import LanguageSettings from './LanguageSettings.jsx'

vi.mock('../../../../i18n/catalogs.js', async (importOriginal) => ({
  ...(await importOriginal()),
  loadCatalog: async () => { throw new Error('chunk') },
}))

it('has every text in the catalog, also when a language fails', async () => {
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  window.localStorage.setItem('tasknexus.i18nPreview', '1')
  render(<LanguageSettings reload={() => {}} />)
  const allow = LANGUAGES.map(({ name }) => name)
  for (let attempt = 0; attempt < 2; attempt += 1) {
    await act(async () => { fireEvent.click(screen.getByText('Français', { selector: '.v3-settings__language-name' })) })
    expect(screen.getByRole('alert')).toBeTruthy()
    expect(findUnmarkedTexts(document.body, { allow })).toEqual([])
  }
})
