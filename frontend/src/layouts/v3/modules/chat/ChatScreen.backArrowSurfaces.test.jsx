// Phase 7 (round 2): the "‹" arrow on the surfaces that have no regular chat header: the exit bar (agent list failed),
// the opening skeleton and the terminal header. Present from 768 up with the right label and destination, absent on
// the phone, and never next to a second "back" of the same meaning.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, fireEvent, cleanup, act } from '@testing-library/react'
import { installDialogElementStub } from '../../../../test/dialogElementStub.js'
import { api } from '../../../../services/api.js'
import { chatApi } from '../../../../services/chatApi.js'
import { workspacesApi } from '../../../../services/workspacesApi.js'
import { IslandProvider } from '../../IslandContext.jsx'
import { INERT_SESSIONS, ProjectsSessionsContext } from '../../sessions/useProjectsSessions.js'
import ChatScreen from './ChatScreen.jsx'
import ChatSessionHost from './ChatSessionHost.jsx'
import { FakeWebSocket, resetSockets } from './chatTestKit.js'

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
const CODEX_KEY = `${PROJECT}::codex::ab12cd`
const CLAUDE_KEY = `${PROJECT}::claude::k3x9q2`
const AGENTS = [
  { id: 'claude', nome: 'Claude', ia: 'claude' },
  { id: 'codex', nome: 'Codex', ia: 'codex' },
]
const BACK_TO = '/projects/chats?q=a'
const ARROW = 'Voltar para Todos os chats'
const LIST_BACK = 'Voltar para a lista de chats'

function installMatchMedia(width) {
  window.matchMedia = vi.fn((query) => {
    const max = /max-width:\s*(\d+)px/.exec(query)
    return { media: query, matches: Boolean(max) && width <= Number(max[1]), addEventListener: () => {}, removeEventListener: () => {}, addListener: () => {}, removeListener: () => {} }
  })
}

let originalMatchMedia
let originalFonts
beforeEach(() => {
  originalMatchMedia = window.matchMedia
  originalFonts = Object.getOwnPropertyDescriptor(document, 'fonts')
  Object.defineProperty(document, 'fonts', { configurable: true, value: { ready: Promise.resolve(), load: vi.fn(() => Promise.resolve([])) } })
  resetSockets()
  vi.stubGlobal('WebSocket', FakeWebSocket)
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })
  vi.spyOn(api, 'fetchAgents').mockResolvedValue(AGENTS)
  vi.spyOn(api, 'fetchPersistedSessions').mockResolvedValue({})
  vi.spyOn(workspacesApi, 'fetchWorkspaces').mockResolvedValue({ seeded: null, workspaces: [] })
  vi.spyOn(chatApi, 'fetchSessionCommands').mockResolvedValue([])
  vi.spyOn(chatApi, 'fetchModels').mockResolvedValue([])
  vi.spyOn(chatApi, 'fetchConnectors').mockResolvedValue({ agent_id: 'claude', allowlist: [], known: [], probed_at: 1 })
})
afterEach(() => {
  cleanup()
  if (originalMatchMedia) window.matchMedia = originalMatchMedia
  else delete window.matchMedia
  if (originalFonts) Object.defineProperty(document, 'fonts', originalFonts)
  else delete document.fonts
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

async function renderScreen({ width, key, withHost = true }) {
  installMatchMedia(width)
  const goTo = vi.fn()
  const value = { ...INERT_SESSIONS, chats: [], liveByKey: {}, graceKeys: [], loaded: true, liveAvailable: true, goTo, openChat: vi.fn(), registerCreated: vi.fn(), refresh: vi.fn(), setFocusedKey: vi.fn() }
  const screenNode = <ChatScreen sessionKey={key} backTo={BACK_TO} />
  render(
    <IslandProvider value={() => {}}>
      <ProjectsSessionsContext.Provider value={value}>
        {withHost ? <ChatSessionHost activeKey={key}>{screenNode}</ChatSessionHost> : screenNode}
      </ProjectsSessionsContext.Provider>
    </IslandProvider>,
  )
  await act(async () => {})
  return { goTo }
}

const arrows = () => document.querySelectorAll('.v3-chat-back-arrow')

describe('the back arrow on the opening skeleton (no session adopted yet)', () => {
  it.each([768, 1280])('at %ipx it leads to the screen the chat came from', async (width) => {
    const { goTo } = await renderScreen({ width, key: CLAUDE_KEY, withHost: false })
    expect(document.querySelector('.v3-chat-skeleton')).not.toBeNull()
    expect(arrows()).toHaveLength(1)
    const button = screen.getByRole('button', { name: ARROW })
    expect(button.getAttribute('title')).toBe(ARROW)
    fireEvent.click(button)
    expect(goTo).toHaveBeenCalledWith(BACK_TO)
  })

  it('on the phone there is no arrow', async () => {
    await renderScreen({ width: 400, key: CLAUDE_KEY, withHost: false })
    expect(arrows()).toHaveLength(0)
  })
})

describe('the back arrow on the exit bar (the agent list failed)', () => {
  beforeEach(() => {
    api.fetchAgents.mockRejectedValue(new Error('network down'))
  })

  it('at 1024px it is the only back control and leads to the screen the chat came from', async () => {
    const { goTo } = await renderScreen({ width: 1024, key: CODEX_KEY })
    await screen.findByText('Não conseguimos carregar a lista de agentes.')
    expect(arrows()).toHaveLength(1)
    expect(screen.queryByRole('button', { name: LIST_BACK })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: ARROW }))
    expect(goTo).toHaveBeenCalledWith(BACK_TO)
  })

  it('on the phone it keeps the "Chats" back button and has no arrow', async () => {
    await renderScreen({ width: 400, key: CODEX_KEY })
    await screen.findByText('Não conseguimos carregar a lista de agentes.')
    expect(arrows()).toHaveLength(0)
    expect(screen.getAllByRole('button', { name: LIST_BACK })).toHaveLength(1)
  })
})

describe('the back arrow on the terminal header', () => {
  it('at 1024px it is the first control, leads to the screen the chat came from and is not repeated', async () => {
    const { goTo } = await renderScreen({ width: 1024, key: CODEX_KEY })
    await screen.findByRole('group', { name: 'Terminal de Codex' })
    expect(arrows()).toHaveLength(1)
    const button = screen.getByRole('button', { name: ARROW })
    expect(button.getAttribute('title')).toBe(ARROW)
    expect(button.closest('header').querySelector('.v3-chat-header__top').firstElementChild).toBe(button)
    expect(screen.queryByRole('button', { name: LIST_BACK })).toBeNull()
    fireEvent.click(button)
    expect(goTo).toHaveBeenCalledWith(BACK_TO)
  })

  it('on the phone there is no arrow, only the "Chats" back button', async () => {
    await renderScreen({ width: 400, key: CODEX_KEY })
    await screen.findByRole('group', { name: 'Terminal de Codex' })
    expect(arrows()).toHaveLength(0)
    expect(screen.getAllByRole('button', { name: LIST_BACK })).toHaveLength(1)
  })
})
