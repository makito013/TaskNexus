// Phase 7: the "‹" arrow of the chat header exists from 768 up only; the phone keeps its "Chats" button (no
// duplicated arrows). jsdom applies no CSS: what is proven is what the DOM carries and where the arrow leads.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, fireEvent, cleanup, within, act } from '@testing-library/react'
import { installDialogElementStub } from '../../../../test/dialogElementStub.js'
import { api } from '../../../../services/api.js'
import { chatApi } from '../../../../services/chatApi.js'
import { workspacesApi } from '../../../../services/workspacesApi.js'
import { IslandProvider } from '../../IslandContext.jsx'
import { INERT_SESSIONS, ProjectsSessionsContext } from '../../sessions/useProjectsSessions.js'
import ChatScreen from './ChatScreen.jsx'
import ChatSessionHost from './ChatSessionHost.jsx'
import { FakeWebSocket, frames, lastSocket, resetSockets } from './chatTestKit.js'

installDialogElementStub()

const PROJECT = 'Pessoal/tn-sandbox'
const KEY = `${PROJECT}::claude::k3x9q2`
const f = frames(KEY)
const META = {
  session_key: KEY, project_ref: PROJECT, agent_id: 'claude', display_name: 'Revisar o deploy', engine: 'chat', origin: 'v3',
  status: 'idle', live_status: 'idle', pending_permissions: 0, needs_attention: false, model: 'haiku', permission_mode: 'default',
  last_error: null, updated_at: Date.now() / 1000,
}
const REGISTRY = {
  seeded: null,
  workspaces: [{ id: 1, key: 'Pessoal', name: 'Meu workspace', origin: 'seed', archived: false, projects: [{ id: 1, key: PROJECT, name: 'tn-sandbox', origin: 'seed', archived: false, primary_locked: false, folders: [] }] }],
}

function installMatchMedia(width) {
  window.matchMedia = vi.fn((query) => {
    const max = /max-width:\s*(\d+)px/.exec(query)
    return { media: query, matches: Boolean(max) && width <= Number(max[1]), addEventListener: () => {}, removeEventListener: () => {}, addListener: () => {}, removeListener: () => {} }
  })
}

let originalMatchMedia
beforeEach(() => {
  originalMatchMedia = window.matchMedia
  resetSockets()
  vi.stubGlobal('WebSocket', FakeWebSocket)
  vi.spyOn(api, 'fetchAgents').mockResolvedValue([{ id: 'claude', nome: 'Claude', ia: 'claude' }])
  vi.spyOn(api, 'fetchPersistedSessions').mockResolvedValue({})
  vi.spyOn(workspacesApi, 'fetchWorkspaces').mockResolvedValue(REGISTRY)
  vi.spyOn(chatApi, 'openSession').mockResolvedValue({ status: 'idle' })
})
afterEach(() => {
  cleanup()
  if (originalMatchMedia) window.matchMedia = originalMatchMedia
  else delete window.matchMedia
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

async function renderScreen({ width, backTo }) {
  installMatchMedia(width)
  const spies = { goTo: vi.fn(), openChat: vi.fn(), registerCreated: vi.fn(), refresh: vi.fn(), setFocusedKey: vi.fn() }
  const value = { ...INERT_SESSIONS, chats: [META], graceKeys: [], loaded: true, liveAvailable: true, ...spies }
  render(
    <IslandProvider value={() => {}}>
      <ProjectsSessionsContext.Provider value={value}>
        <ChatSessionHost activeKey={KEY}>
          <ChatScreen sessionKey={KEY} backTo={backTo} />
        </ChatSessionHost>
      </ProjectsSessionsContext.Provider>
    </IslandProvider>,
  )
  await act(async () => {})
  act(() => lastSocket().open())
  act(() => lastSocket().receive(f('replay.complete', null, { last_seq: 0 })))
  return spies
}

const header = () => screen.getByRole('heading', { level: 1 }).closest('header')

describe('the back arrow of the chat header', () => {
  it.each([768, 1024, 1440])('at %ipx it is the first control of the header and goes to the given screen', async (width) => {
    const { goTo } = await renderScreen({ width, backTo: '/projects/chats?q=a' })
    const button = within(header()).getByRole('button', { name: 'Voltar para Todos os chats' })
    expect(header().querySelector('.v3-chat-header__top').firstElementChild).toBe(button)
    expect(button.getAttribute('title')).toBe('Voltar para Todos os chats')
    fireEvent.click(button)
    expect(goTo).toHaveBeenCalledWith('/projects/chats?q=a')
  })

  it('without a known screen it names the workspace of the chat and leads to it', async () => {
    const { goTo } = await renderScreen({ width: 1024, backTo: null })
    fireEvent.click(await within(header()).findByRole('button', { name: 'Voltar para Meu workspace' }))
    expect(goTo).toHaveBeenCalledWith('/projects/w/Pessoal')
  })

  it('the edge is 768: 767px has no arrow (the phone "Chats" button instead), 768px has the arrow', async () => {
    await renderScreen({ width: 767, backTo: '/projects/chats' })
    expect(document.querySelector('.v3-chat-back-arrow')).toBeNull()
    expect(within(header()).getAllByRole('button', { name: 'Voltar para a lista de chats' })).toHaveLength(1)
    cleanup()
    resetSockets()
    await renderScreen({ width: 768, backTo: '/projects/chats' })
    expect(document.querySelectorAll('.v3-chat-back-arrow')).toHaveLength(1)
    expect(within(header()).queryByRole('button', { name: 'Voltar para a lista de chats' })).toBeNull()
  })

  it('on a phone there is no arrow: only the "Chats" button that goes back to the list', async () => {
    await renderScreen({ width: 400, backTo: '/projects/chats' })
    expect(within(header()).queryByRole('button', { name: /^Voltar para (?!a lista de chats)/ })).toBeNull()
    expect(within(header()).getAllByRole('button', { name: 'Voltar para a lista de chats' })).toHaveLength(1)
  })
})
