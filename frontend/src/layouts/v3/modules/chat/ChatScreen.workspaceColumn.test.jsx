// The chats panel beside the open chat: folders in an accordion, with the search and chips of the other chat lists. Its
// scope follows the Projetos screen the chat was opened from (`backTo`), else it is the project of the chat.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, fireEvent, cleanup, within, act } from '@testing-library/react'
import { installDialogElementStub } from '../../../../test/dialogElementStub.js'
import { api } from '../../../../services/api.js'
import { chatApi } from '../../../../services/chatApi.js'
import { workspacesApi } from '../../../../services/workspacesApi.js'
import { IslandProvider } from '../../IslandContext.jsx'
import { ProjectsViewProvider, useProjectsView } from '../../ProjectsViewContext.jsx'
import { INERT_SESSIONS, ProjectsSessionsContext } from '../../sessions/useProjectsSessions.js'
import ChatScreen from './ChatScreen.jsx'
import ChatSessionHost from './ChatSessionHost.jsx'
import { FakeWebSocket, frames, lastSocket, resetSockets } from './chatTestKit.js'

installDialogElementStub()

const PROJECT = 'Pessoal/tn-sandbox'
const KEY = `${PROJECT}::claude::k3x9q2`
const f = frames(KEY)
const chat = (project, suffix, name, extra = {}) => ({
  session_key: `${project}::claude::${suffix}`, project_ref: project, agent_id: 'claude', display_name: name, engine: 'chat',
  origin: 'v3', status: 'idle', live_status: 'idle', pending_permissions: 0, needs_attention: false, model: 'haiku',
  permission_mode: 'default', last_error: null, updated_at: Date.now() / 1000, ...extra,
})
const OPEN = chat(PROJECT, 'k3x9q2', 'Revisar o deploy')
const SAME_PROJECT = chat(PROJECT, 'zz9999', 'Outro chat')
const OTHER_PROJECT = chat('Pessoal/lab', 'lab001', 'Chat do lab', { live_status: 'running' })
const OTHER_WORKSPACE = chat('Estudos/xis', 'est001', 'Chat de estudo')
const CHATS = [OPEN, SAME_PROJECT, OTHER_PROJECT, OTHER_WORKSPACE]

const project = (id, key, name) => ({ id, key, name, origin: 'seed', archived: false, primary_locked: false, folders: [] })
const REGISTRY = {
  seeded: null,
  workspaces: [
    { id: 1, key: 'Pessoal', name: 'Meu workspace', origin: 'seed', archived: false, projects: [project(1, PROJECT, 'tn-sandbox'), project(2, 'Pessoal/lab', 'lab')] },
    { id: 2, key: 'Estudos', name: 'Estudos', origin: 'user', archived: false, projects: [project(3, 'Estudos/xis', 'xis')] },
  ],
}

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

// Reads a column state out of the view context, to prove where the fold is kept.
function ColumnProbe({ scope }) {
  const { getColumnState } = useProjectsView()
  return <output data-testid={`column-${scope}`}>{JSON.stringify(getColumnState(scope))}</output>
}
const stateOf = (scope) => JSON.parse(screen.getByTestId(`column-${scope}`).textContent)

function tree({ activeKey, chats, spies, backTo = null, hidden = {} }) {
  const value = { ...INERT_SESSIONS, chats, graceKeys: [], loaded: true, liveAvailable: true, ...hidden, ...spies }
  return (
    <IslandProvider value={() => {}}>
      <ProjectsViewProvider>
        <ProjectsSessionsContext.Provider value={value}>
          <ChatSessionHost activeKey={activeKey}>
            <ChatScreen sessionKey={activeKey} backTo={backTo} />
          </ChatSessionHost>
          <ColumnProbe scope="Pessoal" />
          <ColumnProbe scope="panel:Pessoal" />
        </ProjectsSessionsContext.Provider>
      </ProjectsViewProvider>
    </IslandProvider>
  )
}

async function renderScreen({ key = KEY, chats = CHATS, backTo = null, hidden = {} } = {}) {
  installMatchMedia(1440)
  const spies = { goTo: vi.fn(), openChat: vi.fn(), registerCreated: vi.fn(), refresh: vi.fn(), setFocusedKey: vi.fn() }
  const view = render(tree({ activeKey: key, chats, spies, backTo, hidden }))
  await act(async () => {})
  act(() => lastSocket().open())
  act(() => lastSocket().receive(f('replay.complete', null, { last_seq: 0 })))
  return { ...view, ...spies, rerenderWith: (nextKey) => view.rerender(tree({ activeKey: nextKey, chats, spies, backTo, hidden })) }
}

const list = () => document.querySelector('.v3-chat-list')
const linksOf = () => within(list()).queryAllByRole('link').map((link) => link.textContent)
const has = (name) => linksOf().some((text) => text.includes(name))
const toggle = (name) => within(list()).getByRole('button', { name: new RegExp(`^${name}`) })
// The folder of the open chat has a heading and no button: it cannot fold.
const folderHeading = (name) => within(list()).getByRole('heading', { name: new RegExp(`^${name}`) })
// Arriving at a chat folds the other folders: open one to reach its rows.
const expandFolder = (name) => {
  expect(toggle(name).getAttribute('aria-expanded')).toBe('false')
  fireEvent.click(toggle(name))
}
const hoursAgo = (hours) => Date.now() / 1000 - hours * 3600

describe('scope: a chat opened from a workspace, or by a link (CA20)', () => {
  it('lists the chats of the workspace of the chat, grouped by project, and none of another workspace', async () => {
    await renderScreen()
    expect(list().getAttribute('aria-label')).toBe('Chats do projeto')
    expect(folderHeading('tn-sandbox')).toBeTruthy()
    expect(has('Outro chat')).toBe(true)
    expect(has('Chat do lab')).toBe(false)
    expandFolder('lab')
    expect(has('Chat do lab')).toBe(true)
    expect(has('Chat de estudo')).toBe(false)
  })

  it('opens another chat of the workspace from its open folder, without going through the workspace screen', async () => {
    const { openChat, goTo } = await renderScreen()
    expandFolder('lab')
    fireEvent.click(within(list()).getByRole('link', { name: /Chat do lab/ }))
    expect(openChat).toHaveBeenCalledWith(OTHER_PROJECT.session_key)
    expect(goTo).not.toHaveBeenCalled()
  })

  it('marks the open chat and keeps its project open', async () => {
    await renderScreen()
    expect(within(list()).getByRole('link', { name: /Revisar o deploy/ }).getAttribute('aria-current')).toBe('true')
    expect(folderHeading('tn-sandbox')).toBeTruthy()
    expect(within(list()).queryByRole('button', { name: /^tn-sandbox/ })).toBeNull()
  })

  it('a key the list does not know shows the chats of its workspace, never every chat', async () => {
    await renderScreen({ key: `${PROJECT}::claude::fresh1`, chats: CHATS })
    // no folder holds the unknown key, so the arrival folds nothing: every folder of its workspace is open
    expect(has('Chat de estudo')).toBe(false)
    expect(has('Outro chat')).toBe(true)
  })

  it('a chat whose project no workspace owns lists only the chats of the same project', async () => {
    const lost = chat('Solta/p', 'lost01', 'Perdido')
    await renderScreen({ key: lost.session_key, chats: [lost, ...CHATS] })
    expect(linksOf()).toHaveLength(1)
    expect(has('Perdido')).toBe(true)
  })
})

describe('scope: the screen the chat was opened from (backTo)', () => {
  it('"Todos" lists every chat of every project, each folder with its project name', async () => {
    await renderScreen({ backTo: '/projects' })
    expect(list().getAttribute('aria-label')).toBe('Chats de todos os projetos')
    expect(toggle('xis').textContent).toContain('Estudos')
    // it arrives with the folds of Projetos, where nothing is folded
    expect(toggle('xis').getAttribute('aria-expanded')).toBe('true')
    expect(has('Chat de estudo')).toBe(true)
  })

  it('the project of the chat lists that project', async () => {
    await renderScreen({ backTo: '/projects/w/Pessoal' })
    expect(list().getAttribute('aria-label')).toBe('Chats do projeto')
    expect(within(list()).queryByRole('button', { name: /^xis/ })).toBeNull()
  })

  it.each(['/projects/w/Estudos', '/board'])('%s falls back to the project of the chat', async (backTo) => {
    await renderScreen({ backTo })
    expect(list().getAttribute('aria-label')).toBe('Chats do projeto')
    expect(toggle('lab')).toBeTruthy()
    expect(within(list()).queryByRole('button', { name: /^xis/ })).toBeNull()
  })

  it('with no origin it lists the project of the chat only, and names no workspace', async () => {
    await renderScreen()
    expect(list().getAttribute('aria-label')).toBe('Chats do projeto')
    expect(has('Chat de estudo')).toBe(false)
    expect(within(list()).queryByText('Estudos')).toBeNull()
    expect(within(list()).queryByText('Meu workspace')).toBeNull()
  })

  it('a chat of another workspace lists that workspace, and the scope follows when another chat is opened', async () => {
    const view = await renderScreen({ key: OTHER_WORKSPACE.session_key })
    expect(list().getAttribute('aria-label')).toBe('Chats do projeto')
    expect(has('Chat de estudo')).toBe(true)
    expect(has('Revisar o deploy')).toBe(false)
    view.rerenderWith(KEY)
    await act(async () => {})
    expect(has('Revisar o deploy')).toBe(true)
    expect(has('Chat de estudo')).toBe(false)
  })
})

describe('registry that is not ready (CA22)', () => {
  it('while loading, lists the project of the chat as one group, and the others join it without that group moving', async () => {
    let release
    workspacesApi.fetchWorkspaces.mockReturnValue(new Promise((resolve) => { release = resolve }))
    await renderScreen()
    expect(linksOf().filter((text) => !text.includes('Revisar'))).toHaveLength(1)
    const before = folderHeading('tn-sandbox')
    expect(has('Chat do lab')).toBe(false)
    expect(within(list()).queryByRole('search')).toBeNull()

    await act(async () => release(REGISTRY))
    expect(folderHeading('tn-sandbox')).toBe(before)
    expandFolder('lab')
    expect(has('Chat do lab')).toBe(true)
  })

  it('when it failed, lists the chats of the same project in the flat list of before', async () => {
    workspacesApi.fetchWorkspaces.mockRejectedValue(new Error('down'))
    await renderScreen()
    expect(list().getAttribute('aria-label')).toBe('Chats da pasta')
    expect(has('Outro chat')).toBe(true)
    expect(has('Chat do lab')).toBe(false)
    expect(within(list()).queryByRole('button', { name: /^tn-sandbox/ })).toBeNull()
  })
})

describe('search and chips (the filter bar of the other lists)', () => {
  it('filters the list by what is typed and by the state chip, with the counts of the scope', async () => {
    await renderScreen()
    const bar = within(list()).getByRole('search')
    fireEvent.change(within(bar).getByRole('searchbox', { name: 'Buscar chat' }), { target: { value: 'lab' } })
    // The open chat stays listed under any filter (CA21), so the search leaves it plus the match.
    expect(linksOf()).toHaveLength(2)
    expect(has('Chat do lab')).toBe(true)
    expect(has('Outro chat')).toBe(false)
    fireEvent.change(within(bar).getByRole('searchbox', { name: 'Buscar chat' }), { target: { value: '' } })

    // without the search the folder is folded again, as it arrived
    expandFolder('lab')
    const running = within(bar).getByRole('button', { name: /^Rodando/ })
    expect(running.textContent).toContain('1')
    fireEvent.click(running)
    expect(running.getAttribute('aria-pressed')).toBe('true')
    expect(linksOf().filter((text) => text.includes('Chat do lab'))).toHaveLength(1)
    expect(has('Outro chat')).toBe(false)
  })

  it('"Recente" narrows the list to the last 24 hours of activity, and a second press brings the rest back', async () => {
    await renderScreen({ chats: [{ ...OPEN, updated_at: hoursAgo(30) }, { ...SAME_PROJECT, updated_at: hoursAgo(36) }] })
    const bar = within(list()).getByRole('search')
    fireEvent.click(within(bar).getByRole('button', { name: 'Recente' }))
    expect(has('Outro chat')).toBe(false)
    // The open chat is older than that, yet it stays: the list always shows where you are.
    expect(within(list()).getByRole('link', { name: /Revisar o deploy/ }).getAttribute('aria-current')).toBe('true')
    fireEvent.click(within(bar).getByRole('button', { name: 'Recente' }))
    expect(has('Outro chat')).toBe(true)
  })

  it('says so, with "Limpar filtros", when nothing matches', async () => {
    await renderScreen()
    fireEvent.change(within(list()).getByRole('searchbox', { name: 'Buscar chat' }), { target: { value: 'zzzz' } })
    // Nothing else matches, but the open chat stays listed: the line says "no OTHER chat".
    expect(within(list()).getByText('Nenhum outro chat para esses filtros.')).toBeTruthy()
    expect(linksOf()).toHaveLength(1)
    fireEvent.click(within(list()).getByRole('button', { name: 'Limpar filtros' }))
    expect(linksOf().length).toBeGreaterThan(1)
  })
})

describe('the folds of the panel are its own', () => {
  it('arriving folds every folder but the open chat\'s, under the panel key and not the Projetos one', async () => {
    await renderScreen()
    expect(stateOf('panel:Pessoal').collapsed).toEqual(['Pessoal/lab'])
    expect(stateOf('Pessoal').collapsed).toEqual([])
    expect(has('Chat do lab')).toBe(false)
  })

  it('a chat picked in the panel keeps the folds and the search; any other arrival folds again', async () => {
    const view = await renderScreen()
    expandFolder('lab')
    fireEvent.click(within(list()).getByRole('link', { name: /Outro chat/ }))
    view.rerenderWith(SAME_PROJECT.session_key)
    await act(async () => {})
    expect(toggle('lab').getAttribute('aria-expanded')).toBe('true')
    expect(stateOf('panel:Pessoal').collapsed).toEqual([])

    view.rerenderWith(KEY)
    await act(async () => {})
    expect(toggle('lab').getAttribute('aria-expanded')).toBe('false')

    fireEvent.change(within(list()).getByRole('searchbox', { name: 'Buscar chat' }), { target: { value: 'outro' } })
    fireEvent.click(within(list()).getByRole('link', { name: /Outro chat/ }))
    view.rerenderWith(SAME_PROJECT.session_key)
    await act(async () => {})
    expect(within(list()).getByRole('searchbox', { name: 'Buscar chat' }).value).toBe('outro')
  })

  it('arriving under a search folds the folders it hides too, so clearing it does not bring them back open', async () => {
    const view = await renderScreen()
    expandFolder('lab')
    fireEvent.change(within(list()).getByRole('searchbox', { name: 'Buscar chat' }), { target: { value: 'outro' } })
    expect(within(list()).queryByRole('button', { name: /^lab/ })).toBeNull()
    view.rerenderWith(SAME_PROJECT.session_key)
    await act(async () => {})
    expect(stateOf('panel:Pessoal').collapsed).toContain('Pessoal/lab')
  })

  it('a fold made in the Projetos column does not fold the panel', async () => {
    installMatchMedia(1440)
    function Seed() {
      const { setColumnState } = useProjectsView()
      return <button type="button" onClick={() => setColumnState('Pessoal', { collapsed: ['Pessoal/lab'] })}>seed</button>
    }
    const spies = { goTo: vi.fn(), openChat: vi.fn(), registerCreated: vi.fn(), refresh: vi.fn(), setFocusedKey: vi.fn() }
    const value = { ...INERT_SESSIONS, chats: CHATS, graceKeys: [], loaded: true, liveAvailable: true, ...spies }
    render(
      <IslandProvider value={() => {}}>
        <ProjectsViewProvider>
          <Seed />
          <ProjectsSessionsContext.Provider value={value}>
            <ChatSessionHost activeKey={KEY}><ChatScreen sessionKey={KEY} /></ChatSessionHost>
          </ProjectsSessionsContext.Provider>
        </ProjectsViewProvider>
      </IslandProvider>,
    )
    await act(async () => {})
    expandFolder('lab')
    fireEvent.click(screen.getByRole('button', { name: 'seed' }))
    expect(toggle('lab').getAttribute('aria-expanded')).toBe('true')
  })
})

describe('automation chats in the column (card 413)', () => {
  const AUTO = chat(PROJECT, 'auto01', 'Rotina diária', { origin: 'automation' })
  const HIDDEN = chat(PROJECT, 'auto02', 'Rotina encerrada', { origin: 'automation', live_status: null })

  it('does not list them beside a manual chat', async () => {
    await renderScreen({ chats: [...CHATS, AUTO], hidden: { hiddenKeys: new Set([AUTO.session_key]) } })
    expect(has('Outro chat')).toBe(true)
    expect(has('Rotina diária')).toBe(false)
  })

  it('leaves them out of the flat list of a registry that failed too', async () => {
    workspacesApi.fetchWorkspaces.mockRejectedValue(new Error('down'))
    await renderScreen({ chats: [...CHATS, AUTO], hidden: { hiddenKeys: new Set([AUTO.session_key]) } })
    expect(list().getAttribute('aria-label')).toBe('Chats da pasta')
    expect(has('Outro chat')).toBe(true)
    expect(has('Rotina diária')).toBe(false)
  })

  it('lists the hidden one while it is open, and no longer after switching to another chat', async () => {
    const hidden = { hiddenChats: [HIDDEN], hiddenKeys: new Set([HIDDEN.session_key]) }
    const view = await renderScreen({ key: HIDDEN.session_key, hidden })
    expect(has('Rotina encerrada')).toBe(true)
    await act(async () => { view.rerenderWith(KEY) })
    expect(has('Rotina encerrada')).toBe(false)
  })
})
