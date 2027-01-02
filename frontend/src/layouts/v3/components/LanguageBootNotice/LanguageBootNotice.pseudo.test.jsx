import { findUnmarkedTexts } from '../../../../test/pseudoLanguage.js'
import { render } from '@testing-library/react'
import { expect, it } from 'vitest'
import ToastHost from '../Toast/ToastHost.jsx'
import LanguageBootNotice from './LanguageBootNotice.jsx'

it('has every text in the catalog', () => {
  render(<ToastHost><LanguageBootNotice language="fr" /></ToastHost>)
  expect(document.querySelector('.v3-toast')).toBeTruthy()
  // The close button belongs to the toast, not extracted yet.
  expect(findUnmarkedTexts(document.body, { allow: ['Dispensar aviso'] })).toEqual([])
})
