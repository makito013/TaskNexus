// QA of the settings card: the gaps left by AppV3.assistantOff.test.jsx. Same harness: only the network is a stub.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { installDialogElementStub } from '../../test/dialogElementStub.js'
import { api } from '../../services/api.js'
import { automationsApi } from '../../services/automationsApi.js'
import { chatApi } from '../../services/chatApi.js'
import { workspacesApi } from '../../services/workspacesApi.js'
import { DEFAULT_PLACE, POSITION_KEY, ROBOT_SIZE, placeToPoint, travelBounds } from './components/Assistant/assistantGeometry.js'
import { PREFS_KEY } from './components/Assistant/assistantPrefs.js'
import { CAPABILITIES, automation } from './modules/automations/automationsFixtures.js'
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
  vi.spyOn(automationsApi, 'fetchAutomations').mockResolvedValue([automation()])
  vi.spyOn(automationsApi, 'fetchCommands').mockResolvedValue([])
  vi.spyOn(automationsApi, 'previewCommand').mockResolvedValue({ mode: 'inline_data', text: 'x', env: null, problems: [] })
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

// A phone whose width can change while the page is open.
const useResizableScreen = (initial) => {
  let narrow = initial
  const listeners = new Set()
  vi.stubGlobal('matchMedia', (query) => ({
    media: query,
    get matches() { return narrow && /max-width/.test(query) },
    addEventListener: (_type, listener) => listeners.add({ query, listener }),
    removeEventListener: (_type, listener) => listeners.forEach((entry) => entry.listener === listener && listeners.delete(entry)),
    addListener: () => {},
    removeListener: () => {},
  }))
  return (next) => act(async () => {
    narrow = next
    window.innerWidth = next ? 375 : 1280
    for (const { query, listener } of [...listeners]) listener({ matches: next && /max-width/.test(query) })
    window.dispatchEvent(new Event('resize'))
  })
}
// A click from the keyboard: no pointer event comes before it.
const keyboardClick = (node) => act(async () => {
  node.focus()
  fireEvent.click(node)
})
const refuse = (method) => vi.spyOn(Storage.prototype, method).mockImplementation(() => { throw new Error('denied') })
const goTo = (name) => press(within(rail()).getByRole('button', { name }))
const runningTurn = async (id) => {
  const socket = liveSockets().at(-1)
  const f = frames(keyOf(id))
  await act(async () => {
    socket.open()
    socket.receive(f('replay.complete', null, { last_seq: 0 }))
    socket.receive(f('session.state', 1, { turn: 'running' }))
  })
  return socket
}

describe('the switch, with the window open and from the keyboard', () => {
  it('turning off closes the conversation of the robot and leaves the focus on the switch', async () => {
    await open('/settings?section=assistant')
    await press(robot())
    await keyboardClick(showSwitch())
    expect(document.querySelector('.v3-assistant__window')).toBeNull()
    expect(document.activeElement).toBe(showSwitch())
    expect(avisos().getAttribute('aria-expanded')).toBe('false')
  })

  it('turning on closes the list and takes the "Avisos" button away', async () => {
    startOff()
    await open('/settings?section=assistant')
    await press(avisos())
    await keyboardClick(showSwitch())
    expect(document.querySelector('.v3-assistant__window')).toBeNull()
    expect(screen.queryByRole('button', { name: /^Avisos/ })).toBeNull()
    expect(robot().getAttribute('aria-expanded')).toBe('false')
    expect(document.activeElement).toBe(showSwitch())
  })
})

describe('what arrives while it is off', () => {
  it('raises no bubble when it is turned on again, and what arrives after that does', async () => {
    startOff()
    chats = [chatOf('z', { attention_kind: null, needs_attention: false })]
    await open('/settings?section=assistant')
    chats = [chatOf('z', { attention_kind: 'finished' }), chatOf('a')]
    await pass(POLL_INTERVAL_MS + 400)
    expect(spoken.join(' ')).toContain(REQUEST_TEXT)

    await press(showSwitch())
    await pass(1000)
    expect(bubble()).toBeNull()
    expect(robot().getAttribute('aria-label')).toContain('1 aviso')

    chats = [...chats, chatOf('b')]
    await pass(POLL_INTERVAL_MS + 400)
    expect(bubble()).toBeTruthy()
  })

  it('a notice ignored in the list stays ignored through on and off, and the focus is not lost', async () => {
    startOff()
    chats = [chatOf('a')]
    await open('/settings?section=assistant')
    await press(avisos())
    await press(within(list()).getByRole('button', { name: /^Ignorar/ }))
    expect(document.activeElement).not.toBe(document.body)
    expect(avisos().getAttribute('aria-label')).toBe('Avisos, 0 novos')

    await press(showSwitch())
    await pass(POLL_INTERVAL_MS + 400)
    expect(bubble()).toBeNull()
    await press(showSwitch())
    expect(avisos().getAttribute('aria-label')).toBe('Avisos, 0 novos')
  })
})

describe('a browser that refuses to save, through the shell', () => {
  const warning = () => screen.queryByRole('alert')

  it('the switch holds while the page is open and is forgotten by a reload', async () => {
    const denied = refuse('setItem')
    const view = await open('/settings?section=assistant')
    await press(showSwitch())
    expect(robot()).toBeNull()
    expect(warning().textContent).toBe('Este navegador não salvou a escolha. Ela vale até você recarregar.')

    await goTo('Board')
    expect(robot()).toBeNull()
    expect(avisos()).toBeTruthy()

    view.unmount()
    denied.mockRestore()
    await open('/settings?section=assistant')
    expect(robot()).toBeTruthy()
    expect(warning()).toBeNull()
  })

  it('the warning goes away once the choice is kept', async () => {
    const denied = refuse('setItem')
    await open('/settings?section=assistant')
    await press(showSwitch())
    expect(warning()).toBeTruthy()
    denied.mockRestore()
    await press(showSwitch())
    expect(warning()).toBeNull()
  })

  it('the theme applies, and its own section says it was not kept', async () => {
    refuse('setItem')
    await open('/settings')
    await press(screen.getByRole('radio', { name: 'Escuro' }))
    expect(document.documentElement.dataset.theme).toBe('dark')
    expect(within(screen.getByRole('region', { name: 'Geral' })).getByRole('alert')).toBeTruthy()
    await goTo('Board')
    expect(document.documentElement.dataset.theme).toBe('dark')
  })

  it('a position that cannot be erased still goes back to the default, and says it was not kept', async () => {
    window.localStorage.setItem(POSITION_KEY, JSON.stringify({ v: 1, x: 0, y: 0 }))
    refuse('removeItem')
    await open('/settings?section=assistant')
    await press(resetButton())
    expect(place()).toEqual(defaultPoint())
    expect(warning()).toBeTruthy()
  })
})

describe('the default position, around the switch', () => {
  it('reset while off: the robot is born at the default place', async () => {
    startOff()
    window.localStorage.setItem(POSITION_KEY, JSON.stringify({ v: 1, x: 0, y: 0 }))
    await open('/settings?section=assistant')
    await press(resetButton())
    await press(showSwitch())
    expect(place()).toEqual(defaultPoint())
  })

  it('with nothing to reset, the button announces nothing', async () => {
    await open('/settings?section=assistant')
    await press(resetButton())
    await pass(400)
    expect(spoken).not.toContain('Assistente na posição padrão.')
  })
})

it('an editor with unsaved work asks first, and staying puts the focus back on "Avisos"', async () => {
  startOff()
  chats = [chatOf('a')]
  await open('/automations/7')
  fireEvent.change(screen.getByLabelText('Nome da automação'), { target: { value: 'Changed' } })
  await press(avisos())
  await press(within(list()).getByRole('button', { name: 'Ir para lá: Chat a, site' }))
  expect(window.location.pathname).toBe('/automations/7')
  await press(screen.getByRole('button', { name: 'Continuar editando' }))
  await pass(1600)
  expect(window.location.pathname).toBe('/automations/7')
  expect(document.activeElement).toBe(avisos())
})

describe('the list on a phone', () => {
  beforeEach(() => {
    startOff()
    chats = [chatOf('a')]
  })

  it('Escape from inside the list closes it, keeps the turn running and goes back to the button', async () => {
    useResizableScreen(true)
    window.innerWidth = 375
    await open(pathOf('a'))
    const socket = await runningTurn('a')
    await press(avisos())
    expect(list().contains(document.activeElement)).toBe(true)
    fireEvent.keyDown(document.activeElement, { key: 'Escape' })
    expect(list()).toBeNull()
    expect(document.activeElement).toBe(avisos())
    expect(socket.sent.filter((frame) => frame.type === 'interrupt')).toEqual([])
  })

  it('a press inside keeps it open, a press outside closes it, and the button opens it again', async () => {
    useResizableScreen(true)
    window.innerWidth = 375
    await open('/tasks')
    await press(avisos())
    fireEvent.pointerDown(list())
    expect(list()).toBeTruthy()
    fireEvent.pointerDown(screen.getByRole('main'))
    expect(list()).toBeNull()
    await press(avisos())
    expect(list()).toBeTruthy()
  })

  it('a change of width swaps the button: there is still only one, the open list closes and the focus goes to it', async () => {
    const setNarrow = useResizableScreen(false)
    await open(pathOf('a'))
    for (const narrow of [true, false]) {
      await press(avisos())
      expect(list()).toBeTruthy()
      await setNarrow(narrow)
      expect(document.querySelectorAll('[data-notices-button]')).toHaveLength(1)
      expect(Boolean(avisos().closest('.v3-chat-header'))).toBe(narrow)
      expect(list()).toBeNull()
      expect(avisos().getAttribute('aria-expanded')).toBe('false')
      expect(document.activeElement).toBe(avisos())
    }
  })
})

// The same address, another button: the server refuses the conversation and the header gives way to the bar.
describe('a phone, when the header of the chat becomes its bar', () => {
  beforeEach(async () => {
    startOff()
    chats = []
    useResizableScreen(true)
    window.innerWidth = 375
    await open(pathOf('x'))
    expect(avisos().closest('.v3-chat-header')).toBeTruthy()
  })

  const refuseTheChat = async () => {
    await act(async () => { liveSockets().at(-1).drop(4404) })
    await pass(800)
    expect(avisos().closest('.v3-chat-exit')).toBeTruthy()
    expect(document.querySelectorAll('[data-notices-button]')).toHaveLength(1)
  }

  it('an open list closes with its button, and the focus goes to the one on screen', async () => {
    await press(avisos())
    await refuseTheChat()
    expect(list()).toBeNull()
    expect(document.activeElement).toBe(avisos())
  })

  it('the focus left on the button does not fall on the body', async () => {
    act(() => avisos().focus())
    await refuseTheChat()
    expect(document.activeElement).not.toBe(document.body)
    expect(document.activeElement).toBe(avisos())
  })
})
