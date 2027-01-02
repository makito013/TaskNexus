import { act } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { api } from '../../services/api.js'
import { getLanguageBoot } from '../../i18n/index.js'
import { APPEARANCE_TIMEOUT_MS, bootV3 } from './bootV3.jsx'

vi.mock('../../i18n/index.js', async (importOriginal) => ({ ...(await importOriginal()), getLanguageBoot: vi.fn() }))

beforeEach(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true
  document.body.innerHTML = '<div id="root"></div>'
  delete document.documentElement.dataset.layout
  window.localStorage.clear()
})
afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

it('waits for the appearance only what the catalog left of the limit', async () => {
  vi.useFakeTimers()
  getLanguageBoot.mockReturnValue({ language: 'en', failed: false, elapsedMs: APPEARANCE_TIMEOUT_MS - 500 })
  vi.spyOn(api, 'fetchAppearance').mockReturnValue(new Promise(() => {}))
  const booting = bootV3()
  await vi.advanceTimersByTimeAsync(499)
  expect(document.documentElement.dataset.layout).toBeUndefined()
  await vi.advanceTimersByTimeAsync(1)
  await act(async () => { await booting })
  expect(document.documentElement.dataset.layout).toBe('v3')
  expect(document.body.textContent).not.toContain('Could not load')
})

it('shows the notice when the catalog failed', async () => {
  getLanguageBoot.mockReturnValue({ language: 'es', failed: true, elapsedMs: 3000 })
  vi.spyOn(api, 'fetchAppearance').mockResolvedValue({ theme_mode: 'light' })
  await act(async () => { await bootV3() })
  expect(document.body.textContent).toContain('Não foi possível carregar Español.')
})
