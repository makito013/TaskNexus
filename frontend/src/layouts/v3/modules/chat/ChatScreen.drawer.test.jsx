// The list of chats as a drawer on a tablet (768-1279 px): out of the grid, opened by the "Chats" button of the
// header, and never a reason to refit the terminal. jsdom has no layout, so the widths come from a matchMedia
// that follows a number the test can change (a device that rotates).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { installDialogElementStub } from '../../../../test/dialogElementStub.js'
import { api } from '../../../../services/api.js'
import { chatApi } from '../../../../services/chatApi.js'
import { workspacesApi } from '../../../../services/workspacesApi.js'
import { IslandProvider } from '../../IslandContext.jsx'
import { INERT_SESSIONS, ProjectsSessionsContext } from '../../sessions/useProjectsSessions.js'
import ChatScreen from './ChatScreen.jsx'
import ChatSessionHost from './ChatSessionHost.jsx'
import { FakeWebSocket, frames, lastSocket, resetSockets } from './chatTestKit.js'

const fit = vi.hoisted(() => vi.fn())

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
vi.mock('@xterm/addon-fit', () => ({ FitAddon: class { fit() { fit() } } }))
vi.mock('@xterm/addon-webgl', () => ({ WebglAddon: class { dispose() {} } }))
vi.mock('@xterm/addon-web-links', () => ({ WebLinksAddon: class {} }))
installDialogElementStub()

const PROJECT = 'Pessoal/tn-sandbox'
const KEY = `${PROJECT}::claude::k3x9q2`
const OTHER = `${PROJECT}::claude::zz9999`
const CODEX_KEY = `${PROJECT}::codex::ab12cd`
const f = frames(KEY)
const META = {
  session_key: KEY, project_ref: PROJECT, agent_id: 'claude', display_name: 'Revisar o deploy', engine: 'chat',
  origin: 'v3', status: 'idle', live_status: 'idle', pending_permissions: 0, needs_attention: false, model: 'haiku',
  permission_mode: 'default', last_error: null, updated_at: Date.now() / 1000,
}
const META_OTHER = { ...META, session_key: OTHER, display_name: 'Outro chat' }
const AGENTS = [
  { id: 'claude', nome: 'Claude', ia: 'claude' },
  { id: 'codex', nome: 'Codex', ia: 'codex' },
]

// A matchMedia that understands min-width and max-width and follows a width the test can change.
function installMatchMedia(width) {
  const original = window.matchMedia
  const lists = []
  let current = width
  const evaluate = (query) => {
    const min = /min-width:\s*(\d+(?:\.\d+)?)px/.exec(query)
    const max = /max-width:\s*(\d+(?:\.\d+)?)px/.exec(query)
    return (!min || current >= Number(min[1])) && (!max || current <= Number(max[1]))
  }
  window.matchMedia = vi.fn((query) => {
    const listeners = new Set()
    const list = {
      media: query,
      get matches() {
        return evaluate(query)
      },
      addEventListener: (_type, listener) => listeners.add(listener),
      removeEventListener: (_type, listener) => listeners.delete(listener),
      addListener: (listener) => listeners.add(listener),
      removeListener: (listener) => listeners.delete(listener),
      listeners,
    }
    lists.push(list)
    return list
  })
  return {
    resize(next) {
      current = next
      act(() => {
        for (const list of lists) for (const listener of list.listeners) listener({ matches: evaluate(list.media), media: list.media })
      })
    },
    restore() {
      if (original) window.matchMedia = original
      else delete window.matchMedia
    },
  }
}

let media
beforeEach(() => {
  resetSockets()
  fit.mockClear()
  vi.stubGlobal('WebSocket', FakeWebSocket)
  vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, status: 200, json: async () => ({ items: [] }) })))
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })
  vi.spyOn(api, 'fetchAgents').mockResolvedValue(AGENTS)
  vi.spyOn(api, 'fetchPersistedSessions').mockResolvedValue({})
  vi.spyOn(workspacesApi, 'fetchWorkspaces').mockResolvedValue({ seeded: null, workspaces: [] })
  vi.spyOn(chatApi, 'openSession').mockResolvedValue({ status: 'idle' })
  vi.spyOn(chatApi, 'fetchSessionCommands').mockResolvedValue([])
  vi.spyOn(chatApi, 'fetchModels').mockResolvedValue([])
})
afterEach(() => {
  cleanup()
  media?.restore()
  media = null
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

async function renderScreen({ width, key = KEY, chats = [META, META_OTHER] }) {
  media = installMatchMedia(width)
  const spies = { goTo: vi.fn(), openChat: vi.fn(), registerCreated: vi.fn(), refresh: vi.fn(), setFocusedKey: vi.fn() }
  const value = { ...INERT_SESSIONS, chats, graceKeys: [], loaded: true, liveAvailable: true, ...spies }
  const tree = (k) => (
    <IslandProvider value={() => {}}>
      <ProjectsSessionsContext.Provider value={value}>
        <ChatSessionHost activeKey={k}>
          <ChatScreen sessionKey={k} />
        </ChatSessionHost>
      </ProjectsSessionsContext.Provider>
    </IslandProvider>
  )
  const view = render(tree(key))
  await act(async () => {})
  if (key === KEY) {
    act(() => lastSocket().open())
    act(() => lastSocket().receive(f('replay.complete', null, { last_seq: 0 })))
  }
  return { ...view, ...spies, rerenderKey: (k) => view.rerender(tree(k)) }
}

const screenElement = () => document.querySelector('.v3-chat')
const header = () => document.querySelector('.v3-chat-header')
const chatsButton = () => within(header()).queryByRole('button', { name: 'Chats' })
const drawer = () => screen.queryByRole('dialog', { name: 'Chats' })

describe.each([768, 1024, 1279])('tablet (%i px): the list is a drawer', (width) => {
  it('takes the list out of the grid and shows the "Chats" button', async () => {
    await renderScreen({ width })
    expect(document.querySelectorAll('.v3-chat-list')).toHaveLength(0)
    expect(screenElement().hasAttribute('data-list-drawer')).toBe(true)
    expect(chatsButton()).toBeTruthy()
  })

  it('the button opens the drawer with the one list, and a choice closes it', async () => {
    const view = await renderScreen({ width })
    fireEvent.click(chatsButton())
    expect(drawer()).toBeTruthy()
    expect(document.querySelectorAll('.v3-chat-list')).toHaveLength(1)
    fireEvent.click(within(within(drawer()).getByRole('navigation', { name: 'Chats da pasta' })).getByRole('link', { name: /Outro chat/ }))
    expect(view.openChat).toHaveBeenCalledWith(OTHER)
    expect(drawer()).toBeNull()
    expect(document.querySelectorAll('.v3-chat-list')).toHaveLength(0)
    expect(document.activeElement).toBe(chatsButton())
  })

  it('Esc closes it and the focus goes back to the "Chats" button', async () => {
    await renderScreen({ width })
    chatsButton().focus()
    fireEvent.click(chatsButton())
    fireEvent.keyDown(within(drawer()).getByRole('navigation', { name: 'Chats da pasta' }), { key: 'Escape' })
    expect(drawer()).toBeNull()
    expect(document.activeElement).toBe(chatsButton())
  })

  it('a click outside the panel closes it and the focus goes back to the "Chats" button', async () => {
    await renderScreen({ width })
    fireEvent.click(chatsButton())
    fireEvent.mouseDown(drawer())
    fireEvent.click(drawer())
    expect(drawer()).toBeNull()
    expect(document.activeElement).toBe(chatsButton())
  })

  it('reopens CLOSED on the next chat', async () => {
    const view = await renderScreen({ width })
    fireEvent.click(chatsButton())
    expect(drawer()).toBeTruthy()
    view.rerenderKey(OTHER)
    await act(async () => {})
    expect(drawer()).toBeNull()
    expect(document.querySelectorAll('.v3-chat-list')).toHaveLength(0)
    expect(chatsButton()).toBeTruthy()
  })
})

describe('outside the tablet', () => {
  it('at 1280 the list stays in the grid and "Chats" shows and hides it, not a drawer', async () => {
    await renderScreen({ width: 1280 })
    expect(document.querySelectorAll('.v3-chat-list')).toHaveLength(1)
    expect(screenElement().hasAttribute('data-list-drawer')).toBe(false)
    expect(chatsButton().getAttribute('aria-expanded')).toBe('true')
    expect(chatsButton().hasAttribute('aria-haspopup')).toBe(false)
  })

  it('below 768 there is no "Chats" button: the phone keeps its list view', async () => {
    await renderScreen({ width: 767 })
    expect(screenElement().hasAttribute('data-list-drawer')).toBe(false)
    expect(chatsButton()).toBeNull()
    expect(document.querySelectorAll('.v3-chat-list')).toHaveLength(1)
  })

  it('a drawer left open when the window grows to the desktop closes, and the list is back in the grid', async () => {
    await renderScreen({ width: 1024 })
    fireEvent.click(chatsButton())
    expect(drawer()).toBeTruthy()
    media.resize(1440)
    expect(drawer()).toBeNull()
    expect(document.querySelectorAll('.v3-chat-list')).toHaveLength(1)
    expect(chatsButton().getAttribute('aria-expanded')).toBe('true')
  })

  it('a rotation from portrait to landscape inside the tablet keeps the drawer', async () => {
    await renderScreen({ width: 768 })
    fireEvent.click(chatsButton())
    media.resize(1024)
    expect(drawer()).toBeTruthy()
    expect(document.querySelectorAll('.v3-chat-list')).toHaveLength(1)
  })
})

describe('fractional widths (zoom, Windows scaling)', () => {
  it('767.5 px is a tablet for the screen: the drawer, the button and the attribute that the CSS keys on', async () => {
    await renderScreen({ width: 767.5 })
    expect(screenElement().hasAttribute('data-list-drawer')).toBe(true)
    expect(chatsButton()).toBeTruthy()
    expect(document.querySelectorAll('.v3-chat-list')).toHaveLength(0)
  })

  it('1279.5 px is not a tablet: the list stays in the grid and "Chats" is the toggle of the panel', async () => {
    await renderScreen({ width: 1279.5 })
    expect(screenElement().hasAttribute('data-list-drawer')).toBe(false)
    expect(chatsButton().getAttribute('aria-expanded')).toBe('true')
    expect(document.querySelectorAll('.v3-chat-list')).toHaveLength(1)
  })
})

describe('the transition skeleton of the screen', () => {
  it('carries the same data-list-drawer as the ready screen on a tablet (no one-frame layout jump)', async () => {
    media = installMatchMedia(1024)
    const value = { ...INERT_SESSIONS, chats: [], graceKeys: [], loaded: true, liveAvailable: true }
    render(
      <IslandProvider value={() => {}}>
        <ProjectsSessionsContext.Provider value={value}>
          <ChatScreen sessionKey={KEY} />
        </ProjectsSessionsContext.Provider>
      </IslandProvider>,
    )
    await act(async () => {})
    expect(screenElement().hasAttribute('data-list-drawer')).toBe(true)
  })

  it('does not carry it on a desktop or a phone', async () => {
    for (const width of [1440, 600]) {
      media = installMatchMedia(width)
      const value = { ...INERT_SESSIONS, chats: [], graceKeys: [], loaded: true, liveAvailable: true }
      const { unmount } = render(
        <IslandProvider value={() => {}}>
          <ProjectsSessionsContext.Provider value={value}>
            <ChatScreen sessionKey={KEY} />
          </ProjectsSessionsContext.Provider>
        </IslandProvider>,
      )
      await act(async () => {})
      expect(screenElement().hasAttribute('data-list-drawer')).toBe(false)
      unmount()
      media.restore()
    }
  })
})

describe('inside the drawer on a tablet', () => {
  it('the search box and the state chips work in the drawer', async () => {
    await renderScreen({ width: 820 })
    fireEvent.click(chatsButton())
    const inside = within(drawer())
    const box = inside.getByRole('searchbox')
    fireEvent.change(box, { target: { value: 'Outro' } })
    expect(inside.getByRole('searchbox').value).toBe('Outro')
    expect(inside.queryByRole('link', { name: /Outro chat/ })).toBeTruthy()
    fireEvent.change(box, { target: { value: '' } })
    const chips = inside.getAllByRole('button').filter((button) => button.hasAttribute('aria-pressed'))
    expect(chips.length).toBeGreaterThan(0)
    fireEvent.click(chips[chips.length - 1])
    expect(chips[chips.length - 1].getAttribute('aria-pressed')).toBe('true')
  })

  it('a drawer open while the window shrinks to the phone closes, with one list and no duplicate', async () => {
    await renderScreen({ width: 768 })
    fireEvent.click(chatsButton())
    expect(drawer()).toBeTruthy()
    media.resize(767)
    expect(drawer()).toBeNull()
    expect(screenElement().hasAttribute('data-list-drawer')).toBe(false)
    expect(document.querySelectorAll('.v3-chat-list')).toHaveLength(1)
    expect(chatsButton()).toBeNull()
  })

  it('crossing 767 -> 768 gives the drawer and the button, with the list still unique', async () => {
    await renderScreen({ width: 767 })
    expect(document.querySelectorAll('.v3-chat-list')).toHaveLength(1)
    media.resize(768)
    expect(document.querySelectorAll('.v3-chat-list')).toHaveLength(0)
    fireEvent.click(chatsButton())
    expect(document.querySelectorAll('.v3-chat-list')).toHaveLength(1)
    expect(drawer()).toBeTruthy()
  })
})

describe('the exit bar on a tablet', () => {
  it('its "Chats" button opens the drawer', async () => {
    // The bar shows in the states with no header; "the agent list failed" is the one a test can reach with no motor known.
    api.fetchAgents.mockRejectedValue(new Error('down'))
    await renderScreen({ width: 1024, key: CODEX_KEY, chats: [] })
    const bar = document.querySelector('.v3-chat-exit')
    expect(bar).toBeTruthy()
    fireEvent.click(within(bar).getByRole('button', { name: 'Chats' }))
    expect(drawer()).toBeTruthy()
  })
})

describe('"Sair do terminal" on a tablet without the viewer', () => {
  it('opens the drawer and moves the focus into it', async () => {
    await renderScreen({ width: 1024, key: CODEX_KEY, chats: [] })
    const exit = screen.getByRole('button', { name: 'Sair do terminal' })
    exit.focus()
    fireEvent.click(exit)
    await act(async () => {})
    expect(drawer()).toBeTruthy()
    expect(drawer().contains(document.activeElement)).toBe(true)
  })
})

describe('the terminal is not refitted by the drawer (CA24)', () => {
  it('opening and closing it makes no fit() call', async () => {
    await renderScreen({ width: 1024, key: CODEX_KEY, chats: [] })
    expect(screen.getByRole('group', { name: 'Terminal de Codex' })).toBeTruthy()
    const afterMount = fit.mock.calls.length
    // The baseline must be a real measurement: a screen that never fits would make "no new call" pass for nothing.
    expect(afterMount).toBeGreaterThan(0)
    fireEvent.click(chatsButton())
    expect(drawer()).toBeTruthy()
    await act(async () => {})
    fireEvent.keyDown(within(drawer()).getByRole('navigation', { name: /^Chats/ }), { key: 'Escape' })
    expect(drawer()).toBeNull()
    await act(async () => {})
    fireEvent.click(chatsButton())
    fireEvent.click(within(drawer()).getByRole('button', { name: 'Fechar' }))
    expect(drawer()).toBeNull()
    expect(fit.mock.calls.length).toBe(afterMount)
  })
})
