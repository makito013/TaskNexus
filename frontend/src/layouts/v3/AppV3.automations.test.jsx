import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, fireEvent, cleanup, waitFor } from '@testing-library/react'
import { api } from '../../services/api.js'
import { automationsApi } from '../../services/automationsApi.js'
import { workspacesApi } from '../../services/workspacesApi.js'
import AppV3 from './AppV3.jsx'
import { CAPABILITIES, automation } from './modules/automations/automationsFixtures.js'

function startAt(pathname) {
  window.history.replaceState({}, '', pathname)
}

describe('AppV3 with Automações', () => {
  beforeEach(() => {
    window.localStorage.clear()
    vi.spyOn(api, 'fetchGlobalTasks').mockResolvedValue([])
    vi.spyOn(api, 'fetchCards').mockResolvedValue([])
    vi.spyOn(api, 'fetchBoardColumns').mockResolvedValue([])
    vi.spyOn(api, 'fetchProjects').mockResolvedValue([])
    vi.spyOn(api, 'fetchAgents').mockResolvedValue([])
    vi.spyOn(api, 'fetchActiveSessions').mockResolvedValue({})
    vi.spyOn(api, 'fetchPersistedSessions').mockResolvedValue({})
    vi.spyOn(workspacesApi, 'fetchWorkspaces').mockResolvedValue({ seeded: null, workspaces: [] })
    vi.spyOn(automationsApi, 'fetchCapabilities').mockResolvedValue(CAPABILITIES)
    vi.spyOn(automationsApi, 'fetchAutomations').mockResolvedValue([automation()])
    vi.spyOn(automationsApi, 'fetchRuns').mockResolvedValue({ runs: [], next_before: null })
  })
  afterEach(() => {
    cleanup()
    vi.restoreAllMocks()
    window.localStorage.clear()
    startAt('/')
  })

  it('lists Automações in the rail with an icon and no pet, between Board and Artefatos', () => {
    startAt('/tasks')
    render(<AppV3 initialTheme="light" />)
    const button = screen.getByRole('button', { name: 'Automações' })
    expect(button.querySelector('svg')).toBeTruthy()
    expect(button.querySelector('[class*="v3-pet"]')).toBeNull()
    const labels = [...document.querySelectorAll('.v3-rail__item, nav button')].map((node) => node.getAttribute('aria-label')).filter(Boolean)
    expect(labels.indexOf('Automações')).toBeGreaterThan(labels.findIndex((label) => label?.startsWith('Board')))
    expect(labels.indexOf('Automações')).toBeLessThan(labels.findIndex((label) => label?.startsWith('Artefatos')))
  })

  it('opens the module on its route, speaks with the borrowed pet and walks the tabs and back', async () => {
    startAt('/tasks')
    render(<AppV3 initialTheme="light" />)
    fireEvent.click(screen.getByRole('button', { name: 'Automações' }))
    expect(window.location.pathname).toBe('/automations')
    expect(screen.getByRole('heading', { level: 1, name: 'Automações' })).toBeTruthy()
    expect(document.querySelector('.v3-island .v3-pet--kan, [aria-label="Equipe"] .v3-pet--kan')).toBeTruthy()
    await screen.findByText('Revisar card')

    fireEvent.click(screen.getByRole('tab', { name: 'Execuções' }))
    expect(window.location.pathname).toBe('/automations/runs')
    await screen.findByText('Nenhuma execução ainda.')

    window.history.back()
    await waitFor(() => expect(window.location.pathname).toBe('/automations'))
    await waitFor(() => expect(screen.getByRole('tab', { name: 'Automações' }).getAttribute('aria-selected')).toBe('true'))
  })

  it('opens the editor of a new automation from its route', async () => {
    startAt('/automations/new')
    render(<AppV3 initialTheme="light" />)
    await screen.findByRole('heading', { level: 1, name: 'Nova automação' })
  })

  it('sends an unknown path under /automations to the default module', () => {
    startAt('/automations/whatever')
    render(<AppV3 initialTheme="light" />)
    expect(window.location.pathname).toBe('/tasks')
  })
})
