import { findUnmarkedTexts } from '../../../../test/pseudoLanguage.js'
import { act, fireEvent, render, screen } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import { LANGUAGES } from '../../../../i18n/languages.js'
import { installDialogElementStub } from '../../../../test/dialogElementStub.js'
import LanguageSettings from './LanguageSettings.jsx'

installDialogElementStub()
vi.mock('../chat/ChatSessionHost.jsx', () => ({
  useChatSessionContext: () => ({ prepareReload: () => ({ draftsSaved: false, unsent: true }), cancelReload: () => {} }),
}))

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
  // "Recarregar" asks first. The "Fechar" of the dialog is not extracted yet.
  await act(async () => { fireEvent.click(document.querySelector('.v3-settings__language-problem button')) })
  expect(screen.getByRole('dialog')).toBeTruthy()
  expect(findUnmarkedTexts(document.body, { allow: [...allow, 'Fechar'] })).toEqual([])
})
