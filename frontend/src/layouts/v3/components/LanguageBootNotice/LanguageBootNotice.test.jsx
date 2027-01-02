import { StrictMode } from 'react'
import { fireEvent, render, screen } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import ToastHost from '../Toast/ToastHost.jsx'
import LanguageBootNotice from './LanguageBootNotice.jsx'

it('says once, in Portuguese and in English, that the language did not load, and offers to try again', () => {
  const onRetry = vi.fn()
  render(<StrictMode><ToastHost><LanguageBootNotice language="fr" onRetry={onRetry} /></ToastHost></StrictMode>)
  const notice = screen.getByRole('alert')
  expect(notice.textContent).toContain('Não foi possível carregar Français. A tela abriu em português.')
  expect(notice.querySelector('[lang="en"]').textContent).toBe('Could not load Français. The app opened in Portuguese.')
  fireEvent.click(screen.getByRole('button', { name: 'Tentar de novo / Try again' }))
  expect(onRetry).toHaveBeenCalledTimes(1)
})
