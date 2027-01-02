// The floating assistant through the real shell: its notices come from the real reads and its actions from the reports
// of the real screens; only the network is a stub.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { installDialogElementStub } from '../../test/dialogElementStub.js'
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

const KEY = 'acme/site::claude::a1'
const CHAT_PATH = `/projects/chat/${encodeURIComponent(KEY)}`
const asking = {
  session_key: KEY, project_ref: 'acme/site', agent_id: 'claude', display_name: 'Deploy', engine: 'chat', origin: 'v3',
  status: 'idle', live_status: 'idle', pending_permissions: 0, needs_attention: true, attention_kind: 'question',
  model: 'haiku', permission_mode: 'default', last_error: null, updated_at: 100, created_at: '2026-01-01T00:00:00Z',
}
const REGISTRY = {
  seeded: null,
  workspaces: [{
    id: 1, key: 'acme', name: 'Acme', origin: 'seed', archived: false,
    projects: [{ id: 1, key: 'acme/site', name: 'site', origin: 'seed', archived: false, folders: [] }],
  }],
}

let chats

const startAt = (url) => window.history.replaceState({}, '', url)
const advance = (ms) => act(() => vi.advanceTimersByTimeAsync(ms))
// In steps: React only draws, and only then starts the wait of a report, at the end of each act.
const settle = async () => {
  for (let step = 0; step < 4; step += 1) await advance(200)
}
const open = async (url) => {
  startAt(url)
  render(<AppV3 initialTheme="light" />)
  await settle()
}
const robot = () => screen.getByRole('button', { name: /^Assistente/ })
const bubble = () => screen.queryByRole('region', { name: 'Aviso do assistente' })
const talk = () => screen.getByRole('dialog', { name: /^Conversa com/ })
const press = (node) => act(async () => { fireEvent.click(node) })
const inTalk = (name) => within(talk()).getByRole('button', { name })
const inRail = (name) => within(screen.getByRole('navigation', { name: 'Módulos' })).getByRole('button', { name })

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(new Date('2026-01-01T12:00:00Z'))
  window.localStorage.clear()
  chats = []
  vi.stubGlobal('WebSocket', FakeWebSocket)
  vi.spyOn(api, 'fetchAgents').mockResolvedValue([{ id: 'claude', nome: 'Claude', ia: 'claude' }])
  vi.spyOn(api, 'fetchOpenQuestions').mockResolvedValue([])
  vi.spyOn(api, 'fetchPersistedSessions').mockResolvedValue({})
  vi.spyOn(api, 'fetchActiveSessions').mockResolvedValue({})
  vi.spyOn(api, 'fetchNotificationSettings').mockResolvedValue({})
  vi.spyOn(api, 'fetchProjects').mockResolvedValue([])
  vi.spyOn(api, 'fetchGlobalTasks').mockResolvedValue([])
  vi.spyOn(api, 'fetchCards').mockResolvedValue([])
  vi.spyOn(api, 'fetchBoardColumns').mockResolvedValue([
    { slug: 'a_fazer', label: 'A fazer', position: 0, is_done: false },
    { slug: 'feito', label: 'Feito', position: 1, is_done: true },
  ])
  vi.spyOn(api, 'ackSession').mockResolvedValue({})
  vi.spyOn(chatApi, 'listSessions').mockImplementation(async () => chats)
  vi.spyOn(chatApi, 'listHiddenSessions').mockResolvedValue([])
  vi.spyOn(chatApi, 'listLiveSessions').mockResolvedValue({})
  vi.spyOn(chatApi, 'health').mockResolvedValue({})
  vi.spyOn(workspacesApi, 'fetchWorkspaces').mockResolvedValue(REGISTRY)
  vi.spyOn(monitorApi, 'fetchGrids').mockResolvedValue({ layouts: [], limits: {} })
  vi.spyOn(automationsApi, 'fetchRuns').mockResolvedValue({ runs: [], next_before: null, summary: { attention: 0, active: 0 } })
  vi.spyOn(automationsApi, 'fetchCapabilities').mockResolvedValue(CAPABILITIES)
  vi.spyOn(automationsApi, 'fetchAutomations').mockResolvedValue([automation()])
  vi.spyOn(automationsApi, 'fetchCommands').mockResolvedValue([])
  vi.spyOn(automationsApi, 'previewCommand').mockResolvedValue({ mode: 'inline_data', text: 'x', env: null, problems: [] })
})

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.useRealTimers()
  window.localStorage.clear()
  startAt('/')
})

describe('the assistant in the v3 shell', () => {
  it('floats outside the shell and stays the same element, in the same place, on every module', async () => {
    startAt('/tasks')
    const { container } = render(<AppV3 initialTheme="light" />)
    await settle()
    const node = robot()
    expect(container.contains(node)).toBe(false)
    expect(node.getAttribute('aria-label')).toMatch(/^Assistente Tiq/)
    const before = node.getAttribute('style')
    for (const [name, pet] of [['Board', 'Navi'], ['Artefatos', 'Arti'], ['Automações', 'Volt']]) {
      await press(inRail(name))
      expect(robot()).toBe(node)
      expect(node.getAttribute('aria-label')).toContain(`Assistente ${pet}`)
      expect(node.getAttribute('style')).toBe(before)
    }
  })

  it('tells one request once, on Projetos too, and takes the person to the chat', async () => {
    chats = [asking]
    await open('/projects')
    expect(within(bubble()).getByText('Claude está esperando você em site.')).toBeTruthy()
    expect(within(bubble()).queryByText(/^1 de/)).toBeNull()
    await press(robot())
    expect(inTalk('Ver quem espera')).toBeTruthy()
    expect(within(talk()).getAllByRole('button', { name: /^Ir para lá/ })).toHaveLength(1)
    await press(inTalk('Ir para lá: Deploy, site'))
    expect(window.location.pathname).toBe(CHAT_PATH)
    await settle()
    expect(bubble()).toBeNull()
    expect(robot().textContent).toBe('')
  })

  it('takes away by itself what was answered somewhere else', async () => {
    chats = [asking]
    await open('/tasks')
    expect(bubble()).toBeTruthy()
    chats = [{ ...asking, needs_attention: false, attention_kind: null }]
    await advance(POLL_INTERVAL_MS)
    expect(bubble()).toBeNull()
    expect(robot().textContent).toBe('')
  })

  it('asks before leaving an editor with unsaved work, and gives the focus back to the robot when the person stays', async () => {
    chats = [asking]
    await open('/automations/7')
    fireEvent.change(screen.getByLabelText('Nome da automação'), { target: { value: 'Changed' } })
    await press(robot())
    await press(inTalk('Ir para lá: Deploy, site'))
    expect(window.location.pathname).toBe('/automations/7')
    const asks = document.querySelector('dialog')
    await press(within(asks).getByRole('button', { name: 'Continuar editando' }))
    await advance(1500)
    expect(window.location.pathname).toBe('/automations/7')
    expect(document.activeElement).toBe(robot())

    await press(robot())
    await press(inTalk('Ir para lá: Deploy, site'))
    await press(within(document.querySelector('dialog')).getByRole('button', { name: 'Sair e guardar rascunho' }))
    expect(window.location.pathname).toBe(CHAT_PATH)
  })

  it('goes to a failed run on its own tab, with the focus on the screen', async () => {
    automationsApi.fetchRuns.mockImplementation(async ({ view } = {}) => ({
      runs: view === 'attention' ? [] : [run({ id: 'r1', status: 'failed', ended_at: 50, project_ref: 'acme/site' })],
      next_before: null,
      summary: { attention: 0, active: 0 },
    }))
    vi.spyOn(automationsApi, 'fetchRun').mockResolvedValue(run({ id: 'r1', status: 'failed', ended_at: 50 }))
    await open('/automations')
    await press(within(bubble()).getByRole('button', { name: 'Ver: Revisar card, site' }))
    await advance(1000)
    expect(window.location.pathname).toBe('/automations/runs')
    expect(screen.getByRole('main').contains(document.activeElement)).toBe(true)
  })
})

describe('the actions the bar at the top used to have', () => {
  it('Tarefas: "Ver atrasadas" opens the filter, and does not come back when the filter changes', async () => {
    api.fetchCards.mockResolvedValue([
      { id: 1, titulo: 'Atrasado', projeto_id: 'p', status: 'a_fazer', criado_em: 1, prazo: '2020-01-01', tipo: null, descricao: null },
    ])
    await open('/tasks')
    await press(within(bubble()).getByRole('button', { name: 'Ver atrasadas' }))
    await settle()
    expect(bubble()).toBeNull()
    const filters = within(screen.getByRole('main')).getAllByRole('button', { pressed: true })
    expect(filters.some((node) => /Atrasadas/.test(node.textContent))).toBe(true)
    await press(robot())
    expect(inTalk('Ver atrasadas')).toBeTruthy()
  })

  it.each([
    ['/tasks', () => api.fetchCards],
    ['/projects', () => workspacesApi.fetchWorkspaces],
    ['/board', () => workspacesApi.fetchWorkspaces],
    ['/artifacts', () => workspacesApi.fetchWorkspaces],
    ['/automations', () => automationsApi.fetchAutomations],
  ])('%s: a failed read offers "Tentar de novo", which reads again', async (url, source) => {
    source().mockRejectedValue(new Error('down'))
    if (url === '/tasks') api.fetchGlobalTasks.mockRejectedValue(new Error('down'))
    await open(url)
    const calls = source().mock.calls.length
    await press(within(bubble()).getByRole('button', { name: 'Tentar de novo' }))
    expect(source().mock.calls.length).toBeGreaterThan(calls)
  })

  it('Automações: what waits to be tried again opens no bubble, and "Ver execuções" is in the conversation', async () => {
    automationsApi.fetchRuns.mockResolvedValue({
      runs: [run({ id: 'w', status: 'waiting_retry' })], next_before: null, summary: { attention: 0, active: 1 },
    })
    await open('/automations')
    expect(bubble()).toBeNull()
    await press(robot())
    await press(inTalk('Ver execuções'))
    expect(window.location.pathname + window.location.search).toContain('/automations/runs')
  })

  it('a routine phrase opens no bubble and is only in the conversation', async () => {
    await open('/home')
    expect(bubble()).toBeNull()
    await press(robot())
    expect(within(talk()).getByText('Fico de olho no que você escolher acompanhar.')).toBeTruthy()
    expect(within(talk()).getByText('Ninguém está esperando você agora.')).toBeTruthy()
  })
})

describe('a card with questions in the v3 shell', () => {
  const waiting = {
    card_id: 5, parent_id: null, titulo: 'Fix login', projeto_id: 'acme/site', count: 1, last_question_id: 8, since: 1,
  }
  const card = {
    id: 5, parent_id: null, titulo: 'Fix login', descricao: '', projeto_id: 'acme/site', status: 'a_fazer', position: 0,
    prioridade: null, tipo: null, prazo: null, imagens: [], anexos: [], questions: [], subcards: [], subcards_resumo: null,
  }

  it('"Ver" opens the card on the board, and closing it clears the address', async () => {
    api.fetchOpenQuestions.mockResolvedValue([waiting])
    api.fetchCards.mockResolvedValue([card])
    await open('/tasks')
    await press(within(bubble()).getByRole('button', { name: 'Ver: Fix login, site' }))
    await settle()
    await settle()
    expect(window.location.pathname + window.location.search).toBe('/board?card=5')
    const dialog = document.querySelector('dialog')
    await press(within(dialog).getByRole('button', { name: 'Cancelar' }))
    await settle()
    expect(window.location.pathname + window.location.search).toBe('/board')
    expect(document.querySelector('dialog')).toBeNull()
  })
})
