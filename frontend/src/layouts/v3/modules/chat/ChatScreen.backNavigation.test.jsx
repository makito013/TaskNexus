// Phase 1 of the chat controls: the way out of a chat. The path "Workspaces / <workspace> / <chat>" in the header,
// the exit bar of the states with no header, the phone's "Chats" and "Voltar para <workspace>", and the single
// read of the workspace registry per visit. jsdom applies no CSS: what is proven is what the DOM carries and
// where each control leads; the widths are measured in a browser.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, fireEvent, cleanup, within, act } from '@testing-library/react'
import { installDialogElementStub } from '../../../../test/dialogElementStub.js'
import { api } from '../../../../services/api.js'
import { chatApi } from '../../../../services/chatApi.js'
import { workspacesApi } from '../../../../services/workspacesApi.js'
import { IslandProvider } from '../../IslandContext.jsx'
import ToastHost from '../../components/Toast/ToastHost.jsx'
import { INERT_SESSIONS, ProjectsSessionsContext } from '../../sessions/useProjectsSessions.js'
import ViewerShell from '../viewer/ViewerShell.jsx'
import ChatScreen from './ChatScreen.jsx'
import ChatSessionHost from './ChatSessionHost.jsx'
import { FakeWebSocket, frames, lastSocket, resetSockets } from './chatTestKit.js'

installDialogElementStub()

const PROJECT = 'Pessoal/tn-sandbox'
const KEY = `${PROJECT}::claude::k3x9q2`
const OTHER_KEY = `${PROJECT}::claude::zz9999`
const f = frames(KEY)
const META = {
  session_key: KEY, project_ref: PROJECT, agent_id: 'claude', display_name: 'Revisar o deploy', engine: 'chat', origin: 'v3',
  status: 'idle', live_status: 'idle', pending_permissions: 0, needs_attention: false, model: 'haiku', permission_mode: 'default',
  last_error: null, updated_at: Date.now() / 1000,
}
const META_OTHER = { ...META, session_key: OTHER_KEY, display_name: 'Outro chat' }

const project = (id, key, name) => ({ id, key, name, origin: 'seed', archived: false, primary_locked: false, folders: [] })
const REGISTRY = {
  seeded: null,
  workspaces: [{ id: 1, key: 'Pessoal', name: 'Meu workspace', origin: 'seed', archived: false, projects: [project(1, PROJECT, 'tn-sandbox')] }],
}
const EMPTY_REGISTRY = { seeded: null, workspaces: [] }

// A matchMedia that follows a width the test picks.
function installMatchMedia(width) {
  window.matchMedia = vi.fn((query) => {
    const max = /max-width:\s*(\d+)px/.exec(query)
    return {
      media: query,
      matches: Boolean(max) && width <= Number(max[1]),
      addEventListener: () => {},
      removeEventListener: () => {},
      addListener: () => {},
      removeListener: () => {},
    }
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

function tree({ activeKey, chats, spies, loaded = true }) {
  const value = { ...INERT_SESSIONS, chats, graceKeys: [], loaded, liveAvailable: true, ...spies }
  return (
    <IslandProvider value={() => {}}>
      <ProjectsSessionsContext.Provider value={value}>
        <ChatSessionHost activeKey={activeKey}>
          <ChatScreen sessionKey={activeKey} />
        </ChatSessionHost>
      </ProjectsSessionsContext.Provider>
    </IslandProvider>
  )
}

async function renderScreen({ width = 1440, key = KEY, chats = [META, META_OTHER], open = true } = {}) {
  installMatchMedia(width)
  const spies = { goTo: vi.fn(), openChat: vi.fn(), registerCreated: vi.fn(), refresh: vi.fn(), setFocusedKey: vi.fn() }
  const view = render(tree({ activeKey: key, chats, spies }))
  await act(async () => {})
  if (open) {
    act(() => lastSocket().open())
    act(() => lastSocket().receive(f('replay.complete', null, { last_seq: 0 })))
  }
  return { ...view, ...spies, rerenderWith: (nextKey) => view.rerender(tree({ activeKey: nextKey, chats, spies })) }
}

const header = () => screen.getByRole('heading', { level: 1 }).closest('header')
const screenElement = () => document.querySelector('.v3-chat')
const BACK = { name: 'Voltar para a lista de chats' }

describe('the path in the header (CA04, CA05)', () => {
  it('is a "Caminho" navigation before the title, with "Workspaces" and the workspace as links', async () => {
    await renderScreen()
    const top = header().querySelector('.v3-chat-header__top')
    const nav = within(header()).getByRole('navigation', { name: 'Caminho' })
    expect(within(nav).getAllByRole('link').map((link) => link.textContent)).toEqual(['Projetos', 'Meu workspace'])
    // DOM order: path, title, actions (the order of Tab and of a screen reader).
    const order = [...top.children].map((child) => child.tagName === 'NAV' ? 'nav' : child.tagName === 'H1' ? 'h1' : child.className)
    expect(order.indexOf('nav')).toBeLessThan(order.indexOf('h1'))
    expect(order.indexOf('h1')).toBeLessThan(order.indexOf('v3-chat-header__actions'))
  })

  it('has no second h1 and no current item inside the path: the title is the current item', async () => {
    await renderScreen()
    expect(screen.getAllByRole('heading', { level: 1 })).toHaveLength(1)
    const nav = within(header()).getByRole('navigation', { name: 'Caminho' })
    expect(nav.querySelector('[aria-current]')).toBeNull()
    expect(nav.querySelector('h1')).toBeNull()
  })

  it('the whole title is in the h1 (title attribute) and as the first row of the "..." menu', async () => {
    await renderScreen()
    expect(screen.getByRole('heading', { level: 1 }).getAttribute('title')).toBe('Revisar o deploy')
    fireEvent.click(screen.getByRole('button', { name: 'Mais ações do chat' }))
    const menu = screen.getByRole('menu', { name: 'Mais ações do chat' })
    const heading = menu.querySelector('.v3-chat-menu__heading')
    expect(heading.getAttribute('role')).toBe('presentation')
    expect(heading.textContent).toContain('Revisar o deploy')
    expect(within(menu).getAllByRole('menuitem').every((item) => !heading.contains(item))).toBe(true)
  })

  it('the arrow keys, Home and End walk the real items only and wrap around, with the title row present', async () => {
    await renderScreen()
    fireEvent.click(screen.getByRole('button', { name: 'Mais ações do chat' }))
    const menu = screen.getByRole('menu', { name: 'Mais ações do chat' })
    expect(menu.querySelector('.v3-chat-menu__heading')).toBeTruthy()
    const items = within(menu).getAllByRole('menuitem')
    expect(document.activeElement).toBe(items[0])
    fireEvent.keyDown(menu, { key: 'ArrowUp' })
    expect(document.activeElement).toBe(items.at(-1))
    fireEvent.keyDown(menu, { key: 'ArrowDown' })
    expect(document.activeElement).toBe(items[0])
    fireEvent.keyDown(menu, { key: 'ArrowDown' })
    expect(document.activeElement).toBe(items[1])
    fireEvent.keyDown(menu, { key: 'End' })
    expect(document.activeElement).toBe(items.at(-1))
    fireEvent.keyDown(menu, { key: 'Home' })
    expect(document.activeElement).toBe(items[0])
    for (const key of ['ArrowDown', 'ArrowDown', 'ArrowUp', 'End', 'Home']) {
      fireEvent.keyDown(menu, { key })
      expect(document.activeElement.getAttribute('role')).toBe('menuitem')
    }
  })

  it('the workspace link goes to /projects/w/<key> and "Workspaces" to /projects, through goTo', async () => {
    const view = await renderScreen()
    const nav = within(header()).getByRole('navigation', { name: 'Caminho' })
    fireEvent.click(within(nav).getByRole('link', { name: 'Meu workspace' }))
    expect(view.goTo).toHaveBeenLastCalledWith('/projects/w/Pessoal')
    fireEvent.click(within(nav).getByRole('link', { name: 'Projetos' }))
    expect(view.goTo).toHaveBeenLastCalledWith('/projects')
  })

  it('the controls zone of the header sits between the chips and the state and holds the permission mode control', async () => {
    await renderScreen()
    const meta = header().querySelector('.v3-chat-header__meta')
    const zone = meta.querySelector('.v3-chat-header__controls')
    expect(zone).toBeTruthy()
    expect(zone.querySelector('button.v3-chat-mode')).toBeTruthy()
    expect(meta.querySelector('.v3-chat-chip-secondary:not(.v3-chat-chip-project):not(.v3-chat-chip-model)')).toBeNull()
    const children = [...meta.children]
    expect(children.indexOf(zone)).toBeGreaterThan(children.findIndex((child) => child.className.includes('v3-chat-chip-agent')))
    expect(children.indexOf(zone)).toBeLessThan(children.findIndex((child) => child.className.includes('v3-chat-chip-state')))
  })

  it('the chips keep the container class the terminal and the old selectors use', async () => {
    await renderScreen()
    expect(header().querySelector('.v3-chat-header__chips')).toBe(header().querySelector('.v3-chat-header__meta'))
  })
})

describe('the fallback of the path (CA06): always ativable, never a URL that does not exist', () => {
  it('while the registry loads: "Workspaces" works and the middle slot is reserved', async () => {
    workspacesApi.fetchWorkspaces.mockReturnValue(new Promise(() => {}))
    const view = await renderScreen()
    const nav = within(header()).getByRole('navigation', { name: 'Caminho' })
    expect(nav.getAttribute('data-place-status')).toBe('loading')
    expect(nav.querySelector('.v3-chat-crumb__placeholder')).toBeTruthy()
    fireEvent.click(within(nav).getByRole('link', { name: 'Projetos' }))
    expect(view.goTo).toHaveBeenLastCalledWith('/projects')
  })

  it('after a failed read: only "Workspaces", leading to /projects', async () => {
    workspacesApi.fetchWorkspaces.mockRejectedValue(new Error('down'))
    const view = await renderScreen()
    const nav = within(header()).getByRole('navigation', { name: 'Caminho' })
    expect(nav.getAttribute('data-place-status')).toBe('failed')
    expect(within(nav).getAllByRole('link')).toHaveLength(1)
    fireEvent.click(within(nav).getByRole('link', { name: 'Projetos' }))
    expect(view.goTo).toHaveBeenLastCalledWith('/projects')
  })

  it.each([
    ['a project outside every workspace', EMPTY_REGISTRY],
    ['a key the registry does not know', { seeded: null, workspaces: [{ id: 9, key: 'Other', name: 'Other', origin: 'user', archived: false, projects: [] }] }],
  ])('%s: only "Workspaces"', async (_label, registry) => {
    workspacesApi.fetchWorkspaces.mockResolvedValue(registry)
    await renderScreen()
    const nav = within(header()).getByRole('navigation', { name: 'Caminho' })
    expect(within(nav).getAllByRole('link').map((link) => link.getAttribute('href'))).toEqual(['/projects'])
    expect(nav.hasAttribute('data-has-workspace')).toBe(false)
  })
})

describe('one read of the registry per visit to the chat route (CA09)', () => {
  it('opening the conversation reads GET /api/workspaces once', async () => {
    await renderScreen()
    expect(workspacesApi.fetchWorkspaces).toHaveBeenCalledTimes(1)
  })

  it('changing chat does not read it again, and the path never falls back to "loading"', async () => {
    const view = await renderScreen()
    expect(within(header()).getByRole('navigation', { name: 'Caminho' }).getAttribute('data-place-status')).toBe('ready')
    resetSockets()
    view.rerenderWith(OTHER_KEY)
    await act(async () => {})
    expect(screenElement().getAttribute('data-session-key')).toBe(OTHER_KEY)
    expect(workspacesApi.fetchWorkspaces).toHaveBeenCalledTimes(1)
    const nav = within(header()).getByRole('navigation', { name: 'Caminho' })
    expect(nav.getAttribute('data-place-status')).toBe('ready')
    expect(within(nav).getByRole('link', { name: 'Meu workspace' })).toBeTruthy()
  })
})

describe('the phone (CA01, CA02)', () => {
  it('the way back to the list says "Chats" in visible text, not only an arrow, and keeps its long name', async () => {
    await renderScreen({ width: 390 })
    const button = screen.getByRole('button', BACK)
    expect(button.textContent).toBe('Chats')
    expect(button.closest('.v3-chat-header__top')).toBeTruthy()
    fireEvent.click(button)
    expect(screenElement().getAttribute('data-view')).toBe('list')
  })

  it('chat -> list -> workspace: the list offers "Voltar para <workspace>" and it leads there', async () => {
    const view = await renderScreen({ width: 390 })
    fireEvent.click(screen.getByRole('button', BACK))
    fireEvent.click(screen.getByRole('button', { name: 'Voltar para Meu workspace' }))
    expect(view.goTo).toHaveBeenCalledWith('/projects/w/Pessoal')
  })

  it('with no known workspace the list keeps "Voltar para Projetos", to /projects', async () => {
    workspacesApi.fetchWorkspaces.mockResolvedValue(EMPTY_REGISTRY)
    const view = await renderScreen({ width: 390 })
    fireEvent.click(screen.getByRole('button', BACK))
    fireEvent.click(screen.getByRole('button', { name: 'Voltar para Projetos' }))
    expect(view.goTo).toHaveBeenCalledWith('/projects')
  })

  it('the "Abrir no terminal" button is not in the strip of a phone (the menu still has it)', async () => {
    await renderScreen({ width: 390 })
    // jsdom applies no CSS; the rule that hides the button on a phone is pinned in chatHeaderLayout.css.test.js
    // (the phone block). Here: the item exists in the menu, so nothing is lost.
    fireEvent.click(screen.getByRole('button', { name: 'Mais ações do chat' }))
    expect(screen.getByRole('menuitem', { name: 'Abrir no terminal' })).toBeTruthy()
  })
})

describe('the states with no header have a way out (CA03, CA07)', () => {
  const exitBar = () => document.querySelector('.v3-chat-exit')

  function expectExit(width) {
    expect(exitBar()).toBeTruthy()
    const nav = within(exitBar()).getByRole('navigation', { name: 'Caminho' })
    expect(within(nav).getAllByRole('link').map((link) => link.textContent)).toEqual(['Projetos', 'Meu workspace'])
    expect(within(nav).getByText('Conversa').getAttribute('aria-current')).toBe('page')
    if (width <= 767) expect(within(exitBar()).getByRole('button', BACK).textContent).toBe('Chats')
    else expect(within(exitBar()).queryByRole('button', BACK)).toBeNull()
  }

  it.each([390, 1440])('the agent list failed (%ipx): the bar is there, the h1 is the state title', async (width) => {
    api.fetchAgents.mockRejectedValue(new Error('network down'))
    await renderScreen({ width, chats: [], open: false })
    await act(async () => {})
    expectExit(width)
    expect(screen.getByRole('heading', { level: 1, name: 'Não foi possível abrir esta conversa.' })).toBeTruthy()
    expect(screen.getAllByRole('heading', { level: 1 })).toHaveLength(1)
  })

  it.each([390, 1440])('a conversation that does not exist (%ipx): the bar is above "Voltar para Projetos", which now leads to the workspace', async (width) => {
    const view = await renderScreen({ width })
    act(() => lastSocket().drop(4404))
    expect(await screen.findByRole('heading', { level: 1, name: 'Não encontramos esta conversa.' })).toBeTruthy()
    expectExit(width)
    fireEvent.click(screen.getByRole('button', { name: 'Voltar para Projetos' }))
    expect(view.goTo).toHaveBeenLastCalledWith('/projects/w/Pessoal')
  })

  it('a conversation that does not exist, with no known workspace: "Voltar para Projetos" leads to /projects', async () => {
    workspacesApi.fetchWorkspaces.mockResolvedValue(EMPTY_REGISTRY)
    const view = await renderScreen()
    act(() => lastSocket().drop(4404))
    await screen.findByRole('heading', { level: 1, name: 'Não encontramos esta conversa.' })
    fireEvent.click(within(document.querySelector('.v3-chat-state')).getByRole('button', { name: 'Voltar para Projetos' }))
    expect(view.goTo).toHaveBeenLastCalledWith('/projects')
  })

  it.each([390, 1440])('a conversation of the terminal (V2) (%ipx): the bar is there (the dialog over it asks what to do)', async (width) => {
    api.fetchPersistedSessions.mockResolvedValue({ [KEY]: {} })
    await renderScreen({ width })
    act(() => lastSocket().drop(4404))
    expect(await screen.findByRole('heading', { level: 1, name: 'Esta conversa está no terminal.' })).toBeTruthy()
    expectExit(width)
  })

  it.each([
    ['Cancelar', () => screen.getByRole('button', { name: 'Cancelar' })],
    ['the close button of the dialog (what a click outside and Esc also do)', () => screen.getByRole('button', { name: 'Fechar' })],
  ])('in that dialog %s leads to the workspace of the chat, not to /projects', async (_label, control) => {
    api.fetchPersistedSessions.mockResolvedValue({ [KEY]: {} })
    const view = await renderScreen()
    act(() => lastSocket().drop(4404))
    await screen.findByRole('heading', { name: 'Abrir esta conversa no chat?' })
    fireEvent.click(control())
    expect(view.goTo).toHaveBeenLastCalledWith('/projects/w/Pessoal')
  })

  it('in that dialog Cancelar leads to /projects when the workspace is not known', async () => {
    workspacesApi.fetchWorkspaces.mockResolvedValue(EMPTY_REGISTRY)
    api.fetchPersistedSessions.mockResolvedValue({ [KEY]: {} })
    const view = await renderScreen()
    act(() => lastSocket().drop(4404))
    await screen.findByRole('heading', { name: 'Abrir esta conversa no chat?' })
    fireEvent.click(screen.getByRole('button', { name: 'Cancelar' }))
    expect(view.goTo).toHaveBeenLastCalledWith('/projects')
  })

  it('the skeleton of the key that the host has not adopted yet has the bar too (a phone has no "Chats" there: the path stays)', async () => {
    installMatchMedia(390)
    const spies = { goTo: vi.fn(), openChat: vi.fn(), registerCreated: vi.fn(), refresh: vi.fn(), setFocusedKey: vi.fn() }
    const value = { ...INERT_SESSIONS, chats: [META], graceKeys: [], loaded: true, liveAvailable: true, ...spies }
    render(
      <IslandProvider value={() => {}}>
        <ProjectsSessionsContext.Provider value={value}>
          <ChatSessionHost activeKey={OTHER_KEY}>
            <ChatScreen sessionKey={KEY} />
          </ChatSessionHost>
        </ProjectsSessionsContext.Provider>
      </IslandProvider>,
    )
    await act(async () => {})
    const bar = exitBar()
    expect(bar).toBeTruthy()
    expect(bar.hasAttribute('data-has-back')).toBe(false)
    const crumbs = within(bar).getByRole('navigation', { name: 'Caminho' })
    expect(await within(crumbs).findByRole('link', { name: 'Meu workspace' })).toBeTruthy()
    expect(screen.getByText('Abrindo a conversa…')).toBeTruthy()
    fireEvent.click(within(crumbs).getByRole('link', { name: 'Meu workspace' }))
    expect(spies.goTo).toHaveBeenLastCalledWith('/projects/w/Pessoal')
  })

  it('the bar of a phone marks that it carries the "Chats" button, which replaces the path', async () => {
    api.fetchAgents.mockRejectedValue(new Error('network down'))
    await renderScreen({ width: 390, chats: [], open: false })
    await act(async () => {})
    expect(exitBar().getAttribute('data-has-back')).toBe('true')
    cleanup()
    api.fetchAgents.mockRejectedValue(new Error('network down'))
    await renderScreen({ width: 1440, chats: [], open: false })
    await act(async () => {})
    expect(exitBar().hasAttribute('data-has-back')).toBe(false)
  })

  it.each([390, 1440])('the opening skeleton that never ends (%ipx): the bar is there', async (width) => {
    api.fetchPersistedSessions.mockReturnValue(new Promise(() => {}))
    await renderScreen({ width })
    act(() => lastSocket().drop(4404))
    await act(async () => {})
    expect(screen.getByText('Abrindo a conversa…')).toBeTruthy()
    expectExit(width)
  })

  it('on a phone the "Chats" button of the bar shows the list view', async () => {
    api.fetchAgents.mockRejectedValue(new Error('network down'))
    await renderScreen({ width: 390, chats: [], open: false })
    await act(async () => {})
    fireEvent.click(within(exitBar()).getByRole('button', BACK))
    expect(screenElement().getAttribute('data-view')).toBe('list')
  })

  it('the bar links lead where the header links do', async () => {
    api.fetchAgents.mockRejectedValue(new Error('network down'))
    const view = await renderScreen({ chats: [], open: false })
    await act(async () => {})
    fireEvent.click(within(exitBar()).getByRole('link', { name: 'Meu workspace' }))
    expect(view.goTo).toHaveBeenLastCalledWith('/projects/w/Pessoal')
  })

  it('a conversation that opened (header there) has no bar', async () => {
    await renderScreen()
    expect(exitBar()).toBeNull()
  })
})

describe('the viewer docked and the list folded away (CA07)', () => {
  async function renderWithViewer() {
    window.innerWidth = 1280
    installMatchMedia(1280)
    const spies = { goTo: vi.fn(), openChat: vi.fn(), registerCreated: vi.fn(), refresh: vi.fn(), setFocusedKey: vi.fn() }
    const value = { ...INERT_SESSIONS, chats: [META, META_OTHER], graceKeys: [], loaded: true, liveAvailable: true, ...spies }
    render(
      <IslandProvider value={() => {}}>
        <ToastHost>
          <ProjectsSessionsContext.Provider value={value}>
            <ViewerShell activeSessionKey={KEY}>
              <ChatSessionHost activeKey={KEY}>
                <ChatScreen sessionKey={KEY} />
              </ChatSessionHost>
            </ViewerShell>
          </ProjectsSessionsContext.Provider>
        </ToastHost>
      </IslandProvider>,
    )
    await act(async () => {})
    act(() => lastSocket().open())
    act(() => lastSocket().receive(f('replay.complete', null, { last_seq: 0 })))
    fireEvent.click(within(header()).getByRole('button', { name: /^Visualizador de arquivos/ }))
    expect(screenElement().hasAttribute('data-list-collapsed')).toBe(true)
  }

  it('the path and "Chats" are both in the header', async () => {
    await renderWithViewer()
    expect(within(header()).getByRole('navigation', { name: 'Caminho' })).toBeTruthy()
    expect(within(header()).getByRole('button', { name: 'Chats' })).toBeTruthy()
  })

  it('a state with no header keeps both in its bar, and "Chats" opens the list', async () => {
    await renderWithViewer()
    act(() => lastSocket().drop(4404))
    await screen.findByRole('heading', { level: 1, name: 'Não encontramos esta conversa.' })
    const bar = document.querySelector('.v3-chat-exit')
    expect(within(bar).getByRole('navigation', { name: 'Caminho' })).toBeTruthy()
    fireEvent.click(within(bar).getByRole('button', { name: 'Chats' }))
    expect(await screen.findByRole('dialog', { name: 'Chats' })).toBeTruthy()
  })
})
