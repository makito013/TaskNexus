import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, fireEvent, cleanup } from '@testing-library/react'
import { api } from '../../services/api.js'
import { workspacesApi } from '../../services/workspacesApi.js'
import AppV3 from './AppV3.jsx'

function startAt(pathname) {
  window.history.replaceState({}, '', pathname)
}

const heading = () => screen.getByRole('heading', { level: 1, name: 'Configurações' })

describe('AppV3 with the settings screen', () => {
  beforeEach(() => {
    window.localStorage.clear()
    vi.spyOn(api, 'fetchGlobalTasks').mockResolvedValue([])
    vi.spyOn(api, 'fetchCards').mockResolvedValue([])
    vi.spyOn(api, 'fetchBoardColumns').mockResolvedValue([])
    vi.spyOn(api, 'fetchProjects').mockResolvedValue([])
    vi.spyOn(api, 'fetchAgents').mockResolvedValue([])
    vi.spyOn(api, 'fetchActiveSessions').mockResolvedValue({})
    vi.spyOn(api, 'fetchPersistedSessions').mockResolvedValue({})
    vi.spyOn(api, 'fetchNotificationSettings').mockResolvedValue({})
    vi.spyOn(workspacesApi, 'fetchWorkspaces').mockResolvedValue({ seeded: null, workspaces: [] })
  })
  afterEach(() => {
    cleanup()
    vi.restoreAllMocks()
    window.localStorage.clear()
    startAt('/')
  })

  it('opens /settings directly', () => {
    startAt('/settings')
    render(<AppV3 initialTheme="light" />)
    expect(window.location.pathname).toBe('/settings')
    expect(heading()).toBeTruthy()
  })

  it('opens from the rail', () => {
    startAt('/tasks')
    render(<AppV3 initialTheme="light" />)
    fireEvent.click(screen.getByRole('button', { name: 'Ajustes, configurações' }))
    expect(window.location.pathname).toBe('/settings')
    expect(heading()).toBeTruthy()
  })

  it('sends an unknown path under /settings to the default module', () => {
    startAt('/settings/whatever')
    render(<AppV3 initialTheme="light" />)
    expect(window.location.pathname).toBe('/tasks')
  })
})
