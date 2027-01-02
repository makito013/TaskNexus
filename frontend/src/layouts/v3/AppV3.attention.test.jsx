// The one list of notices through the real shell: the reads, the sound and the browser notification are the real ones,
// only the network and the notifier are stubs. The screen of Tarefas is replaced by a probe of useAttention().
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, cleanup, act } from '@testing-library/react'
import { installDialogElementStub } from '../../test/dialogElementStub.js'
import { api } from '../../services/api.js'
import { automationsApi } from '../../services/automationsApi.js'
import { chatApi } from '../../services/chatApi.js'
import { workspacesApi } from '../../services/workspacesApi.js'
import { BOARD_COLUMNS, CAPABILITIES, automation, run } from './modules/automations/automationsFixtures.js'
import { RUNS_SEEN_KEY, writeSeenAt } from './modules/automations/runsSeen.js'
import { POLL_INTERVAL_MS } from './sessions/sessionsPoll.js'
import AppV3 from './AppV3.jsx'

const probe = vi.hoisted(() => ({ attention: null }))
const notifier = vi.hoisted(() => ({ playSound: vi.fn(), notify: vi.fn(), setEnabled: vi.fn() }))

vi.mock('./modules/tasks/TasksScreen.jsx', async () => {
  const { useAttention } = await import('./sessions/useAttention.js')
  return {
    default: function AttentionProbe() {
      probe.attention = useAttention()
      return <h1>Tarefas</h1>
    },
  }
})
// The real chat screen, probed too: only from there the open conversation can be seen off the list.
vi.mock('./modules/chat/ChatScreen.jsx', async (importOriginal) => {
  const { default: ChatScreen } = await importOriginal()
  const { useAttention } = await import('./sessions/useAttention.js')
  return {
    default: function ProbedChatScreen(props) {
      probe.attention = useAttention()
      return <ChatScreen {...props} />
    },
  }
})
vi.mock('../../services/notifier.js', async (importOriginal) => ({
  ...(await importOriginal()),
  createBrowserNotifier: () => notifier,
  installUnlockOnFirstGesture: () => () => {},
}))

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
const OTHER_KEY = 'acme/site::claude::b2'
const CHAT_PATH = `/projects/chat/${encodeURIComponent(KEY)}`
const chat = (extra = {}) => ({
  session_key: KEY, project_ref: 'acme/site', agent_id: 'claude', display_name: 'Deploy', engine: 'chat', origin: 'v3',
  status: 'idle', live_status: 'idle', pending_permissions: 0, needs_attention: false, attention_kind: null,
  model: 'haiku', permission_mode: 'default', last_error: null, updated_at: 100, created_at: '2026-01-01T00:00:00Z', ...extra,
})
const asking = (extra = {}) => chat({ needs_attention: true, attention_kind: 'question', ...extra })
const failed = (extra = {}) => run({ id: 'r1', status: 'failed', ended_at: 50, project_ref: 'acme/site', ...extra })
const REGISTRY = {
  seeded: null,
  workspaces: [{
    id: 1, key: 'acme', name: 'Acme', origin: 'seed', archived: false,
    projects: [{ id: 1, key: 'acme/site', name: 'site', origin: 'seed', archived: false, folders: [] }],
  }],
}

let chats
let runs

const settle = () => act(() => vi.advanceTimersByTimeAsync(0))
const nextTick = () => act(() => vi.advanceTimersByTimeAsync(POLL_INTERVAL_MS))
const startAt = (url) => window.history.replaceState({}, '', url)
const goTo = async (url) => {
  await act(async () => {
    startAt(url)
    window.dispatchEvent(new PopStateEvent('popstate'))
  })
  await settle()
}
const open = async () => {
  startAt('/tasks')
  render(<AppV3 initialTheme="light" />)
  await settle()
}
const items = () => probe.attention.items
const ids = () => items().map((item) => item.id)

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(new Date('2026-01-01T12:00:00Z'))
  window.localStorage.clear()
  probe.attention = null
  for (const stub of Object.values(notifier)) stub.mockClear()
  chats = [asking()]
  runs = [failed()]
  vi.stubGlobal('WebSocket', FakeWebSocket)
  vi.spyOn(api, 'fetchAgents').mockResolvedValue([{ id: 'claude', nome: 'Claude', ia: 'claude' }])
  vi.spyOn(api, 'fetchOpenQuestions').mockResolvedValue([])
  vi.spyOn(api, 'fetchPersistedSessions').mockResolvedValue({})
  vi.spyOn(api, 'fetchActiveSessions').mockResolvedValue({})
  vi.spyOn(api, 'fetchNotificationSettings').mockResolvedValue({})
  vi.spyOn(api, 'fetchProjects').mockResolvedValue([])
  vi.spyOn(api, 'fetchCards').mockResolvedValue([])
  vi.spyOn(api, 'fetchBoardColumns').mockResolvedValue(BOARD_COLUMNS)
  vi.spyOn(api, 'ackSession').mockResolvedValue({})
  vi.spyOn(chatApi, 'listSessions').mockImplementation(async () => chats)
  vi.spyOn(chatApi, 'listHiddenSessions').mockResolvedValue([])
  vi.spyOn(chatApi, 'listLiveSessions').mockResolvedValue({})
  vi.spyOn(chatApi, 'health').mockResolvedValue({})
  vi.spyOn(workspacesApi, 'fetchWorkspaces').mockResolvedValue(REGISTRY)
  vi.spyOn(automationsApi, 'fetchRuns').mockImplementation(async ({ view } = {}) => ({
    runs: view === 'attention' ? [] : runs, next_before: null, summary: { attention: 0, active: 0 },
  }))
  vi.spyOn(automationsApi, 'fetchCapabilities').mockResolvedValue(CAPABILITIES)
  vi.spyOn(automationsApi, 'fetchAutomations').mockResolvedValue([automation()])
  vi.spyOn(automationsApi, 'ackRun').mockResolvedValue({})
  vi.spyOn(automationsApi, 'triageRun').mockResolvedValue({})
})

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.useRealTimers()
  window.localStorage.clear()
  startAt('/')
})

describe('the one list of notices in the v3 shell', () => {
  it('on Tarefas, lists an asking chat and a failed run with product, project, agent, name and destination', async () => {
    await open()
    expect(items()).toEqual([
      expect.objectContaining({
        id: `chat:${KEY}`, type: 'request', product: 'projects', projectName: 'site', agentName: 'Claude',
        name: 'Deploy', target: CHAT_PATH,
      }),
      expect.objectContaining({
        id: 'run:r1', type: 'problem', product: 'automations', projectName: 'site', agentName: 'claude',
        name: 'Revisar card', target: '/automations/runs?run=r1',
      }),
    ])
  })

  it('never acks, triages or marks as seen, and takes what was resolved elsewhere off on the next read', async () => {
    await open()
    await nextTick()
    expect(window.localStorage.getItem(RUNS_SEEN_KEY)).toBeNull()
    chats = [chat()]
    runs = [failed({ triage: 'done' })]
    await nextTick()
    expect(items()).toEqual([])
    expect(api.ackSession).not.toHaveBeenCalled()
    expect(automationsApi.ackRun).not.toHaveBeenCalled()
    expect(automationsApi.triageRun).not.toHaveBeenCalled()
  })

  it('sounds and notifies once for a chat that starts asking, and never for a failed run', async () => {
    chats = [chat()]
    runs = []
    await open()
    runs = [failed()]
    await nextTick()
    expect(ids()).toEqual(['run:r1'])
    expect(notifier.playSound).not.toHaveBeenCalled()
    expect(notifier.notify).not.toHaveBeenCalled()

    chats = [asking()]
    await nextTick()
    await nextTick()
    await goTo('/projects')
    await nextTick()
    await goTo('/tasks')
    expect(ids()).toEqual([`chat:${KEY}`, 'run:r1'])
    expect(notifier.playSound).toHaveBeenCalledTimes(1)
    expect(notifier.notify).toHaveBeenCalledTimes(1)
  })

  it('lists in silence a chat already asking on the first read', async () => {
    await open()
    await nextTick()
    expect(ids()).toContain(`chat:${KEY}`)
    expect(notifier.playSound).not.toHaveBeenCalled()
    expect(notifier.notify).not.toHaveBeenCalled()
  })

  it('lists without sound a chat that starts asking in quiet hours', async () => {
    api.fetchNotificationSettings.mockResolvedValue({
      quiet_hours_enabled: true, quiet_hours_start: '11:00', quiet_hours_end: '13:00', server_utc_offset_minutes: 0,
    })
    chats = [chat()]
    await open()
    chats = [asking()]
    await nextTick()
    expect(ids()).toContain(`chat:${KEY}`)
    expect(notifier.playSound).not.toHaveBeenCalled()
  })

  it('drops an error marked as seen without a reload', async () => {
    await open()
    act(() => writeSeenAt(50))
    expect(ids()).toEqual([`chat:${KEY}`])
  })

  it('drops the errors seen on the "Erros" tab of Automações', async () => {
    await open()
    expect(ids()).toContain('run:r1')
    await goTo('/automations/runs?view=errors')
    await nextTick()
    await goTo('/tasks')
    expect(window.localStorage.getItem(RUNS_SEEN_KEY)).toBe('50')
    expect(ids()).toEqual([`chat:${KEY}`])
  })

  it('keeps the chats while the runs cannot be read, and says which source failed', async () => {
    await open()
    automationsApi.fetchRuns.mockRejectedValue(new Error('down'))
    await nextTick()
    expect(ids()).toEqual([`chat:${KEY}`, 'run:r1'])
    expect(probe.attention.sources).toEqual({ chats: 'ready', terminals: 'ready', runs: 'failed', cards: 'ready' })
  })

  it('keeps the runs while the chats cannot be read', async () => {
    chatApi.listSessions.mockRejectedValue(new Error('down'))
    await open()
    expect(ids()).toEqual(['run:r1'])
    expect(probe.attention.sources).toMatchObject({ chats: 'failed', runs: 'ready' })
  })

  it('shows a run and its own chat once', async () => {
    runs = [failed({ attempts: [{ attempt_no: 1, agent_id: 'claude', chat_session_key: KEY }] })]
    await open()
    expect(items()).toEqual([expect.objectContaining({ id: `chat:${KEY}`, type: 'request', product: 'automations' })])
  })

  it('keeps order and reference while waiting chats get newer events, and after opening one and leaving', async () => {
    chats = [chat(), chat({ session_key: OTHER_KEY, updated_at: 200 })]
    runs = []
    await open()
    chats = [asking(), asking({ session_key: OTHER_KEY, updated_at: 200 })]
    await nextTick()
    const before = items()
    expect(ids()).toEqual([`chat:${KEY}`, `chat:${OTHER_KEY}`])

    chats = [asking({ updated_at: 900 }), asking({ session_key: OTHER_KEY, updated_at: 200 })]
    await nextTick()
    expect(items()).toBe(before)

    const sounds = notifier.playSound.mock.calls.length
    const notifications = notifier.notify.mock.calls.length
    await goTo(CHAT_PATH)
    await nextTick()
    expect(ids()).toEqual([`chat:${OTHER_KEY}`])
    await goTo('/tasks')
    await nextTick()
    expect(items()).toEqual(before)
    expect(notifier.playSound).toHaveBeenCalledTimes(sounds)
    expect(notifier.notify).toHaveBeenCalledTimes(notifications)
  })
})

describe('the one list of notices: terminal sessions', () => {
  const PTY_KEY = 'acme/site::codex::p1'
  const waiting = { needs_attention: true, attention_kind: 'question', display_name: null }

  it('keeps a terminal that asks through a failed read, and sounds only once', async () => {
    chats = []
    runs = []
    await open()
    api.fetchPersistedSessions.mockResolvedValue({ [PTY_KEY]: waiting })
    await nextTick()
    api.fetchPersistedSessions.mockRejectedValue(new Error('down'))
    await nextTick()
    expect(ids()).toEqual([`chat:${PTY_KEY}`])
    expect(probe.attention.sources).toMatchObject({ chats: 'ready', terminals: 'failed' })
    api.fetchPersistedSessions.mockResolvedValue({ [PTY_KEY]: waiting })
    await nextTick()
    await nextTick()
    expect(ids()).toEqual([`chat:${PTY_KEY}`])
    expect(notifier.playSound).toHaveBeenCalledTimes(1)
    expect(notifier.notify).toHaveBeenCalledTimes(1)
  })

  it('drops a hidden chat taken to the terminal once it was seen there', async () => {
    chats = []
    runs = []
    const hiddenChat = chat({ needs_attention: true, attention_kind: 'finished', origin: 'imported_from_pty', automation_run_id: 'gone' })
    chatApi.listHiddenSessions.mockResolvedValue([hiddenChat])
    api.fetchPersistedSessions.mockResolvedValue({ [KEY]: { needs_attention: true, attention_kind: 'finished' } })
    await open()
    expect(items()).toEqual([expect.objectContaining({ id: `chat:${KEY}`, type: 'done', product: 'automations' })])
    chatApi.listHiddenSessions.mockResolvedValue([{ ...hiddenChat, needs_attention: false, attention_kind: null }])
    api.fetchPersistedSessions.mockResolvedValue({ [KEY]: { needs_attention: false, attention_kind: null } })
    await nextTick()
    expect(items()).toEqual([])
  })
})
