// The settings of the assistant through the real shell: off on this device, the "Avisos" button that takes its place, the
// chosen robot and the default position. Only the network is a stub.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { installDialogElementStub } from '../../test/dialogElementStub.js'
import { api } from '../../services/api.js'
import { automationsApi } from '../../services/automationsApi.js'
import { chatApi } from '../../services/chatApi.js'
import { workspacesApi } from '../../services/workspacesApi.js'
import { DEFAULT_PLACE, POSITION_KEY, ROBOT_SIZE, placeToPoint, travelBounds } from './components/Assistant/assistantGeometry.js'
import { PREFS_KEY } from './components/Assistant/assistantPrefs.js'
import { PET_IDS, PET_NAMES } from './components/Pet/petShapes.js'
import { CAPABILITIES } from './modules/automations/automationsFixtures.js'
import { FakeWebSocket, frames, liveSockets, resetSockets } from './modules/chat/chatTestKit.js'
import { POLL_INTERVAL_MS } from './sessions/sessionsPoll.js'
import AppV3 from './AppV3.jsx'

installDialogElementStub()

const keyOf = (id) => `acme/site::claude::${id}`
const pathOf = (id) => `/projects/chat/${encodeURIComponent(keyOf(id))}`
const chatOf = (id, extra = {}) => ({
  session_key: keyOf(id), project_ref: 'acme/site', agent_id: 'claude', display_name: `Chat ${id}`, engine: 'chat', origin: 'v3',
  status: 'idle', live_status: 'idle', pending_permissions: 0, needs_attention: true, attention_kind: 'question',
  model: 'haiku', permission_mode: 'default', last_error: null, updated_at: 100, created_at: '2026-01-01T00:00:00Z', ...extra,
})
const REGISTRY = {
  seeded: null,
  workspaces: [{
    id: 1, key: 'acme', name: 'Acme', origin: 'seed', archived: false,
    projects: [{ id: 1, key: 'acme/site', name: 'site', origin: 'seed', archived: false, folders: [] }],
  }],
}
const REQUEST_TEXT = 'Claude está esperando você em site.'

let chats
let spoken
let observer
let requests

const advance = (ms) => act(() => vi.advanceTimersByTimeAsync(ms))
const pass = async (ms) => {
  for (let elapsed = 0; elapsed < ms; elapsed += 200) await advance(200)
}
const open = async (url) => {
  window.history.replaceState({}, '', url)
  const view = render(<AppV3 initialTheme="light" />)
  const region = document.querySelector('.v3-status-announcer')
  observer = new MutationObserver(() => {
    if (region.textContent) spoken.push(region.textContent)
  })
  observer.observe(region, { childList: true, characterData: true, subtree: true })
  await pass(800)
  return view
}
const startOff = () => window.localStorage.setItem(PREFS_KEY, JSON.stringify({ enabled: false, pet: 'auto' }))
const usePhone = () => vi.stubGlobal('matchMedia', (query) => ({
  media: query, matches: /max-width/.test(query),
  addEventListener: () => {}, removeEventListener: () => {}, addListener: () => {}, removeListener: () => {},
}))
const press = (node) => act(async () => {
  fireEvent.pointerDown(node)
  fireEvent.click(node)
})
const robot = () => screen.queryByRole('button', { name: /^Assistente/ })
const bubble = () => screen.queryByRole('region', { name: 'Aviso do assistente' })
const rail = () => screen.getByRole('navigation', { name: 'Módulos' })
const avisos = () => screen.getByRole('button', { name: /^Avisos, / })
const list = () => screen.queryByRole('dialog', { name: 'Avisos' })
const showSwitch = () => screen.getByRole('switch', { name: 'Mostrar o assistente' })
const resetButton = () => screen.getByRole('button', { name: 'Voltar para a posição padrão' })
const place = () => ({ left: parseFloat(robot().style.left), top: parseFloat(robot().style.top) })
const defaultPoint = () => placeToPoint(DEFAULT_PLACE, travelBounds({ width: window.innerWidth, height: window.innerHeight }, ROBOT_SIZE))

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(new Date('2026-01-01T12:00:00Z'))
  window.localStorage.clear()
  window.innerWidth = 1280
  window.innerHeight = 800
  chats = []
  spoken = []
  requests = vi.fn(async () => { throw new Error('offline') })
  resetSockets()
  vi.stubGlobal('fetch', requests)
  vi.stubGlobal('WebSocket', FakeWebSocket)
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })
  vi.spyOn(api, 'fetchAgents').mockResolvedValue([{ id: 'claude', nome: 'Claude', ia: 'claude' }])
  vi.spyOn(api, 'fetchOpenQuestions').mockResolvedValue([])
  vi.spyOn(api, 'fetchPersistedSessions').mockResolvedValue({})
  vi.spyOn(api, 'fetchActiveSessions').mockResolvedValue({})
  vi.spyOn(api, 'fetchNotificationSettings').mockResolvedValue({})
  vi.spyOn(api, 'fetchProjects').mockResolvedValue([])
  vi.spyOn(api, 'fetchGlobalTasks').mockResolvedValue([])
  vi.spyOn(api, 'fetchCards').mockResolvedValue([])
  vi.spyOn(api, 'fetchBoardColumns').mockResolvedValue([])
  vi.spyOn(api, 'ackSession').mockResolvedValue({})
  vi.spyOn(chatApi, 'openSession').mockResolvedValue({ status: 'idle' })
  vi.spyOn(chatApi, 'listSessions').mockImplementation(async () => chats)
  vi.spyOn(chatApi, 'listHiddenSessions').mockResolvedValue([])
  vi.spyOn(chatApi, 'listLiveSessions').mockResolvedValue({})
  vi.spyOn(chatApi, 'health').mockResolvedValue({})
  vi.spyOn(workspacesApi, 'fetchWorkspaces').mockResolvedValue(REGISTRY)
  vi.spyOn(automationsApi, 'fetchRuns').mockResolvedValue({ runs: [], next_before: null, summary: { attention: 0, active: 0 } })
  vi.spyOn(automationsApi, 'fetchCapabilities').mockResolvedValue(CAPABILITIES)
  vi.spyOn(automationsApi, 'fetchAutomations').mockResolvedValue([])
})

afterEach(() => {
  observer?.disconnect()
  cleanup()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.useRealTimers()
  window.localStorage.clear()
  window.history.replaceState({}, '', '/')
})

describe('turning the assistant off', () => {
  it('takes the robot away, puts "Avisos" with the count in the rail, writes nothing to the server and lasts', async () => {
    chats = [chatOf('a'), chatOf('b')]
    const view = await open('/settings?section=assistant')
    expect(robot()).toBeTruthy()
    expect(screen.queryByRole('button', { name: /^Avisos/ })).toBeNull()
    requests.mockClear()

    await press(showSwitch())
    expect(robot()).toBeNull()
    expect(bubble()).toBeNull()
    expect(rail().contains(avisos())).toBe(true)
    expect(avisos().getAttribute('aria-label')).toBe('Avisos, 2 novos')
    expect(avisos().textContent).toContain('2')
    expect(screen.getByText('Assistente desligado neste aparelho.')).toBeTruthy()
    const writes = requests.mock.calls.filter(([, options]) => options?.method && options.method !== 'GET')
    expect(writes).toEqual([])

    view.unmount()
    await open('/tasks')
    expect(robot()).toBeNull()
    expect(avisos()).toBeTruthy()
  })

  it('another device, with nothing stored, still has it on', async () => {
    startOff()
    window.localStorage.clear()
    await open('/tasks')
    expect(robot()).toBeTruthy()
    expect(screen.queryByRole('button', { name: /^Avisos/ })).toBeNull()
  })

  it('goes on counting and saying what arrives, with no bubble', async () => {
    startOff()
    await open('/tasks')
    expect(avisos().getAttribute('aria-label')).toBe('Avisos, 0 novos')
    chats = [chatOf('a')]
    await pass(POLL_INTERVAL_MS + 400)
    expect(avisos().getAttribute('aria-label')).toBe('Avisos, 1 novos')
    expect(spoken).toContain(REQUEST_TEXT)
    expect(bubble()).toBeNull()
  })

  it('says and counts what was already waiting when the page opens turned off', async () => {
    startOff()
    chats = [chatOf('a')]
    await open('/tasks')
    expect(avisos().getAttribute('aria-label')).toBe('Avisos, 1 novos')
    expect(spoken).toContain('1 aviso esperando você.')
  })

  it('on again: says so, and tells none of the old news', async () => {
    chats = [chatOf('z', { attention_kind: null, needs_attention: false })]
    await open('/settings?section=assistant')
    chats = [chatOf('z', { attention_kind: 'finished' }), chatOf('a')]
    await pass(POLL_INTERVAL_MS)
    expect(bubble()).toBeTruthy()
    await press(showSwitch())
    await press(showSwitch())
    await pass(1000)
    expect(robot().getAttribute('aria-label')).toContain('1 aviso')
    expect(bubble()).toBeNull()
    expect(spoken.join(' ')).toContain('Assistente ligado neste aparelho.')
  })

  it('turned off in another tab, the robot leaves this one too', async () => {
    await open('/tasks')
    startOff()
    act(() => { window.dispatchEvent(new StorageEvent('storage', { key: PREFS_KEY })) })
    expect(robot()).toBeNull()
    expect(avisos()).toBeTruthy()
  })

  it('an ignored notice stays ignored, off and on again', async () => {
    chats = [chatOf('a')]
    await open('/settings?section=assistant')
    await press(within(bubble()).getByRole('button', { name: /^Ignorar/ }))
    await press(showSwitch())
    expect(avisos().getAttribute('aria-label')).toBe('Avisos, 0 novos')
    await press(showSwitch())
    await pass(400)
    expect(robot().getAttribute('aria-label')).toContain('0 avisos')
    expect(bubble()).toBeNull()
  })
})

describe('the list of the "Avisos" button', () => {
  beforeEach(() => {
    startOff()
    chats = [chatOf('a')]
  })

  it('opens and closes with the same button, without the field for a question', async () => {
    await open('/tasks')
    await press(avisos())
    expect(list()).toBeTruthy()
    expect(list().contains(document.activeElement)).toBe(true)
    expect(avisos().getAttribute('aria-expanded')).toBe('true')
    expect(screen.queryByPlaceholderText('Pergunte algo…')).toBeNull()
    await press(avisos())
    expect(list()).toBeNull()
    expect(avisos().getAttribute('aria-expanded')).toBe('false')
  })

  it('Escape closes it, from the list and from the button, with the focus on the button', async () => {
    await open('/tasks')
    for (const from of [() => document.activeElement, avisos]) {
      await press(avisos())
      fireEvent.keyDown(from(), { key: 'Escape' })
      expect(list()).toBeNull()
      expect(document.activeElement).toBe(avisos())
    }
  })

  it('a press anywhere else closes it', async () => {
    await open('/tasks')
    await press(avisos())
    fireEvent.pointerDown(screen.getByRole('main'))
    expect(list()).toBeNull()
  })

  it('closes when the address changes, with the same button on the page', async () => {
    await open('/tasks')
    const button = avisos()
    await press(button)
    await act(async () => {
      window.history.replaceState({}, '', '/board')
      window.dispatchEvent(new PopStateEvent('popstate'))
    })
    expect(list()).toBeNull()
    expect(avisos()).toBe(button)
  })

  it('opens beside the button', async () => {
    await open('/tasks')
    avisos().getBoundingClientRect = () => ({ left: 6, top: 700, width: 72, height: 56 })
    await press(avisos())
    expect(document.querySelector('.v3-assistant__window').style.left).toBe('90px')
  })

  it('"Ir para lá" opens the chat', async () => {
    await open('/tasks')
    await press(avisos())
    await press(within(list()).getByRole('button', { name: 'Ir para lá: Chat a, site' }))
    expect(window.location.pathname).toBe(pathOf('a'))
    expect(list()).toBeNull()
  })
})

describe('on a phone', () => {
  beforeEach(() => {
    usePhone()
    startOff()
    chats = [chatOf('a'), chatOf('b')]
  })

  it('the open chat has the only "Avisos" in its header; the way there leaves the focus on the screen', async () => {
    await open('/tasks')
    expect(rail().contains(avisos())).toBe(true)
    await press(avisos())
    await press(within(list()).getByRole('button', { name: 'Ir para lá: Chat a, site' }))
    await pass(1000)
    expect(avisos().closest('.v3-chat-header')).toBeTruthy()
    expect(avisos().getAttribute('aria-label')).toBe('Avisos, 1 novos')
    expect(screen.getByRole('main').contains(document.activeElement)).toBe(true)

    await press(avisos())
    expect(within(list()).getByRole('button', { name: 'Ir para lá: Chat b, site' })).toBeTruthy()
  })

  it('the header of a terminal has it too', async () => {
    chats = []
    api.fetchAgents.mockResolvedValue([{ id: 'codex', nome: 'Codex', ia: 'codex' }])
    await open(`/projects/chat/${encodeURIComponent('acme/site::codex::t1')}`)
    expect(document.querySelector('.xterm')).toBeTruthy()
    expect(avisos().closest('.v3-chat-header')).toBeTruthy()
  })

  it('the list of chats has the only "Avisos" while it is the view on screen', async () => {
    await open(pathOf('a'))
    await press(screen.getByRole('button', { name: 'Voltar para a lista de chats' }))
    expect(avisos().closest('.v3-chat-list')).toBeTruthy()
    await press(avisos())
    expect(list()).toBeTruthy()
    await press(avisos())
    expect(document.activeElement).toBe(avisos())
    await press(within(document.querySelector('.v3-chat-list')).getByRole('link', { name: /Chat a/ }))
    expect(avisos().closest('.v3-chat-header')).toBeTruthy()
  })

  it.each([
    ['the agents could not be read', 'Não foi possível abrir esta conversa.', () => {
      api.fetchAgents.mockRejectedValue(new Error('down'))
    }, null],
    ['the conversation was not found', 'Não encontramos esta conversa.', () => {}, {}],
    ['the conversation is in the terminal', 'Esta conversa está no terminal.', () => {}, { [keyOf('x')]: {} }],
    ['the lookup is still going', null, () => {}, new Promise(() => {})],
  ])('the bar of a chat with no header has it: %s', async (_name, title, prepare, saved) => {
    chats = []
    prepare()
    await open(pathOf('x'))
    if (saved) {
      api.fetchPersistedSessions.mockReturnValue(Promise.resolve(saved))
      await act(async () => { liveSockets().at(-1).drop(4404) })
      await pass(800)
    }
    if (title) expect(screen.getByRole('heading', { level: 1, name: title })).toBeTruthy()
    else expect(screen.getByText('Abrindo a conversa…')).toBeTruthy()
    expect(avisos().closest('.v3-chat-exit')).toBeTruthy()
    // The conversation of the terminal asks first, in a modal dialog over the page.
    if (document.querySelector('dialog[open]')) return
    await press(avisos())
    expect(list()).toBeTruthy()
  })

  it('the Back of the browser closes the open list, and the focus is on the screen', async () => {
    await open('/tasks')
    await press(avisos())
    await press(within(list()).getByRole('button', { name: 'Ir para lá: Chat a, site' }))
    await pass(1000)
    await press(avisos())
    expect(list()).toBeTruthy()
    await act(async () => {
      window.history.replaceState({}, '', '/tasks')
      window.dispatchEvent(new PopStateEvent('popstate'))
    })
    await pass(1000)
    expect(list()).toBeNull()
    expect(avisos().getAttribute('aria-expanded')).toBe('false')
    expect(rail().contains(avisos())).toBe(true)
    expect(screen.getByRole('main').contains(document.activeElement)).toBe(true)
  })

  it('Escape on the button of the chat closes the list and does not interrupt the turn', async () => {
    await open(pathOf('a'))
    const socket = liveSockets().at(-1)
    const f = frames(keyOf('a'))
    await act(async () => {
      socket.open()
      socket.receive(f('replay.complete', null, { last_seq: 0 }))
      socket.receive(f('session.state', 1, { turn: 'running' }))
    })
    expect(screen.getAllByRole('button', { name: /^Interromper turno/ }).length).toBeGreaterThan(0)
    await press(avisos())
    act(() => avisos().focus())
    fireEvent.keyDown(avisos(), { key: 'Escape' })
    expect(list()).toBeNull()
    expect(socket.sent.filter((frame) => frame.type === 'interrupt')).toEqual([])
  })
})

it('above a phone the chat header has no "Avisos": the rail has it', async () => {
  startOff()
  chats = [chatOf('a')]
  await open(pathOf('a'))
  expect(document.querySelector('.v3-chat-header')).toBeTruthy()
  expect(rail().contains(avisos())).toBe(true)
})

describe('the robot of the settings', () => {
  it('offers every robot by its name only and wears the chosen one on every module', async () => {
    await open('/settings?section=assistant')
    const group = screen.getByRole('group', { name: 'Robô' })
    expect(within(group).getAllByRole('radio').map((node) => node.closest('label').textContent)).toEqual([
      'Automático (robô do produto aberto)', ...PET_IDS.map((id) => PET_NAMES[id]),
    ])
    expect(within(group).getByRole('radio', { name: /^Automático/ }).checked).toBe(true)
    expect(group.querySelector('svg')).toBeNull()

    await press(within(group).getByRole('radio', { name: 'Fin' }))
    expect(robot().getAttribute('aria-label')).toMatch(/^Assistente Fin/)
    expect(robot().querySelector('.v3-pet--fin')).toBeTruthy()
    await press(within(rail()).getByRole('button', { name: 'Board' }))
    await press(robot())
    expect(screen.getByRole('dialog', { name: 'Conversa com Fin' })).toBeTruthy()
  })

  it('goes back to the default position at once, and the button keeps the focus', async () => {
    window.localStorage.setItem(POSITION_KEY, JSON.stringify({ v: 1, x: 0, y: 0 }))
    await open('/settings?section=assistant')
    const node = robot()
    expect(place()).not.toEqual(defaultPoint())
    act(() => resetButton().focus())
    await press(resetButton())
    await pass(400)
    expect(robot()).toBe(node)
    expect(place()).toEqual(defaultPoint())
    expect(window.localStorage.getItem(POSITION_KEY)).toBeNull()
    expect(spoken).toContain('Assistente na posição padrão.')
    expect(document.activeElement).toBe(resetButton())
    expect(resetButton().getAttribute('aria-disabled')).toBe('true')
  })
})

describe('a card with questions while the assistant is off', () => {
  it('is counted and listed by "Avisos", and gets no bubble when the assistant is turned on', async () => {
    api.fetchOpenQuestions.mockResolvedValue([
      { card_id: 5, parent_id: null, titulo: 'Fix login', projeto_id: 'acme/site', count: 1, last_question_id: 8, since: 1 },
    ])
    startOff()
    await open('/settings?section=assistant')
    expect(avisos().getAttribute('aria-label')).toBe('Avisos, 1 novos')
    expect(bubble()).toBeNull()
    await press(avisos())
    expect(within(list()).getByText('Tem um card que precisa da sua atenção.')).toBeTruthy()
    expect(within(list()).getByRole('button', { name: 'Ir para lá: Fix login, site' })).toBeTruthy()
    await press(avisos())
    await press(showSwitch())
    await pass(800)
    expect(robot()).toBeTruthy()
    expect(bubble()).toBeNull()
  })
})
