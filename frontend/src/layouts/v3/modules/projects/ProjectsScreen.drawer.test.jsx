// The chats column of a workspace on a tablet (768-1279 px): there is no fixed column there (CA19), the header has a
// "Chats" button instead, and it opens the very same column (WorkspaceChatColumn) in the side drawer. From 1280 px
// the column is fixed and there is no button; below 768 px there is neither.
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest'
import { act, render, screen, fireEvent, waitFor, within, cleanup } from '@testing-library/react'
import { api } from '../../../../services/api.js'
import { workspacesApi } from '../../../../services/workspacesApi.js'
import { installDialogElementStub } from '../../../../test/dialogElementStub.js'
import { IslandProvider } from '../../IslandContext.jsx'
import { ProjectsViewProvider } from '../../ProjectsViewContext.jsx'
import { INERT_SESSIONS, ProjectsSessionsContext } from '../../sessions/useProjectsSessions.js'
import ProjectsScreen from './ProjectsScreen.jsx'

installDialogElementStub()

const originalMatchMedia = window.matchMedia
// A matchMedia that understands min-width and max-width and keeps the change listeners, so a test can rotate the device.
let viewportWidth = 1024
const viewportListeners = new Set()
const matchesAt = (query) => {
  const min = /min-width:\s*(\d+(?:\.\d+)?)px/.exec(query)
  const max = /max-width:\s*(\d+(?:\.\d+)?)px/.exec(query)
  return (!min || viewportWidth >= Number(min[1])) && (!max || viewportWidth <= Number(max[1]))
}
function stubViewport(width) {
  viewportWidth = width
  viewportListeners.clear()
  window.matchMedia = (query) => ({
    get matches() { return matchesAt(query) },
    media: query,
    addEventListener: (type, handler) => { if (type === 'change') viewportListeners.add({ query, handler }) },
    removeEventListener: (type, handler) => { for (const entry of viewportListeners) if (entry.handler === handler) viewportListeners.delete(entry) },
  })
}
function resizeViewport(width) {
  viewportWidth = width
  act(() => { viewportListeners.forEach(({ query, handler }) => handler({ matches: matchesAt(query) })) })
}

beforeEach(() => stubViewport(1024))
afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  window.matchMedia = originalMatchMedia
})

const folder = (id, path) => ({ id, path, is_primary: true, position: 0, exists: true })
const project = (id, key, name) => ({ id, key, name, origin: 'seed', archived: false, primary_locked: true, folders: [folder(id, `D:\\p\\${key}`)] })
const REGISTRY = {
  seeded: null,
  workspaces: [
    { id: 1, key: 'Pessoal', name: 'Pessoal', origin: 'seed', archived: false, projects: [project(1, 'Pessoal/alfa', 'alfa'), project(2, 'Pessoal/beta', 'beta')] },
  ],
}
const PERSISTED = {
  'Pessoal/alfa::claude': { display_name: 'Pix pago', needs_attention: true },
  'Pessoal/beta::claude': { display_name: 'Beta antigo', needs_attention: false },
}

function mockData() {
  vi.spyOn(workspacesApi, 'fetchWorkspaces').mockResolvedValue(REGISTRY)
  vi.spyOn(api, 'fetchAgents').mockResolvedValue([{ id: 'claude', nome: 'Claude', ia: 'claude' }])
  vi.spyOn(api, 'fetchCards').mockResolvedValue([])
  vi.spyOn(api, 'fetchBoardColumns').mockResolvedValue([])
  vi.spyOn(api, 'fetchActiveSessions').mockResolvedValue({})
  vi.spyOn(api, 'fetchPersistedSessions').mockResolvedValue(PERSISTED)
}

// The column and the drawer button sit beside the Artefatos tab only (ADR-11): on the Chats tab the list is the column.
async function renderScreen(width = 1024, { persistedFails = false, tab = 'artifacts' } = {}) {
  stubViewport(width)
  mockData()
  if (persistedFails) api.fetchPersistedSessions.mockRejectedValue(new Error('down'))
  const sessions = { ...INERT_SESSIONS, chats: [], openChat: vi.fn(), goTo: vi.fn() }
  const utils = render(
    <IslandProvider value={() => {}}>
      <ProjectsSessionsContext.Provider value={sessions}>
        <ProjectsViewProvider>
          <ProjectsScreen workspaceKey="Pessoal" />
        </ProjectsViewProvider>
      </ProjectsSessionsContext.Provider>
    </IslandProvider>,
  )
  await waitFor(() => expect(screen.queryByText('Carregando projetos…')).toBeNull())
  if (tab === 'artifacts') fireEvent.click(screen.getByRole('tab', { name: 'Artefatos' }))
  return { ...utils, sessions }
}

const chatsButton = () => screen.queryByRole('button', { name: 'Chats' })
const drawer = () => screen.queryByRole('dialog', { name: 'Chats' })
const column = () => screen.queryByRole('navigation', { name: 'Chats de Pessoal' })

describe.each([768, 1024, 1279])('workspace on a tablet (%i px)', (width) => {
  it('has the "Chats" button in the header and no fixed column', async () => {
    await renderScreen(width)
    expect(chatsButton()).toBeTruthy()
    expect(chatsButton().closest('.v3-ws-header')).toBeTruthy()
    expect(column()).toBeNull()
    expect(document.querySelector('.v3-projects__body--column')).toBeNull()
  })

  it('the button opens the column in the drawer, and a chat opens with one click and closes the drawer', async () => {
    const { sessions } = await renderScreen(width)
    fireEvent.click(chatsButton())
    expect(drawer()).toBeTruthy()
    expect(within(drawer()).getByRole('navigation', { name: 'Chats de Pessoal' })).toBeTruthy()
    expect(document.querySelectorAll('.v3-wscol')).toHaveLength(1)
    fireEvent.click(within(drawer()).getByRole('link', { name: /Pix pago/ }))
    expect(sessions.openChat).toHaveBeenCalledWith('Pessoal/alfa::claude')
    expect(drawer()).toBeNull()
  })

  it('Esc closes it and the focus goes back to the "Chats" button', async () => {
    await renderScreen(width)
    chatsButton().focus()
    fireEvent.click(chatsButton())
    fireEvent.keyDown(within(drawer()).getByRole('navigation', { name: 'Chats de Pessoal' }), { key: 'Escape' })
    expect(drawer()).toBeNull()
    expect(document.activeElement).toBe(chatsButton())
  })

  it('a click outside the panel closes it', async () => {
    await renderScreen(width)
    fireEvent.click(chatsButton())
    fireEvent.mouseDown(drawer())
    fireEvent.click(drawer())
    expect(drawer()).toBeNull()
  })

  it('"← Todos" in the drawer goes to the Todos scope of Projetos', async () => {
    const { sessions } = await renderScreen(width)
    fireEvent.click(chatsButton())
    fireEvent.click(within(drawer()).getByRole('link', { name: /← Todos/ }))
    expect(sessions.goTo).toHaveBeenCalledWith('/projects')
    expect(drawer()).toBeNull()
  })

  it('opening and closing the drawer does not fetch the chats again (one source of data, no second poll)', async () => {
    await renderScreen(width)
    const persisted = vi.spyOn(api, 'fetchPersistedSessions')
    const active = vi.spyOn(api, 'fetchActiveSessions')
    persisted.mockClear()
    active.mockClear()
    fireEvent.click(chatsButton())
    expect(drawer()).toBeTruthy()
    fireEvent.click(within(drawer()).getByRole('button', { name: 'Fechar' }))
    expect(drawer()).toBeNull()
    expect(persisted).not.toHaveBeenCalled()
    expect(active).not.toHaveBeenCalled()
  })

  it('keeps the tabs working, and the column is not mounted while the drawer is closed', async () => {
    await renderScreen(width)
    expect(document.querySelectorAll('.v3-wscol')).toHaveLength(0)
    fireEvent.click(screen.getByRole('tab', { name: 'Artefatos' }))
    expect(screen.getByRole('tab', { name: 'Artefatos' }).getAttribute('aria-selected')).toBe('true')
    expect(chatsButton()).toBeTruthy()
  })
})

describe('workspace outside the tablet', () => {
  it('from 1280 px the column is fixed and there is no "Chats" button', async () => {
    await renderScreen(1280)
    expect(column()).toBeTruthy()
    expect(chatsButton()).toBeNull()
    expect(drawer()).toBeNull()
  })

  it('below 768 px there is neither the column nor the button', async () => {
    await renderScreen(767)
    expect(column()).toBeNull()
    expect(chatsButton()).toBeNull()
  })

  it('a drawer left open when the window grows to 1280 px closes, and the fixed column takes over', async () => {
    await renderScreen(1024)
    fireEvent.click(chatsButton())
    expect(drawer()).toBeTruthy()
    resizeViewport(1440)
    expect(drawer()).toBeNull()
    expect(chatsButton()).toBeNull()
    expect(document.querySelectorAll('.v3-wscol')).toHaveLength(1)
    expect(column().closest('dialog')).toBeNull()
  })

  it('on a fractional width between 1279 and 1280 the window is a tablet: the button, no gap without a column', async () => {
    await renderScreen(1279.5)
    expect(chatsButton()).toBeTruthy()
    expect(column()).toBeNull()
  })

  it('on a fractional width between 767 and 768 the window is a tablet, as it is for the chat screen', async () => {
    await renderScreen(767.5)
    expect(chatsButton()).toBeTruthy()
  })

  it('exactly one of the column and the button exists at every width of the sweep', async () => {
    for (const width of [767, 767.5, 768, 1279, 1279.5, 1279.99, 1280]) {
      const { unmount } = await renderScreen(width)
      const phone = width <= 767
      expect(Boolean(column()) !== Boolean(chatsButton())).toBe(!phone)
      unmount()
      cleanup()
    }
  })

  it('window shrinking to the phone with the drawer open closes it', async () => {
    await renderScreen(1024)
    fireEvent.click(chatsButton())
    resizeViewport(767)
    expect(drawer()).toBeNull()
    expect(chatsButton()).toBeNull()
    expect(column()).toBeNull()
  })

  it('the window growing from 767 to 768 gives the button, and the column is not duplicated', async () => {
    await renderScreen(767)
    expect(chatsButton()).toBeNull()
    resizeViewport(768)
    expect(chatsButton()).toBeTruthy()
    expect(document.querySelectorAll('.v3-wscol')).toHaveLength(0)
    fireEvent.click(chatsButton())
    expect(document.querySelectorAll('.v3-wscol')).toHaveLength(1)
  })

  it('"Novo chat" in the drawer closes the drawer before the dialog opens, so cancelling leaves no drawer behind', async () => {
    await renderScreen(1024)
    fireEvent.click(chatsButton())
    fireEvent.click(within(drawer()).getByRole('button', { name: 'Novo chat' }))
    expect(drawer()).toBeNull()
    const dialog = await screen.findByRole('dialog', { name: /Novo chat/ })
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancelar' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(document.querySelectorAll('.v3-wscol')).toHaveLength(0)
  })

  it('a failed read shows the retry inside the drawer, and "Tentar de novo" reads again', async () => {
    await renderScreen(1024, { persistedFails: true })
    fireEvent.click(chatsButton())
    const retry = within(drawer()).getByRole('button', { name: 'Tentar de novo' })
    const before = api.fetchPersistedSessions.mock.calls.length
    fireEvent.click(retry)
    await waitFor(() => expect(api.fetchPersistedSessions.mock.calls.length).toBeGreaterThan(before))
  })

  it('the search typed in the drawer is kept in the column when the window grows', async () => {
    await renderScreen(1024)
    fireEvent.click(chatsButton())
    fireEvent.change(within(drawer()).getByRole('searchbox', { name: 'Buscar chat' }), { target: { value: 'pix' } })
    resizeViewport(1440)
    expect(within(column()).getByRole('searchbox', { name: 'Buscar chat' }).value).toBe('pix')
  })
})
