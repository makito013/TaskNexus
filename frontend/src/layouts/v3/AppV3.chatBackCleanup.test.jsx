// The wait for the heading of the screen a chat was left for (up to a second) must end with the effect that
// started it: a pending wait must not focus the heading of a screen the user has already left. The helper is
// replaced by a spy here so the link between the effect and the helper's cleanup is what is proven.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, fireEvent, cleanup, within } from '@testing-library/react'
import { api } from '../../services/api.js'
import { chatApi } from '../../services/chatApi.js'
import { workspacesApi } from '../../services/workspacesApi.js'
import AppV3 from './AppV3.jsx'
import { focusScreenHeadingWhenReady } from './focusScreenHeading.js'

vi.mock('./focusScreenHeading.js', () => ({
  HEADING_WAIT_MS: 1000,
  focusScreenHeadingWhenReady: vi.fn(),
}))

class FakeWebSocket {
  constructor() {
    this.readyState = 0
  }

  send() {}

  close() {
    this.readyState = 3
  }
}

const PROJECT = 'Pessoal/tn-sandbox'
const KEY = `${PROJECT}::claude::k3x9q2`
const META = {
  session_key: KEY, project_ref: PROJECT, agent_id: 'claude', display_name: 'Revisar o deploy', engine: 'chat', origin: 'v3',
  status: 'idle', live_status: 'idle', pending_permissions: 0, needs_attention: false, model: 'haiku', permission_mode: 'default',
  last_error: null, updated_at: Date.now() / 1000,
}
const REGISTRY = {
  seeded: null,
  workspaces: [{
    id: 1, key: 'Pessoal', name: 'Pessoal', origin: 'seed', archived: false,
    projects: [{ id: 1, key: PROJECT, name: 'tn-sandbox', origin: 'seed', archived: false, primary_locked: true, folders: [] }],
  }],
}

beforeEach(() => {
  window.localStorage.clear()
  vi.stubGlobal('WebSocket', FakeWebSocket)
  vi.spyOn(api, 'fetchGlobalTasks').mockResolvedValue([])
  vi.spyOn(api, 'fetchCards').mockResolvedValue([])
  vi.spyOn(api, 'fetchBoardColumns').mockResolvedValue([])
  vi.spyOn(api, 'fetchProjects').mockResolvedValue([])
  vi.spyOn(api, 'fetchAgents').mockResolvedValue([{ id: 'claude', nome: 'Claude', ia: 'claude' }])
  vi.spyOn(api, 'fetchActiveSessions').mockResolvedValue({})
  vi.spyOn(api, 'fetchPersistedSessions').mockResolvedValue({})
  vi.spyOn(api, 'fetchNotificationSettings').mockResolvedValue({})
  vi.spyOn(workspacesApi, 'fetchWorkspaces').mockResolvedValue(REGISTRY)
  vi.spyOn(chatApi, 'listLiveSessions').mockResolvedValue({})
  vi.spyOn(chatApi, 'listSessions').mockResolvedValue([META])
  vi.spyOn(chatApi, 'health').mockResolvedValue({})
})

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  window.localStorage.clear()
  window.history.replaceState({}, '', '/')
  focusScreenHeadingWhenReady.mockReset()
})

describe('leaving a chat starts a wait for the heading that the effect owns', () => {
  it('the cleanup the helper returns runs when the app goes away, so a pending wait is cancelled', async () => {
    const stop = vi.fn()
    focusScreenHeadingWhenReady.mockReturnValue(stop)
    window.history.replaceState({}, '', `/projects/chat/${encodeURIComponent(KEY)}`)
    const view = render(<AppV3 initialTheme="light" />)
    const heading = await screen.findByRole('heading', { level: 1, name: 'Revisar o deploy' })
    const workspaceLink = await within(heading.closest('header')).findByRole('link', { name: 'Pessoal' })
    expect(focusScreenHeadingWhenReady).not.toHaveBeenCalled()

    fireEvent.click(workspaceLink)
    await screen.findByRole('heading', { level: 1, name: 'Pessoal' })
    expect(focusScreenHeadingWhenReady).toHaveBeenCalledTimes(1)
    expect(stop).not.toHaveBeenCalled()

    view.unmount()
    expect(stop).toHaveBeenCalledTimes(1)
  })
})
