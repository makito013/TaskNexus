// QA coverage of the floating assistant through the real shell: "Marcar como vista" from the real button to the list of
// notices, the first load, one failed run on Automações, and "Ignorar" across a visit to the chat.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { installDialogElementStub } from '../../test/dialogElementStub.js'
import { DASHBOARD_LIMITS, widget } from './modules/dashboard/dashboardFixtures.js'
import { api } from '../../services/api.js'
import { automationsApi } from '../../services/automationsApi.js'
import { chatApi } from '../../services/chatApi.js'
import { monitorApi } from '../../services/monitorApi.js'
import { workspacesApi } from '../../services/workspacesApi.js'
import { CAPABILITIES, automation, run } from './modules/automations/automationsFixtures.js'
import { POLL_INTERVAL_MS } from './sessions/sessionsPoll.js'
import AppV3 from './AppV3.jsx'

installDialogElementStub()

class FakeWebSocket {
  constructor() {
    this.readyState = 0
  }

  send() {}

  close() {
    this.readyState = 3
  }
}

const chatOf = (id, extra = {}) => ({
  session_key: `acme/site::claude::${id}`, project_ref: 'acme/site', agent_id: 'claude', display_name: `Chat ${id}`,
  engine: 'chat', origin: 'v3', status: 'idle', live_status: 'idle', pending_permissions: 0, needs_attention: true,
  attention_kind: 'question', model: 'haiku', permission_mode: 'default', last_error: null, updated_at: 100,
  created_at: '2026-01-01T00:00:00Z', ...extra,
})
const finishedChat = (id) => chatOf(id, { attention_kind: 'finished' })
const REGISTRY = {
  seeded: null,
  workspaces: [{
    id: 1, key: 'acme', name: 'Acme', origin: 'seed', archived: false,
    projects: [{ id: 1, key: 'acme/site', name: 'site', origin: 'seed', archived: false, folders: [] }],
  }],
}
const failedRun = (id, name, extra = {}) => run({
  id, automation_name: name, status: 'failed', project_ref: 'acme/site', started_at: 40, ended_at: 50, attention_at: 50,
  ...extra,
})

let chats
let runs
let spoken
let observer

const advance = (ms) => act(() => vi.advanceTimersByTimeAsync(ms))
// In steps: React draws only at the end of each act, so a text set and cleared within one would never reach the page.
const pass = async (ms) => {
  for (let elapsed = 0; elapsed < ms; elapsed += 200) await advance(200)
}
const settle = () => pass(800)
const open = async (url) => {
  window.history.replaceState({}, '', url)
  const view = render(<AppV3 initialTheme="light" />)
  // Every text the status region of the shell ever holds, in order.
  const region = document.querySelector('.v3-status-announcer')
  const record = () => {
    if (region.textContent) spoken.push(region.textContent)
  }
  record()
  observer = new MutationObserver(record)
  observer.observe(region, { childList: true, characterData: true, subtree: true })
  await settle()
  return view
}
const robot = () => screen.getByRole('button', { name: /^Assistente/ })
const bubble = () => screen.queryByRole('region', { name: 'Aviso do assistente' })
const talk = () => screen.getByRole('dialog', { name: /^Conversa com/ })
const press = (node) => act(async () => { fireEvent.click(node) })
const goButtons = () => within(talk()).queryAllByRole('button', { name: /^Ir para lá/ }).map((node) => node.getAttribute('aria-label'))

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(new Date('2026-01-01T12:00:00Z'))
  window.localStorage.clear()
  chats = []
  runs = []
  spoken = []
  vi.stubGlobal('WebSocket', FakeWebSocket)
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
  vi.spyOn(chatApi, 'listSessions').mockImplementation(async () => chats)
  vi.spyOn(chatApi, 'listHiddenSessions').mockResolvedValue([])
  vi.spyOn(chatApi, 'listLiveSessions').mockResolvedValue({})
  vi.spyOn(chatApi, 'health').mockResolvedValue({})
  vi.spyOn(workspacesApi, 'fetchWorkspaces').mockResolvedValue(REGISTRY)
  vi.spyOn(automationsApi, 'fetchRuns').mockImplementation(async ({ view } = {}) => ({
    runs: view ? runs.filter((item) => item.attention_at) : runs,
    next_before: null,
    summary: { attention: runs.filter((item) => item.attention_at).length, active: 0 },
  }))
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

describe('"Marcar como vista", from the button of the ended run to the list of notices', () => {
  const rowOf = (item) => ({
    kind: 'run', id: item.id, title: item.automation_name, status: item.status, origin: 'automation', agent_kind: 'claude',
    panel: 'chat', refs: { run_id: item.id, chat_session_key: `automation-chat-${item.id}` }, started_at: item.started_at,
    ended_at: item.ended_at, attention_at: item.attention_at,
  })

  beforeEach(() => {
    vi.stubGlobal('matchMedia', (query) => ({ matches: query.includes('1280'), addEventListener() {}, removeEventListener() {} }))
    runs = [failedRun('r1', 'Primeira'), failedRun('r2', 'Segunda')]
    vi.spyOn(monitorApi, 'fetchActivity').mockImplementation(async () => ({ rows: runs.map(rowOf), grids: [{ id: 'g', panel_keys: ['r1'], overflow_keys: [] }] }))
    vi.spyOn(monitorApi, 'fetchGrids').mockResolvedValue({ layouts: [widget('g', { panels: [{ kind: 'chat', ref: { run_id: 'r1' } }] })], limits: DASHBOARD_LIMITS })
    vi.spyOn(monitorApi, 'fetchSavedGrids').mockResolvedValue({ grids: [] })
  })

  // As the server does: an ack only clears the request for attention.
  const ackOnServer = () => vi.spyOn(automationsApi, 'ackRun').mockImplementation(async (id) => {
    runs = runs.map((item) => (item.id === id ? { ...item, attention_at: null } : item))
    return runs.find((item) => item.id === id)
  })
  const mark = () => press(screen.getByRole('button', { name: 'Marcar como vista' }))

  it('takes only that run out of the badge and the conversation, also after a reload, until it fails again', async () => {
    const ack = ackOnServer()
    await open('/home')
    expect(robot().textContent).toBe('2')

    await mark()
    await settle()
    expect(ack).toHaveBeenCalledWith('r1')
    expect(robot().textContent).toBe('1')
    await press(robot())
    expect(goButtons()).toEqual(['Ir para lá: Segunda, site'])

    observer.disconnect()
    cleanup()
    await open('/home')
    await advance(POLL_INTERVAL_MS)
    expect(robot().textContent).toBe('1')
    await press(robot())
    expect(goButtons()).toEqual(['Ir para lá: Segunda, site'])
    await press(robot())

    // The same run failed again: only the end moves.
    runs = runs.map((item) => (item.id === 'r1' ? { ...item, ended_at: 90, attention_at: 90 } : item))
    await advance(POLL_INTERVAL_MS)
    await settle()
    expect(robot().textContent).toBe('2')
    expect(within(bubble()).getByText('A automação “Primeira” precisa de atenção.')).toBeTruthy()
  })

  it('keeps the notice and says why when the server refuses', async () => {
    vi.spyOn(automationsApi, 'ackRun').mockRejectedValue(new Error('down'))
    await open('/home')
    await mark()
    await settle()
    expect(screen.getByText('Não consegui marcar como vista.')).toBeTruthy()
    expect(robot().textContent).toBe('2')
    expect(window.localStorage.getItem('tasknexus.v3.automations.runsSeenById')).toBeNull()
    await press(robot())
    expect(goButtons()).toHaveLength(2)
  })
})

describe('the first load', () => {
  it('neither shows nor says what had already finished, and tells once what finishes next', async () => {
    chats = [finishedChat('old')]
    await open('/tasks')
    await pass(POLL_INTERVAL_MS)
    expect(bubble()).toBeNull()
    expect(spoken).toEqual([])

    chats = [finishedChat('old'), finishedChat('new')]
    await pass(POLL_INTERVAL_MS)
    expect(within(bubble()).getByText('Claude terminou em site.')).toBeTruthy()
    expect(within(bubble()).queryByText(/^1 de/)).toBeNull()
    expect(spoken).toEqual(['Claude terminou em site.'])
  })
})

describe('one thing is told once', () => {
  it('Automações: one failed run is one bubble, one item and one announcement, next to the report of the screen', async () => {
    runs = [failedRun('r1', 'Primeira')]
    await open('/automations')
    await pass(POLL_INTERVAL_MS)
    await settle()
    expect(within(bubble()).getByText('A automação “Primeira” precisa de atenção.')).toBeTruthy()
    expect(within(bubble()).queryByText(/^1 de/)).toBeNull()
    expect(robot().textContent).toBe('1')
    expect(spoken).toEqual(['1 aviso esperando você.'])
    await press(robot())
    expect(goButtons()).toEqual(['Ir para lá: Primeira, site'])
    expect(within(talk()).getByRole('button', { name: 'Ver execuções' })).toBeTruthy()
  })
})

describe('an ignored request and a visit to its chat', () => {
  it('stays ignored after the person opens the chat and leaves without answering', async () => {
    chats = [chatOf('a')]
    await open('/tasks')
    await press(within(bubble()).getByRole('button', { name: 'Ignorar: Chat a, site' }))
    await press(robot())
    await press(within(talk()).getByRole('button', { name: 'Ir para lá: Chat a, site' }))
    await settle()
    expect(window.location.pathname).toContain('/projects/chat/')
    await advance(POLL_INTERVAL_MS)

    await press(within(screen.getByRole('navigation', { name: 'Módulos' })).getByRole('button', { name: 'Tarefas' }))
    await advance(POLL_INTERVAL_MS)
    await settle()
    expect(window.location.pathname).toBe('/tasks')
    expect(bubble()).toBeNull()
    expect(robot().textContent).toBe('')
    await press(robot())
    expect(goButtons()).toEqual(['Ir para lá: Chat a, site'])
  })
})

describe('the requests of a chat whose socket answers', () => {
  const frames = {}
  const sockets = []
  // Replays the frames of its chat a moment after it opens, as the server does.
  class ReplayingWebSocket extends FakeWebSocket {
    constructor(url) {
      super()
      this.id = /::claude::(\w+)/.exec(decodeURIComponent(url))[1]
      sockets.push(this)
      setTimeout(() => {
        if (this.readyState === 3) return
        this.readyState = 1
        this.onopen?.()
        for (const frame of frames[this.id] ?? []) this.say(frame)
        this.say({ type: 'replay.complete', seq: null, last_seq: 0 })
      }, 100)
    }

    say(frame) {
      this.onmessage?.({ data: JSON.stringify(frame) })
    }
  }
  const ask = (id, seq) => ({ type: 'permission.request', id, seq, kind: 'tool', tool_name: 'Bash', input: { command: 'ls' } })
  const waitingChat = (id) => chatOf(id, { live_status: 'awaiting_permission', pending_permissions: 1 })
  const idleChat = (id) => chatOf(id, { needs_attention: false, attention_kind: null })
  const ignoreK = () => press(within(bubble()).getByRole('button', { name: 'Ignorar: Chat k, site' }))
  const say = async (id, frame) => {
    await act(async () => { sockets.filter((socket) => socket.id === id).at(-1).say(frame) })
    await settle()
  }
  const toK = async () => {
    await press(robot())
    await press(within(talk()).getByRole('button', { name: 'Ir para lá: Chat k, site' }))
    await settle()
  }
  const toTasks = async () => {
    await press(within(screen.getByRole('navigation', { name: 'Módulos' })).getByRole('button', { name: 'Tarefas' }))
    await settle()
  }

  beforeEach(() => {
    sockets.length = 0
    frames.k = [ask('p1', 1)]
    vi.stubGlobal('WebSocket', ReplayingWebSocket)
  })

  it.each([
    ['came straight from another chat', false],
    ['passed by another screen after another chat', true],
  ])('stays ignored after an unanswered visit that %s', async (_, byTasks) => {
    chats = [idleChat('a'), waitingChat('k')]
    await open(`/projects/chat/${encodeURIComponent('acme/site::claude::a')}`)
    if (byTasks) await toTasks()
    await ignoreK()
    await toK()
    await pass(POLL_INTERVAL_MS)
    // The open chat tells its own request; only what is said after leaving matters here.
    spoken.length = 0
    await toTasks()
    await pass(12_000)
    expect(bubble()).toBeNull()
    expect(robot().textContent).toBe('')
    expect(spoken).toEqual([])
  })

  it('tells the next request when the ignored one was answered on the screen', async () => {
    chats = [waitingChat('k')]
    await open('/tasks')
    await ignoreK()
    await toK()
    await say('k', { type: 'permission.resolved', id: 'p1', seq: 2, status: 'allowed', by: 'user' })
    await say('k', ask('p2', 3))
    await toTasks()
    expect(bubble()).toBeTruthy()
    expect(robot().textContent).toBe('1')
  })

  it('says nothing about an answered request that a late read still lists', async () => {
    chats = [waitingChat('k')]
    await open('/tasks')
    await toK()
    await say('k', { type: 'permission.resolved', id: 'p1', seq: 2, status: 'allowed', by: 'user' })
    spoken.length = 0
    await toTasks()
    expect(robot().textContent).toBe('')
    chats = [idleChat('k')]
    await pass(12_000)
    expect(bubble()).toBeNull()
    expect(spoken).toEqual([])
  })
})

describe('Escape under a dialog of the shell', () => {
  it('leaves the bubble alone while the editor asks about unsaved work', async () => {
    chats = [chatOf('a')]
    await open('/automations/7')
    fireEvent.change(screen.getByLabelText('Nome da automação'), { target: { value: 'Changed' } })
    await press(within(screen.getByRole('navigation', { name: 'Módulos' })).getByRole('button', { name: 'Tarefas' }))
    const asks = document.querySelector('dialog')
    expect(asks).toBeTruthy()
    expect(bubble()).toBeTruthy()
    // With the dialog open, a key that reaches the body is not the assistant's either.
    await act(async () => { fireEvent.keyDown(document.body, { key: 'Escape' }) })
    expect(document.querySelector('dialog')).toBe(asks)
    expect(bubble()).toBeTruthy()
    // The dialog may close and hand the focus back before the key reaches the document: still not the assistant's.
    await act(async () => { fireEvent.keyDown(within(asks).getByRole('button', { name: 'Continuar editando' }), { key: 'Escape' }) })
    expect(document.querySelector('dialog')).toBeNull()
    expect(bubble()).toBeTruthy()
  })
})
