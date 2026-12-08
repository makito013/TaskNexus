// The "Chats" button of the chat screen shows and hides the chats panel on a wide window (the choice is kept on this
// device, and only the click writes it); on a tablet, or while the viewer dock folds the list, it opens the drawer and
// writes nothing; on a phone nothing changes. jsdom has no layout: widths come from a matchMedia that follows a number,
// and from window.innerWidth for the dock.
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { installDialogElementStub } from '../../../../test/dialogElementStub.js'
import { clearViewerContentCache } from '../../../../hooks/useViewerContent.js'
import { api } from '../../../../services/api.js'
import { chatApi } from '../../../../services/chatApi.js'
import { workspacesApi } from '../../../../services/workspacesApi.js'
import { IslandProvider } from '../../IslandContext.jsx'
import { ProjectsViewProvider, useProjectsView } from '../../ProjectsViewContext.jsx'
import ToastHost from '../../components/Toast/ToastHost.jsx'
import { INERT_SESSIONS, ProjectsSessionsContext } from '../../sessions/useProjectsSessions.js'
import ViewerShell from '../viewer/ViewerShell.jsx'
import { Probe as ViewerProbe } from '../viewer/viewerTestKit.jsx'
import ChatScreen from './ChatScreen.jsx'
import ChatSessionHost from './ChatSessionHost.jsx'
import { resetChatPanelMemoryForTests } from './chatPanelStorage.js'
import { FakeWebSocket, frames, lastSocket, resetSockets } from './chatTestKit.js'

installDialogElementStub()
beforeAll(() => import('../viewer/ViewerPanel.jsx'))

const STORAGE_KEY = 'tasknexus.v3.chatPanel.open'
const PROJECT = 'Pessoal/tn-sandbox'
const KEY = `${PROJECT}::claude::k3x9q2`
const OTHER = `${PROJECT}::claude::zz9999`
const f = frames(KEY)
const chat = (project, suffix, name) => ({
  session_key: `${project}::claude::${suffix}`, project_ref: project, agent_id: 'claude', display_name: name, engine: 'chat',
  origin: 'v3', status: 'idle', live_status: 'idle', pending_permissions: 0, needs_attention: false, model: 'haiku',
  permission_mode: 'default', last_error: null, updated_at: Date.now() / 1000,
})
const META = chat(PROJECT, 'k3x9q2', 'Revisar o deploy')
const META_OTHER = chat(PROJECT, 'zz9999', 'Outro chat')
const META_LAB = chat('Pessoal/lab', 'lab001', 'Chat do lab')
const LOST = chat('Solta/p', 'lost01', 'Perdido')
const project = (id, key, name) => ({ id, key, name, origin: 'seed', archived: false, primary_locked: false, folders: [] })
const REGISTRY = {
  seeded: null,
  workspaces: [
    { id: 1, key: 'Pessoal', name: 'Pessoal', origin: 'seed', archived: false, projects: [project(1, PROJECT, 'tn-sandbox'), project(2, 'Pessoal/lab', 'lab')] },
  ],
}

// A matchMedia that understands min-width and max-width and follows a width the test can change.
function installMatchMedia(width) {
  const original = window.matchMedia
  const evaluate = (query) => {
    const min = /min-width:\s*(\d+(?:\.\d+)?)px/.exec(query)
    const max = /max-width:\s*(\d+(?:\.\d+)?)px/.exec(query)
    return (!min || width >= Number(min[1])) && (!max || width <= Number(max[1]))
  }
  window.matchMedia = vi.fn((query) => ({
    media: query,
    get matches() { return evaluate(query) },
    addEventListener: () => {},
    removeEventListener: () => {},
    addListener: () => {},
    removeListener: () => {},
  }))
  return () => {
    if (original) window.matchMedia = original
    else delete window.matchMedia
  }
}

let restoreMedia
beforeEach(() => {
  localStorage.clear()
  resetChatPanelMemoryForTests()
  resetSockets()
  clearViewerContentCache()
  vi.stubGlobal('WebSocket', FakeWebSocket)
  vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, status: 200, json: async () => ({ items: [] }) })))
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })
  vi.spyOn(api, 'fetchAgents').mockResolvedValue([{ id: 'claude', nome: 'Claude', ia: 'claude' }])
  vi.spyOn(api, 'fetchPersistedSessions').mockResolvedValue({})
  vi.spyOn(workspacesApi, 'fetchWorkspaces').mockResolvedValue(REGISTRY)
  vi.spyOn(chatApi, 'openSession').mockResolvedValue({ status: 'idle' })
  vi.spyOn(chatApi, 'fetchSessionCommands').mockResolvedValue([])
  vi.spyOn(chatApi, 'fetchModels').mockResolvedValue([])
})
afterEach(() => {
  cleanup()
  restoreMedia?.()
  restoreMedia = null
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  localStorage.clear()
  resetChatPanelMemoryForTests()
})

function ColumnProbe({ scope }) {
  const { getColumnState } = useProjectsView()
  return <output data-testid={`column-${scope}`}>{JSON.stringify(getColumnState(scope))}</output>
}

async function renderScreen({ width, key = KEY, chats = [META, META_OTHER, META_LAB], withShell = false }) {
  restoreMedia = installMatchMedia(width)
  window.innerWidth = width
  const spies = { goTo: vi.fn(), openChat: vi.fn(), registerCreated: vi.fn(), refresh: vi.fn(), setFocusedKey: vi.fn() }
  const value = { ...INERT_SESSIONS, chats, graceKeys: [], loaded: true, liveAvailable: true, ...spies }
  const tree = (k) => {
    const screenTree = (
      <ChatSessionHost activeKey={k}>
        <ChatScreen sessionKey={k} />
      </ChatSessionHost>
    )
    return (
      <IslandProvider value={() => {}}>
        <ToastHost>
          <ProjectsViewProvider>
            <ProjectsSessionsContext.Provider value={value}>
              {withShell ? <ViewerShell activeSessionKey={k}><ViewerProbe />{screenTree}</ViewerShell> : screenTree}
              <ColumnProbe scope="Pessoal" />
              <ColumnProbe scope="@all-chats" />
              <ColumnProbe scope="panel:Pessoal" />
              <ColumnProbe scope="panel:project:Solta/p" />
            </ProjectsSessionsContext.Provider>
          </ProjectsViewProvider>
        </ToastHost>
      </IslandProvider>
    )
  }
  const view = render(tree(key))
  await act(async () => {})
  act(() => lastSocket().open())
  act(() => lastSocket().receive(frames(key)('replay.complete', null, { last_seq: 0 })))
  return { ...view, ...spies, rerenderKey: (k) => view.rerender(tree(k)) }
}

const screenElement = () => document.querySelector('.v3-chat')
const header = () => document.querySelector('.v3-chat-header')
const chatsButton = () => within(header()).queryByRole('button', { name: 'Chats' })
const lists = () => document.querySelectorAll('.v3-chat-list')
const drawer = () => screen.queryByRole('dialog', { name: 'Chats' })
const viewerButton = () => within(header()).getByRole('button', { name: /^Visualizador de arquivos/ })

describe('a wide window: the button shows and hides the panel', () => {
  it('starts open, with aria-expanded and aria-controls pointing at the list (C40)', async () => {
    await renderScreen({ width: 1440 })
    const button = chatsButton()
    expect(lists()).toHaveLength(1)
    expect(button.getAttribute('aria-expanded')).toBe('true')
    expect(button.hasAttribute('aria-haspopup')).toBe(false)
    expect(button.getAttribute('aria-controls')).toBe('v3-chat-panel-list')
    expect(document.getElementById('v3-chat-panel-list')).toBe(lists()[0])
    expect(screenElement().hasAttribute('data-panel-closed')).toBe(false)
  })

  it('closes and opens again, writing the choice only on the click', async () => {
    await renderScreen({ width: 1440 })
    expect(localStorage.getItem(STORAGE_KEY)).toBeNull()

    fireEvent.click(chatsButton())
    expect(lists()).toHaveLength(0)
    expect(chatsButton().getAttribute('aria-expanded')).toBe('false')
    expect(chatsButton().hasAttribute('aria-controls')).toBe(false)
    expect(screenElement().hasAttribute('data-panel-closed')).toBe(true)
    expect(localStorage.getItem(STORAGE_KEY)).toBe('0')

    fireEvent.click(chatsButton())
    expect(lists()).toHaveLength(1)
    expect(chatsButton().getAttribute('aria-expanded')).toBe('true')
    expect(screenElement().hasAttribute('data-panel-closed')).toBe(false)
    expect(localStorage.getItem(STORAGE_KEY)).toBe('1')
  })

  it('keeps the choice across a remount and across another chat', async () => {
    const view = await renderScreen({ width: 1440 })
    fireEvent.click(chatsButton())
    view.rerenderKey(OTHER)
    await act(async () => {})
    expect(lists()).toHaveLength(0)
    expect(chatsButton().getAttribute('aria-expanded')).toBe('false')
    view.unmount()
    resetSockets()
    await renderScreen({ width: 1440 })
    expect(lists()).toHaveLength(0)
    expect(chatsButton().getAttribute('aria-expanded')).toBe('false')
  })

  it('reads the stored choice at mount, and anything else is "open"', async () => {
    localStorage.setItem(STORAGE_KEY, '0')
    await renderScreen({ width: 1440 })
    expect(lists()).toHaveLength(0)
    cleanup()
    resetSockets()
    localStorage.setItem(STORAGE_KEY, 'nope')
    await renderScreen({ width: 1440 })
    expect(lists()).toHaveLength(1)
  })

  it('closing with the focus inside the panel leaves the focus on the button, not on <body>', async () => {
    await renderScreen({ width: 1440 })
    within(lists()[0]).getByRole('link', { name: /Outro chat/ }).focus()
    expect(lists()[0].contains(document.activeElement)).toBe(true)
    fireEvent.click(chatsButton())
    expect(lists()).toHaveLength(0)
    expect(document.activeElement).toBe(chatsButton())
  })

  it('opening leaves the focus on the button', async () => {
    localStorage.setItem(STORAGE_KEY, '0')
    await renderScreen({ width: 1440 })
    expect(document.activeElement).not.toBe(chatsButton())
    fireEvent.click(chatsButton())
    expect(lists()).toHaveLength(1)
    expect(document.activeElement).toBe(chatsButton())
  })

  it('says nothing aloud: no status line is added by the toggle', async () => {
    await renderScreen({ width: 1440 })
    const before = screen.queryAllByRole('status').map((node) => node.textContent)
    fireEvent.click(chatsButton())
    expect(screen.queryAllByRole('status').map((node) => node.textContent).filter(Boolean)).toEqual(before.filter(Boolean))
  })

  it('lists the folders of the project as an accordion whose folds are its own, not the ones of /projects/w/X', async () => {
    await renderScreen({ width: 1440 })
    const nav = lists()[0]
    const collapsedOf = (scope) => JSON.parse(screen.getByTestId(`column-${scope}`).textContent).collapsed
    expect(within(nav).getByRole('heading', { name: /^tn-sandbox/ })).toBeTruthy()
    // arriving folds every folder but the open chat's
    expect(collapsedOf('panel:Pessoal')).toEqual(['Pessoal/lab'])
    fireEvent.click(within(nav).getByRole('button', { name: /^lab/ }))
    expect(collapsedOf('panel:Pessoal')).toEqual([])
    fireEvent.click(within(nav).getByRole('button', { name: /^lab/ }))
    expect(collapsedOf('panel:Pessoal')).toEqual(['Pessoal/lab'])
    expect(collapsedOf('Pessoal')).toEqual([])
    expect(collapsedOf('@all-chats')).toEqual([])
  })

  it('a chat with no project keeps its folds apart from the ones of "Todos" (C42)', async () => {
    await renderScreen({ width: 1440, key: LOST.session_key, chats: [LOST, META, META_LAB] })
    // The only folder of this column is the open chat's own, so it cannot fold: the search is what writes the entry.
    fireEvent.change(within(lists()[0]).getByRole('searchbox', { name: 'Buscar chat' }), { target: { value: 'perd' } })
    expect(JSON.parse(screen.getByTestId('column-panel:project:Solta/p').textContent)).toMatchObject({ query: 'perd' })
    expect(JSON.parse(screen.getByTestId('column-@all-chats').textContent)).toMatchObject({ query: '', collapsed: [] })
    expect(JSON.parse(screen.getByTestId('column-Pessoal').textContent)).toMatchObject({ query: '', collapsed: [] })
  })
})

describe.each([768, 1024, 1279])('a tablet (%i px): the button opens the drawer and writes nothing', (width) => {
  it('opens the drawer, with aria-haspopup, without touching the stored choice', async () => {
    await renderScreen({ width })
    expect(chatsButton().getAttribute('aria-haspopup')).toBe('dialog')
    expect(chatsButton().hasAttribute('aria-expanded')).toBe(false)
    fireEvent.click(chatsButton())
    expect(drawer()).toBeTruthy()
    expect(lists()).toHaveLength(1)
    expect(localStorage.getItem(STORAGE_KEY)).toBeNull()
  })

  it('a stored "closed" opens nothing by itself, and the button still opens the drawer', async () => {
    localStorage.setItem(STORAGE_KEY, '0')
    await renderScreen({ width })
    expect(drawer()).toBeNull()
    expect(lists()).toHaveLength(0)
    expect(screenElement().hasAttribute('data-panel-closed')).toBe(false)
    fireEvent.click(chatsButton())
    expect(drawer()).toBeTruthy()
    expect(localStorage.getItem(STORAGE_KEY)).toBe('0')
  })
})

describe('a phone: nothing changes', () => {
  it('has no "Chats" button in the header and keeps the list as the other view', async () => {
    await renderScreen({ width: 600 })
    expect(chatsButton()).toBeNull()
    expect(lists()).toHaveLength(1)
    expect(screenElement().hasAttribute('data-panel-closed')).toBe(false)
  })

  it('does not read the stored "closed": the list is still in the list view (C41)', async () => {
    localStorage.setItem(STORAGE_KEY, '0')
    await renderScreen({ width: 600 })
    expect(lists()).toHaveLength(1)
    expect(screenElement().hasAttribute('data-panel-closed')).toBe(false)
    expect(localStorage.getItem(STORAGE_KEY)).toBe('0')
  })
})

describe('the viewer dock', () => {
  it('folding the list into the drawer still opens the drawer and writes nothing', async () => {
    await renderScreen({ width: 1280, withShell: true })
    fireEvent.click(viewerButton())
    expect(screenElement().hasAttribute('data-list-collapsed')).toBe(true)
    expect(lists()).toHaveLength(0)
    expect(chatsButton().getAttribute('aria-haspopup')).toBe('dialog')
    fireEvent.click(chatsButton())
    expect(drawer()).toBeTruthy()
    expect(localStorage.getItem(STORAGE_KEY)).toBeNull()
  })

  it('showing a closed panel while the dock folds the list opens the drawer on the same click', async () => {
    localStorage.setItem(STORAGE_KEY, '0')
    await renderScreen({ width: 1280, withShell: true })
    fireEvent.click(viewerButton())
    expect(screenElement().hasAttribute('data-list-collapsed')).toBe(false)
    expect(drawer()).toBeNull()
    fireEvent.click(chatsButton())
    expect(localStorage.getItem(STORAGE_KEY)).toBe('1')
    expect(screenElement().hasAttribute('data-list-collapsed')).toBe(true)
    expect(drawer()).toBeTruthy()
    expect(lists()).toHaveLength(1)
  })

  it('with the panel closed the dock keeps its room: no fold, no drawer, the same button as before', async () => {
    localStorage.setItem(STORAGE_KEY, '0')
    await renderScreen({ width: 1280, withShell: true })
    fireEvent.click(viewerButton())
    expect(screenElement().hasAttribute('data-viewer-dock')).toBe(true)
    expect(screenElement().hasAttribute('data-list-collapsed')).toBe(false)
    expect(screenElement().hasAttribute('data-panel-closed')).toBe(true)
    expect(chatsButton().getAttribute('aria-expanded')).toBe('false')
    expect(chatsButton().hasAttribute('aria-haspopup')).toBe(false)
    expect(lists()).toHaveLength(0)
    // Closing the viewer does not change the panel.
    fireEvent.click(viewerButton())
    expect(screenElement().hasAttribute('data-viewer-dock')).toBe(false)
    expect(chatsButton().getAttribute('aria-expanded')).toBe('false')
    expect(localStorage.getItem(STORAGE_KEY)).toBe('0')
  })
})

describe('edges (QA)', () => {
  it('works with the storage unavailable: the button still toggles and nothing throws', async () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new Error('denied') })
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('denied') })
    await renderScreen({ width: 1440 })
    expect(lists()).toHaveLength(1)
    fireEvent.click(chatsButton())
    expect(lists()).toHaveLength(0)
    expect(chatsButton().getAttribute('aria-expanded')).toBe('false')
    fireEvent.click(chatsButton())
    expect(lists()).toHaveLength(1)
  })

  it('a project with a single folder still gets a panel and the toggle button', async () => {
    await renderScreen({ width: 1440, chats: [META, META_OTHER] })
    expect(lists()).toHaveLength(1)
    expect(within(lists()[0]).getByRole('link', { name: /Outro chat/ })).toBeTruthy()
    fireEvent.click(chatsButton())
    expect(lists()).toHaveLength(0)
  })

  it('the wide-window choice does not close the drawer list on a tablet remount with "closed" stored', async () => {
    localStorage.setItem(STORAGE_KEY, '0')
    await renderScreen({ width: 1024 })
    fireEvent.click(chatsButton())
    expect(lists()).toHaveLength(1)
    expect(localStorage.getItem(STORAGE_KEY)).toBe('0')
  })
})
