import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, cleanup, act } from '@testing-library/react'
import { installDialogElementStub } from '../../../../test/dialogElementStub.js'
import { api } from '../../../../services/api.js'
import { chatApi } from '../../../../services/chatApi.js'
import { workspacesApi } from '../../../../services/workspacesApi.js'
import { IslandProvider } from '../../IslandContext.jsx'
import { INERT_SESSIONS, ProjectsSessionsContext } from '../../sessions/useProjectsSessions.js'
import ChatScreen from './ChatScreen.jsx'
import ChatSessionHost from './ChatSessionHost.jsx'
import { FakeWebSocket, frames, lastSocket, resetSockets } from './chatTestKit.js'

// Card 415: an automation chat leaves the chat list when its run ends, but "Abrir chat" of the run still opens it
// by its key, so the screen gets a key that is NOT in `chats` (no chat row).
vi.mock('shiki', () => ({ codeToTokens: vi.fn(async () => ({ tokens: [] })) }))

vi.mock('@xterm/xterm', () => ({
  Terminal: class {
    constructor(options) {
      this.options = { ...options }
      this.cols = 80
      this.rows = 24
      this.textarea = document.createElement('textarea')
      this.write = vi.fn()
      this.dispose = vi.fn()
      this.focus = vi.fn()
    }
    loadAddon() {}
    open(element) { if (element) element.appendChild(this.textarea) }
    onData() { return { dispose() {} } }
    onResize() { return { dispose() {} } }
    attachCustomKeyEventHandler() {}
  },
}))
vi.mock('@xterm/addon-fit', () => ({ FitAddon: class { fit() {} } }))
vi.mock('@xterm/addon-webgl', () => ({ WebglAddon: class { dispose() {} } }))
vi.mock('@xterm/addon-web-links', () => ({ WebLinksAddon: class {} }))

installDialogElementStub()

const PROJECT = 'Pessoal/tn-sandbox'
const HIDDEN_KEY = `${PROJECT}::claude::h1dd3n`
const LISTED_KEY = `${PROJECT}::claude::k3x9q2`
const f = frames(HIDDEN_KEY)
const LISTED_CHAT = {
  session_key: LISTED_KEY, project_ref: PROJECT, agent_id: 'claude', display_name: 'Revisar o deploy', engine: 'chat',
  origin: 'v3', status: 'idle', live_status: 'idle', pending_permissions: 0, needs_attention: false, model: 'haiku',
  permission_mode: 'default', last_error: null, updated_at: Date.now() / 1000,
}
const NOT_FOUND = 'Não encontramos esta conversa.'

beforeEach(() => {
  resetSockets()
  vi.stubGlobal('WebSocket', FakeWebSocket)
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  vi.spyOn(api, 'fetchAgents').mockResolvedValue([{ id: 'claude', nome: 'Claude', ia: 'claude' }])
  vi.spyOn(api, 'fetchPersistedSessions').mockResolvedValue({})
  vi.spyOn(workspacesApi, 'fetchWorkspaces').mockResolvedValue({ seeded: null, workspaces: [] })
  vi.spyOn(chatApi, 'fetchSessionCommands').mockResolvedValue([])
})

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

async function renderHiddenChat(overrides = {}) {
  const value = {
    ...INERT_SESSIONS, chats: [LISTED_CHAT], liveByKey: {}, graceKeys: [], loaded: true, liveAvailable: true,
    goTo: vi.fn(), openChat: vi.fn(), registerCreated: vi.fn(), refresh: vi.fn(), setFocusedKey: vi.fn(),
    ...overrides,
  }
  render(
    <IslandProvider value={() => {}}>
      <ProjectsSessionsContext.Provider value={value}>
        <ChatSessionHost activeKey={HIDDEN_KEY}>
          <ChatScreen sessionKey={HIDDEN_KEY} />
        </ChatSessionHost>
      </ProjectsSessionsContext.Provider>
    </IslandProvider>,
  )
  await act(async () => {})
}

describe('ChatScreen with an automation chat hidden from the list', () => {
  it('opens the chat by its key and shows the conversation', async () => {
    await renderHiddenChat()
    expect(decodeURIComponent(lastSocket().url)).toContain(HIDDEN_KEY)
    await act(async () => {
      lastSocket().open()
      lastSocket().receive(f('message.user', 1, { client_msg_id: 'c1', text: 'Rodar a checagem', origin: 'ui' }))
      lastSocket().receive(f('message.assistant', 2, { message_id: 'm1', blocks: [{ type: 'text', text: 'Checagem concluída.' }] }))
      lastSocket().receive(f('replay.complete', null, { last_seq: 2 }))
    })
    expect(screen.getByRole('heading', { level: 1, name: 'Rodar a checagem' })).toBeTruthy()
    expect(screen.getByText('Checagem concluída.')).toBeTruthy()
    expect(screen.getByRole('combobox', { name: 'Mensagem para o agente' }).getAttribute('aria-disabled')).toBeNull()
    expect(screen.queryByText('Abrindo a conversa…')).toBeNull()
    expect(screen.queryByText(NOT_FOUND)).toBeNull()
  })

  it('says the conversation was not found when the socket refuses the same key', async () => {
    await renderHiddenChat()
    await act(async () => { lastSocket().drop(4404) })
    expect(screen.getByRole('heading', { level: 1, name: NOT_FOUND })).toBeTruthy()
  })

  // Card 413: the automation names its chat, and hiding it must not lose the name.
  it('titles a hidden chat with its name, not with the first message', async () => {
    await renderHiddenChat({ hiddenChats: [{ ...LISTED_CHAT, session_key: HIDDEN_KEY, display_name: 'Nightly check 3', origin: 'automation' }] })
    await act(async () => {
      lastSocket().open()
      lastSocket().receive(f('message.user', 1, { client_msg_id: 'c1', text: 'Rodar a checagem', origin: 'ui' }))
      lastSocket().receive(f('replay.complete', null, { last_seq: 1 }))
    })
    expect(screen.getByRole('heading', { level: 1, name: 'Nightly check 3' })).toBeTruthy()
  })

  // Card 413: the hidden row says the conversation lives in the terminal, so the chat composer must not be offered.
  it('opens a hidden chat that is in the terminal in the terminal view', async () => {
    await renderHiddenChat({ hiddenChats: [{ ...LISTED_CHAT, session_key: HIDDEN_KEY, engine: 'pty', origin: 'automation' }] })
    await vi.waitFor(() => expect(FakeWebSocket.instances.filter((socket) => socket.url.includes('/ws/pty/'))).toHaveLength(1))
    expect(screen.queryByRole('combobox', { name: 'Mensagem para o agente' })).toBeNull()
    expect(screen.getByRole('heading', { level: 1, name: LISTED_CHAT.display_name })).toBeTruthy()
  })
})
