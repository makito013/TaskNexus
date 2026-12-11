import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, fireEvent, cleanup } from '@testing-library/react'
import { api } from '../../../../services/api.js'
import { workspacesApi } from '../../../../services/workspacesApi.js'
import { installDialogElementStub } from '../../../../test/dialogElementStub.js'
import { IslandProvider } from '../../IslandContext.jsx'
import { INERT_SESSIONS, ProjectsSessionsContext } from '../../sessions/useProjectsSessions.js'
import ProjectsScreen from './ProjectsScreen.jsx'

installDialogElementStub()

// Phase F: the "Monitor" button of the header opens the monitor of the chosen project; in "Todos" there is no project
// to watch, so the button stays focusable but disabled, with the reason. A chat an automation opened carries the
// "Automação" badge in the list.
const folder = { id: 1, path: 'D:\\projetos\\Pessoal\\tn-sandbox', is_primary: true, position: 0, exists: true }
const REGISTRY = {
  seeded: null,
  workspaces: [{
    id: 1, key: 'Pessoal', name: 'Pessoal', origin: 'seed', archived: false,
    projects: [{ id: 1, key: 'Pessoal/tn-sandbox', name: 'tn-sandbox', origin: 'seed', archived: false, primary_locked: true, folders: [folder] }],
  }],
}
const SHELL_KEY = 'Pessoal/tn-sandbox::terminal::q1w2e3'

beforeEach(() => {
  vi.spyOn(workspacesApi, 'fetchWorkspaces').mockResolvedValue(REGISTRY)
  vi.spyOn(api, 'fetchAgents').mockResolvedValue([{ id: 'terminal', nome: 'Terminal', ia: 'terminal' }])
  vi.spyOn(api, 'fetchCards').mockResolvedValue([])
  vi.spyOn(api, 'fetchBoardColumns').mockResolvedValue([])
  vi.spyOn(api, 'fetchActiveSessions').mockResolvedValue({
    [SHELL_KEY]: { status: 'idle', connected: true, needs_attention: false, display_name: null },
  })
  vi.spyOn(api, 'fetchPersistedSessions').mockResolvedValue({ [SHELL_KEY]: { display_name: 'bash', needs_attention: false } })
})
afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

async function renderScreen(workspaceKey = '', chats = []) {
  const goTo = vi.fn()
  render(
    <ProjectsSessionsContext.Provider value={{ ...INERT_SESSIONS, goTo, chats }}>
      <IslandProvider value={() => {}}>
        <ProjectsScreen workspaceKey={workspaceKey} />
      </IslandProvider>
    </ProjectsSessionsContext.Provider>,
  )
  await screen.findByRole('button', { name: 'Gerenciar pastas' })
  return { goTo }
}

describe('Projetos: the "Monitor" button (phase F)', () => {
  it('inside a project it opens the monitor of that project', async () => {
    const { goTo } = await renderScreen('Pessoal')
    const button = screen.getByRole('button', { name: 'Monitor' })
    expect(button.getAttribute('aria-disabled')).toBeNull()
    fireEvent.click(button)
    expect(goTo).toHaveBeenCalledWith('/projects/monitor/Pessoal')
  })

  it('in "Todos" it is disabled, still focusable, and says why', async () => {
    const { goTo } = await renderScreen('')
    const button = screen.getByRole('button', { name: 'Monitor' })
    expect(button.getAttribute('aria-disabled')).toBe('true')
    expect(button.hasAttribute('disabled')).toBe(false)
    const hint = document.getElementById(button.getAttribute('aria-describedby'))
    expect(hint.textContent).toBe('Escolha um Projeto para abrir o monitor')
    fireEvent.click(button)
    expect(goTo).not.toHaveBeenCalled()
  })

  it('in "Sem projeto" it is disabled too', async () => {
    await renderScreen('__none')
    expect(screen.getByRole('button', { name: 'Monitor' }).getAttribute('aria-disabled')).toBe('true')
  })
})

describe('Projetos: a chat an automation opened (phase F)', () => {
  it('carries the "Automação" badge in the list; a manual one does not', async () => {
    await renderScreen('Pessoal', [{ session_key: SHELL_KEY, origin: 'automation' }])
    expect(screen.getByRole('link', { name: /bash, Automação,/ })).toBeTruthy()
    cleanup()
    await renderScreen('Pessoal', [{ session_key: SHELL_KEY, origin: 'chat' }])
    expect(screen.getByRole('link', { name: /bash/ }).getAttribute('aria-label')).not.toContain('Automação')
  })
})
