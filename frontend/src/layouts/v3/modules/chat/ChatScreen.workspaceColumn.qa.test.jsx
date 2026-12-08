// QA of the chats panel: where its search, chips and folds are kept (its own "panel:" entries, never Projetos' ones), the
// first-message lookup cost with a big list (R1), and the row actions on a grouped and filtered row.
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
import { MAX_LOOKUPS } from './useFirstMessages.js'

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
const OTHER_PROJECT = chat('Pessoal/lab', 'lab001', 'Chat do lab', { live_status: 'running' })
const OTHER_WORKSPACE = chat('Estudos/xis', 'est001', 'Chat de estudo')
const SIBLING = chat(PROJECT, 'zz9999', 'Outro chat')

const project = (id, key, name) => ({ id, key, name, origin: 'seed', archived: false, primary_locked: false, folders: [] })
const REGISTRY = {
  seeded: null,
  workspaces: [
    { id: 1, key: 'Pessoal', name: 'Meu workspace', origin: 'seed', archived: false, projects: [project(1, PROJECT, 'tn-sandbox'), project(2, 'Pessoal/lab', 'lab')] },
    { id: 2, key: 'Estudos', name: 'Estudos', origin: 'user', archived: false, projects: [project(3, 'Estudos/xis', 'xis')] },
  ],
}

let originalMatchMedia
beforeEach(() => {
  originalMatchMedia = window.matchMedia
  window.matchMedia = vi.fn((query) => {
    const max = /max-width:\s*(\d+)px/.exec(query)
    return { media: query, matches: Boolean(max) && 1440 <= Number(max[1]), addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} }
  })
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

function Probe({ scope }) {
  const { getColumnState } = useProjectsView()
  return <output data-testid={`state-${scope}`}>{JSON.stringify(getColumnState(scope))}</output>
}

const spies = () => ({ goTo: vi.fn(), openChat: vi.fn(), registerCreated: vi.fn(), refresh: vi.fn(), setFocusedKey: vi.fn() })
function tree({ activeKey, chats, extra }) {
  const value = { ...INERT_SESSIONS, chats, graceKeys: [], loaded: true, liveAvailable: true, ...extra }
  return (
    <IslandProvider value={() => {}}>
      <ProjectsViewProvider>
        <ProjectsSessionsContext.Provider value={value}>
          <ChatSessionHost activeKey={activeKey}>
            <ChatScreen sessionKey={activeKey} />
          </ChatSessionHost>
          <Probe scope="Pessoal" />
          <Probe scope="@all-chats" />
          <Probe scope="panel:Pessoal" />
          <Probe scope="panel:project:Solta/p" />
          <Probe scope="panel:project:Pessoal/tn-sandbox" />
        </ProjectsSessionsContext.Provider>
      </ProjectsViewProvider>
    </IslandProvider>
  )
}
async function renderScreen({ chats, key = KEY, extra: sessions = {} }) {
  const extra = { ...spies(), ...sessions }
  const view = render(tree({ activeKey: key, chats, extra }))
  await act(async () => {})
  act(() => lastSocket().open())
  act(() => lastSocket().receive(f('replay.complete', null, { last_seq: 0 })))
  return { ...view, ...extra, rerenderWith: (nextKey) => view.rerender(tree({ activeKey: nextKey, chats, extra })) }
}
const list = () => document.querySelector('.v3-chat-list')
const stateOf = (scope) => JSON.parse(screen.getByTestId(`state-${scope}`).textContent)
// Arriving at a chat folds the other folders: open one to reach its rows.
const expandFolder = (name) => {
  const header = within(list()).getByRole('button', { name: new RegExp(`^${name}`) })
  if (header.getAttribute('aria-expanded') === 'false') fireEvent.click(header)
}
const hoursAgo = (hours) => Date.now() / 1000 - hours * 3600

describe('the panel never writes @all-chats nor the Projetos key', () => {
  it('a search typed in the panel is written under the panel key only', async () => {
    await renderScreen({ chats: [OPEN, OTHER_PROJECT, OTHER_WORKSPACE] })
    fireEvent.change(within(list()).getByRole('searchbox', { name: 'Buscar chat' }), { target: { value: 'lab' } })
    expect(stateOf('panel:Pessoal').query).toBe('lab')
    expect(stateOf('Pessoal').query).toBe('')
    expect(stateOf('@all-chats').query).toBe('')
  })

  it('the folds of the panel, from arrival on, are written under the panel key only', async () => {
    await renderScreen({ chats: [OPEN, OTHER_PROJECT, OTHER_WORKSPACE] })
    expect(stateOf('panel:Pessoal').collapsed).toEqual(['Pessoal/lab'])
    expandFolder('lab')
    expect(stateOf('panel:Pessoal').collapsed).toEqual([])
    expect(stateOf('Pessoal').collapsed).toEqual([])
    expect(stateOf('@all-chats').collapsed).toEqual([])
  })

  it('a chat with no project keeps its state under its own key and leaves the one of "Todos" alone (C42)', async () => {
    const lost = chat('Solta/p', 'lost01', 'Perdido')
    await renderScreen({ key: lost.session_key, chats: [lost, OPEN, OTHER_PROJECT] })
    fireEvent.change(within(list()).getByRole('searchbox', { name: 'Buscar chat' }), { target: { value: 'perd' } })
    expect(JSON.parse(screen.getByTestId('state-panel:project:Solta/p').textContent).query).toBe('perd')
    expect(JSON.parse(screen.getByTestId('state-@all-chats').textContent)).toMatchObject({ query: '', collapsed: [] })
    expect(JSON.parse(screen.getByTestId('state-Pessoal').textContent)).toMatchObject({ query: '', collapsed: [] })
  })
})

describe('R1: first-message lookups with the list of every chat', () => {
  it('never asks for more than MAX_LOOKUPS events per opened chat, even with many unnamed chats', async () => {
    const many = Array.from({ length: 60 }, (_, index) => chat(index % 2 ? 'Estudos/xis' : 'Pessoal/lab', `nn${String(index).padStart(3, '0')}`, ''))
    const fetchEvents = vi.spyOn(chatApi, 'fetchEvents').mockResolvedValue({ events: [] })
    await renderScreen({ chats: [OPEN, ...many] })
    await act(async () => {})
    expect(fetchEvents.mock.calls.length).toBeLessThanOrEqual(MAX_LOOKUPS)
    expect(fetchEvents.mock.calls.length).toBeGreaterThan(0)
  })

  it('typing in the search does not trigger new lookups beyond the cap', async () => {
    const many = Array.from({ length: 40 }, (_, index) => chat('Pessoal/lab', `nn${String(index).padStart(3, '0')}`, ''))
    const fetchEvents = vi.spyOn(chatApi, 'fetchEvents').mockResolvedValue({ events: [] })
    await renderScreen({ chats: [OPEN, ...many] })
    await act(async () => {})
    const before = fetchEvents.mock.calls.length
    fireEvent.change(within(list()).getByRole('searchbox', { name: 'Buscar chat' }), { target: { value: 'a' } })
    fireEvent.change(within(list()).getByRole('searchbox', { name: 'Buscar chat' }), { target: { value: '' } })
    await act(async () => {})
    expect(fetchEvents.mock.calls.length).toBe(before)
  })
})

describe('row actions on a grouped and filtered row', () => {
  it('keeps aria-current and the "⋯" menu (Abrir, Renomear, Encerrar) on a filtered row', async () => {
    await renderScreen({ chats: [OPEN, OTHER_PROJECT, OTHER_WORKSPACE] })
    fireEvent.change(within(list()).getByRole('searchbox', { name: 'Buscar chat' }), { target: { value: 'deploy' } })
    const link = within(list()).getByRole('link', { name: /Revisar o deploy/ })
    expect(link.getAttribute('aria-current')).toBe('true')
    fireEvent.click(within(list()).getByRole('button', { name: 'Ações do chat Revisar o deploy' }))
    expect(screen.getByRole('menuitem', { name: 'Renomear' })).toBeTruthy()
    expect(screen.getByRole('menuitem', { name: 'Encerrar' })).toBeTruthy()
  })

  it('the open chat stays listed, in its open folder, when a search does not match it', async () => {
    await renderScreen({ chats: [OPEN, OTHER_PROJECT, OTHER_WORKSPACE] })
    fireEvent.change(within(list()).getByRole('searchbox', { name: 'Buscar chat' }), { target: { value: 'lab' } })
    expect(within(list()).getByRole('link', { name: /Chat do lab/ })).toBeTruthy()
    expect(within(list()).queryByRole('link', { name: /Chat de estudo/ })).toBeNull()
    const open = within(list()).getByRole('link', { name: /Revisar o deploy/ })
    expect(open.getAttribute('aria-current')).toBe('true')
    expect(within(open.closest('section')).getByRole('heading', { name: /^tn-sandbox/ })).toBeTruthy()
  })
})

describe('the open chat stays listed under every filter (CA21)', () => {
  const chip = (name) => within(list()).getByRole('button', { name: new RegExp(`^${name}`) })
  const expectOpenListed = () => {
    const open = within(list()).getByRole('link', { name: /Revisar o deploy/ })
    expect(open.getAttribute('aria-current')).toBe('true')
  }

  it('a state chip that does not fit the open chat keeps it, highlighted, and filters the others', async () => {
    await renderScreen({ chats: [OPEN, OTHER_PROJECT, OTHER_WORKSPACE] })
    fireEvent.click(chip('Rodando'))
    expandFolder('lab')
    expectOpenListed()
    expect(within(list()).getByRole('link', { name: /Chat do lab/ })).toBeTruthy()
    expect(within(list()).queryByRole('link', { name: /Chat de estudo/ })).toBeNull()
  })

  it('"Recente" keeps an old open chat and says there is no other one; "Limpar filtros" brings the rest back', async () => {
    await renderScreen({ chats: [{ ...OPEN, updated_at: hoursAgo(30) }, { ...SIBLING, updated_at: hoursAgo(30) }] })
    fireEvent.click(chip('Recente'))
    expectOpenListed()
    expect(within(list()).queryByRole('link', { name: /Outro chat/ })).toBeNull()
    expect(within(list()).getByText('Nenhum outro chat para esses filtros.')).toBeTruthy()
    fireEvent.click(within(list()).getByRole('button', { name: 'Limpar filtros' }))
    expect(within(list()).getByRole('link', { name: /Outro chat/ })).toBeTruthy()
    expect(within(list()).queryByText('Nenhum outro chat para esses filtros.')).toBeNull()
  })

  it('"Recente" lists a chat active within 12 hours beside the old open one', async () => {
    await renderScreen({ chats: [{ ...OPEN, updated_at: hoursAgo(30) }, { ...SIBLING, updated_at: hoursAgo(6) }] })
    fireEvent.click(chip('Recente'))
    expectOpenListed()
    expect(within(list()).getByRole('link', { name: /Outro chat/ })).toBeTruthy()
  })

  it('does not announce "no other chat" while another one still matches', async () => {
    await renderScreen({ chats: [OPEN, OTHER_PROJECT, OTHER_WORKSPACE] })
    fireEvent.change(within(list()).getByRole('searchbox', { name: 'Buscar chat' }), { target: { value: 'lab' } })
    expect(within(list()).queryByText('Nenhum outro chat para esses filtros.')).toBeNull()
  })
})

describe('folds and the open chat\'s folder', () => {
  it('a click on the header of the open chat\'s folder writes no fold, so it is not folded once another chat is picked', async () => {
    const view = await renderScreen({ chats: [OPEN, SIBLING, OTHER_PROJECT] })
    expect(within(list()).queryByRole('button', { name: /^tn-sandbox/ })).toBeNull()
    fireEvent.click(within(list()).getByRole('heading', { name: /^tn-sandbox/ }))
    expect(stateOf('panel:Pessoal').collapsed).toEqual(['Pessoal/lab'])
    expandFolder('lab')
    fireEvent.click(within(list()).getByRole('link', { name: /Chat do lab/ }))
    view.rerenderWith(OTHER_PROJECT.session_key)
    await act(async () => {})
    expect(within(list()).getByRole('button', { name: /^tn-sandbox/ }).getAttribute('aria-expanded')).toBe('true')
    expect(within(list()).getByRole('link', { name: /Revisar o deploy/ })).toBeTruthy()
  })

  it('the recency choice survives switching to another chat of the column', async () => {
    const chats = [OPEN, OTHER_PROJECT]
    const view = await renderScreen({ chats })
    fireEvent.click(within(list()).getByRole('button', { name: 'Recente' }))
    expect(stateOf('panel:Pessoal').recent).toBe('12h')
    view.rerenderWith(OTHER_PROJECT.session_key)
    await act(async () => {})
    expect(within(list()).getByRole('button', { name: 'Recente' }).getAttribute('aria-pressed')).toBe('true')
  })
})

describe('the fold key when the registry arrives late', () => {
  // While the registry loads the column is ONE group (the open chat's, which never folds) and has no filter bar, so
  // nothing can be written under the provisional "panel:project:<ref>" key: there is no state to migrate.
  it('writes nothing under a provisional key while loading, and folds the other folders once it arrives', async () => {
    let resolveRegistry
    workspacesApi.fetchWorkspaces.mockReturnValue(new Promise((resolve) => { resolveRegistry = resolve }))
    await renderScreen({ chats: [OPEN, OTHER_PROJECT] })
    expect(within(list()).queryByRole('searchbox', { name: 'Buscar chat' })).toBeNull()
    fireEvent.click(within(list()).getByRole('heading', { name: /^tn-sandbox/ }))
    await act(async () => { resolveRegistry(REGISTRY) })
    expect(stateOf('panel:project:Pessoal/tn-sandbox')).toMatchObject({ query: '', collapsed: [] })
    expect(stateOf('panel:Pessoal')).toMatchObject({ query: '', collapsed: ['Pessoal/lab'] })
    expect(stateOf('Pessoal')).toMatchObject({ query: '', collapsed: [] })
    expect(within(list()).getByRole('heading', { name: /^tn-sandbox/ })).toBeTruthy()
    expect(within(list()).queryByRole('button', { name: /^tn-sandbox/ })).toBeNull()
  })
})
