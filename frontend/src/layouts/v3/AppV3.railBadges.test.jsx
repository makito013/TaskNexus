// The badges of the module rail through the real shell: only the network, the sockets and the notifier are stubs.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, cleanup, act, fireEvent, screen } from '@testing-library/react'
import { installDialogElementStub } from '../../test/dialogElementStub.js'
import { api } from '../../services/api.js'
import { automationsApi } from '../../services/automationsApi.js'
import { chatApi } from '../../services/chatApi.js'
import { workspacesApi } from '../../services/workspacesApi.js'
import { PREFS_KEY } from './components/Assistant/assistantPrefs.js'
import { ARTIFACTS_SEEN_KEY, ERRORS_SEEN_KEY, subscribeRailSeen } from './components/ModuleRail/railSeen.js'
import { BOARD_COLUMNS, CAPABILITIES, automation, run } from './modules/automations/automationsFixtures.js'
import { RUNS_SEEN_BY_ID_KEY, RUNS_SEEN_KEY } from './modules/automations/runsSeen.js'
import { POLL_INTERVAL_MS } from './sessions/sessionsPoll.js'
import AppV3 from './AppV3.jsx'

vi.mock('../../services/notifier.js', async (importOriginal) => ({
  ...(await importOriginal()),
  createBrowserNotifier: () => ({ playSound: vi.fn(), notify: vi.fn(), setEnabled: vi.fn() }),
  installUnlockOnFirstGesture: () => () => {},
}))

installDialogElementStub()

class FakeWebSocket {
  static instances = []

  constructor(url) {
    this.url = url
    this.readyState = 0
    FakeWebSocket.instances.push(this)
  }

  send() {}

  close() {
    this.readyState = 3
  }
}

const KEY = 'acme/site::claude::a1'
const RUN_KEY = 'acme/site::claude::r9'
const CHAT_PATH = `/projects/chat/${encodeURIComponent(KEY)}`
const chat = (extra = {}) => ({
  session_key: KEY, project_ref: 'acme/site', agent_id: 'claude', display_name: 'Deploy', engine: 'chat', origin: 'v3',
  status: 'idle', live_status: 'idle', pending_permissions: 0, needs_attention: false, attention_kind: null,
  model: 'haiku', permission_mode: 'default', last_error: null, updated_at: 100, created_at: '2026-01-01T00:00:00Z', ...extra,
})
const asking = (extra = {}) => chat({ needs_attention: true, attention_kind: 'question', ...extra })
const failed = (extra = {}) => run({ id: 'r1', status: 'failed', ended_at: 50, project_ref: 'acme/site', ...extra })
// A second run, waiting for an answer in its own chat.
const runAsking = () => run({
  id: 'r2', status: 'running', project_ref: 'acme/site', attempts: [{ attempt_no: 1, agent_id: 'claude', chat_session_key: RUN_KEY }],
})
const artifact = (extra = {}) => ({
  artifact_id: 'a1', title: 'Plan', kind: 'markdown', path: 'docs/plan.md', created_by: 'agent', created_at: 100, updated_at: 100, ...extra,
})

let chats
let runs
let artifacts

const settle = () => act(() => vi.advanceTimersByTimeAsync(0))
const advance = (ms) => act(() => vi.advanceTimersByTimeAsync(ms))
const nextTick = () => advance(POLL_INTERVAL_MS)
const startAt = (url) => window.history.replaceState({}, '', url)
const goTo = async (url) => {
  await act(async () => {
    startAt(url)
    window.dispatchEvent(new PopStateEvent('popstate'))
  })
  await settle()
}
const open = async (url = '/tasks') => {
  startAt(url)
  const view = render(<AppV3 initialTheme="light" />)
  await settle()
  return view
}
const setTabHidden = async (hidden) => {
  await act(async () => {
    Object.defineProperty(document, 'hidden', { value: hidden, configurable: true })
    Object.defineProperty(document, 'visibilityState', { value: hidden ? 'hidden' : 'visible', configurable: true })
    document.dispatchEvent(new Event('visibilitychange'))
  })
  await settle()
}
// Past the throttle of the artifacts list.
const comeBack = async () => {
  await advance(2500)
  await act(async () => { window.dispatchEvent(new Event('focus')) })
  await settle()
}
const item = (label) => document.querySelector(`.v3-rail__item[aria-label^="${label}"]`)
const nameOf = (label) => item(label).getAttribute('aria-label')
const badge = (label) => item(label).querySelector('.v3-rail__badge')?.textContent ?? null
const artifactReads = () => fetch.mock.calls.filter(([url]) => String(url).startsWith('/api/artifacts'))
const answerArtifacts = async (url) => (String(url).startsWith('/api/artifacts')
  ? { ok: true, status: 200, json: async () => ({ artifacts: [...artifacts] }) }
  : { ok: true, status: 200, json: async () => ({ items: [] }) })
const forgetMarks = () => {
  window.localStorage.clear()
  const stop = subscribeRailSeen(() => {})
  window.dispatchEvent(new StorageEvent('storage', { key: null }))
  stop()
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(new Date('2026-01-01T12:00:00Z'))
  forgetMarks()
  window.innerWidth = 1440
  FakeWebSocket.instances = []
  chats = []
  runs = []
  artifacts = []
  vi.stubGlobal('WebSocket', FakeWebSocket)
  vi.stubGlobal('fetch', vi.fn(answerArtifacts))
  vi.spyOn(api, 'fetchAgents').mockResolvedValue([{ id: 'claude', nome: 'Claude', ia: 'claude' }])
  vi.spyOn(api, 'fetchPersistedSessions').mockResolvedValue({})
  vi.spyOn(api, 'fetchActiveSessions').mockResolvedValue({})
  vi.spyOn(api, 'fetchNotificationSettings').mockResolvedValue({})
  vi.spyOn(api, 'fetchProjects').mockResolvedValue([])
  vi.spyOn(api, 'fetchCards').mockResolvedValue([])
  vi.spyOn(api, 'fetchGlobalTasks').mockResolvedValue([])
  vi.spyOn(api, 'fetchBoardColumns').mockResolvedValue(BOARD_COLUMNS)
  vi.spyOn(api, 'ackSession').mockResolvedValue({})
  vi.spyOn(chatApi, 'listSessions').mockImplementation(async () => chats)
  vi.spyOn(chatApi, 'listHiddenSessions').mockResolvedValue([])
  vi.spyOn(chatApi, 'listLiveSessions').mockResolvedValue({ [KEY]: { connected: true } })
  vi.spyOn(chatApi, 'health').mockResolvedValue({})
  vi.spyOn(workspacesApi, 'fetchWorkspaces').mockResolvedValue({ seeded: null, workspaces: [] })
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
  delete document.hidden
  delete document.visibilityState
  forgetMarks()
  startAt('/')
})

describe('the question badge', () => {
  it('stays while the asking chat is open, hidden or not, and leaves once answered', async () => {
    chats = [asking()]
    await open(CHAT_PATH)
    expect(nameOf('Projetos')).toBe('Projetos e agentes, 1 pergunta')
    expect(badge('Projetos')).toBe('?')

    await setTabHidden(true)
    expect(nameOf('Projetos')).toBe('Projetos e agentes, 1 pergunta')
    await setTabHidden(false)
    await goTo('/tasks')
    await nextTick()
    expect(nameOf('Projetos')).toBe('Projetos e agentes, 1 pergunta')

    chats = [chat()]
    await nextTick()
    expect(nameOf('Projetos')).toBe('Projetos e agentes')
    expect(badge('Projetos')).toBeNull()
  })

  it('does not move when the notice is ignored in the assistant', async () => {
    chats = [asking()]
    runs = [failed()]
    await open()
    await nextTick()
    const ignore = () => screen.queryAllByRole('button', { name: /^Ignorar:/ })
    if (ignore().length === 0) fireEvent.click(screen.getByRole('button', { name: /^Assistente/ }))
    expect(ignore().length).toBeGreaterThan(0)
    while (ignore().length > 0) {
      fireEvent.click(ignore()[0])
      await settle()
      if (ignore().length === 0 && !screen.queryByRole('dialog')) {
        fireEvent.click(screen.getByRole('button', { name: /^Assistente/ }))
      }
    }
    await nextTick()
    expect(badge('Projetos')).toBe('?')
    expect(badge('Automações')).toBe('!')
  })
})

describe('the error badge', () => {
  it('wins over a question, and leaves it there once Automações was seen', async () => {
    runs = [failed(), runAsking()]
    chats = [asking({ session_key: RUN_KEY })]
    await open()
    expect(nameOf('Automações')).toBe('Automações, 1 erro, 1 pergunta')
    expect(badge('Automações')).toBe('!')

    await goTo('/automations')
    expect(badge('Automações')).toBe('?')
    await goTo('/tasks')
    expect(nameOf('Automações')).toBe('Automações, 1 pergunta')
  })

  it('stays seen after a reload, and comes back when the same run fails again', async () => {
    runs = [failed()]
    const view = await open()
    expect(badge('Automações')).toBe('!')
    await goTo('/automations')
    await goTo('/tasks')
    expect(badge('Automações')).toBeNull()

    view.unmount()
    await open()
    expect(badge('Automações')).toBeNull()
    runs = [failed({ attention_at: 900 })]
    await nextTick()
    expect(badge('Automações')).toBeNull()

    runs = [failed({ ended_at: 60 })]
    await nextTick()
    expect(badge('Automações')).toBe('!')
  })

  it('never shows for an error that arrives while Automações is on the screen', async () => {
    await open('/automations')
    const seen = []
    const observer = new MutationObserver((records) => {
      for (const record of records) {
        for (const node of record.addedNodes) if (node.classList?.contains('v3-rail__badge')) seen.push(node)
      }
    })
    observer.observe(document.body, { childList: true, subtree: true })
    runs = [failed()]
    await nextTick()
    await settle()
    observer.disconnect()
    expect(seen).toEqual([])
    expect(JSON.parse(window.localStorage.getItem(ERRORS_SEEN_KEY))).toEqual({ r1: 50 })
  })

  it('records nothing of an error that is read while the tab is hidden', async () => {
    await open('/automations')
    // The reads stay in flight until the tab is hidden: a hidden tab starts none.
    const answers = []
    automationsApi.fetchRuns.mockImplementation(() => new Promise((resolve) => answers.push(resolve)))
    await nextTick()
    await setTabHidden(true)
    await act(async () => {
      for (const answer of answers) answer({ runs: [failed()], next_before: null, summary: { attention: 0, active: 0 } })
    })
    await settle()
    expect(badge('Automações')).toBe('!')
    expect(window.localStorage.getItem(ERRORS_SEEN_KEY)).toBeNull()

    await setTabHidden(false)
    expect(badge('Automações')).toBeNull()
    expect(JSON.parse(window.localStorage.getItem(ERRORS_SEEN_KEY))).toEqual({ r1: 50 })
  })

  it('leaves the "Erros" marks and the server alone', async () => {
    runs = [failed()]
    await open()
    await goTo('/automations')
    expect(JSON.parse(window.localStorage.getItem(ERRORS_SEEN_KEY))).toEqual({ r1: 50 })
    expect(window.localStorage.getItem(RUNS_SEEN_KEY)).toBeNull()
    expect(window.localStorage.getItem(RUNS_SEEN_BY_ID_KEY)).toBeNull()
    expect(automationsApi.ackRun).not.toHaveBeenCalled()
    expect(automationsApi.triageRun).not.toHaveBeenCalled()
    expect(api.ackSession).not.toHaveBeenCalled()
  })

  it('is kept while the runs cannot be read', async () => {
    runs = [failed()]
    await open()
    automationsApi.fetchRuns.mockRejectedValue(new Error('down'))
    await nextTick()
    expect(badge('Automações')).toBe('!')
  })
})

describe('the news badge', () => {
  it('takes the first list as the baseline, and counts what an agent creates after it', async () => {
    await open()
    expect(window.localStorage.getItem(ARTIFACTS_SEEN_KEY)).toBe('0')
    artifacts = [artifact(), artifact({ artifact_id: 'a2', created_by: 'user', created_at: 200 })]
    await comeBack()
    expect(nameOf('Artefatos')).toBe('Artefatos, 1 novidade')
    expect(badge('Artefatos')).toBe('1')
    expect(item('Artefatos').querySelector('.v3-pet--happy')).toBeTruthy()
  })

  it('shows nothing of the history, nor makes a baseline out of a failed read', async () => {
    fetch.mockRejectedValue(new Error('down'))
    artifacts = [artifact()]
    await open()
    expect(window.localStorage.getItem(ARTIFACTS_SEEN_KEY)).toBeNull()
    fetch.mockImplementation(answerArtifacts)
    await comeBack()
    expect(badge('Artefatos')).toBeNull()
    expect(window.localStorage.getItem(ARTIFACTS_SEEN_KEY)).toBe('100')
  })

  it('is not marked as seen on Artefatos until a read made after entering succeeds (CA19)', async () => {
    await open()
    artifacts = [artifact()]
    await comeBack()
    expect(badge('Artefatos')).toBe('1')
    fetch.mockRejectedValue(new Error('down'))
    await goTo('/artifacts')
    await goTo('/tasks')
    expect(badge('Artefatos')).toBe('1')
    expect(window.localStorage.getItem(ARTIFACTS_SEEN_KEY)).toBe('0')
    fetch.mockImplementation(answerArtifacts)
    await goTo('/artifacts')
    await goTo('/tasks')
    expect(badge('Artefatos')).toBeNull()
    expect(window.localStorage.getItem(ARTIFACTS_SEEN_KEY)).toBe('100')
  })

  it('is kept when a later read fails', async () => {
    await open()
    artifacts = [artifact()]
    await comeBack()
    fetch.mockRejectedValue(new Error('down'))
    await comeBack()
    expect(badge('Artefatos')).toBe('1')
  })

  it('arrives with a viewer_open, without leaving the screen', async () => {
    await open()
    const [feed] = FakeWebSocket.instances.filter((socket) => socket.url.endsWith('/ws/viewer'))
    artifacts = [artifact()]
    await act(async () => {
      feed.onmessage({ data: JSON.stringify({
        type: 'viewer_open', session_key: KEY, reused: false, evicted: [],
        item: { item_id: 'i1', session_key: KEY, path: 'docs/plan.md', title: 'plan.md', kind: 'markdown', opened_by: 'agent', updated_at: 100 },
      }) })
    })
    await advance(400)
    expect(badge('Artefatos')).toBe('1')
  })

  it('is read again on entering Artefatos, leaves there, and does not come back', async () => {
    await open()
    artifacts = [artifact()]
    await comeBack()
    artifacts = [artifact(), artifact({ artifact_id: 'a2', created_at: 300 })]
    const before = artifactReads().length
    await goTo('/artifacts')
    expect(artifactReads().length).toBeGreaterThan(before)
    expect(badge('Artefatos')).toBeNull()
    await goTo('/tasks')
    expect(badge('Artefatos')).toBeNull()
    expect(window.localStorage.getItem(ARTIFACTS_SEEN_KEY)).toBe('300')
  })

  it('is not marked as seen while the tab is hidden', async () => {
    await open('/artifacts')
    await setTabHidden(true)
    artifacts = [artifact()]
    const [feed] = FakeWebSocket.instances.filter((socket) => socket.url.endsWith('/ws/viewer'))
    await act(async () => { feed.onmessage({ data: JSON.stringify({ type: 'ready' }) }) })
    await advance(400)
    expect(window.localStorage.getItem(ARTIFACTS_SEEN_KEY)).toBe('0')
    expect(badge('Artefatos')).toBe('1')
    await setTabHidden(false)
    expect(badge('Artefatos')).toBeNull()
    expect(window.localStorage.getItem(ARTIFACTS_SEEN_KEY)).toBe('100')
  })

  it('follows what another tab has seen', async () => {
    await open()
    artifacts = [artifact()]
    await comeBack()
    await act(async () => {
      window.localStorage.setItem(ARTIFACTS_SEEN_KEY, '100')
      window.dispatchEvent(new StorageEvent('storage', { key: ARTIFACTS_SEEN_KEY }))
    })
    expect(badge('Artefatos')).toBeNull()
  })
})

describe('the plain menu', () => {
  it('is chosen in Configurações, at once, with the same badges and the assistant untouched', async () => {
    chats = [asking()]
    const view = await open('/settings')
    const robot = () => screen.getByRole('button', { name: /^Assistente/ })
    expect(document.querySelectorAll('.v3-rail .v3-pet').length).toBeGreaterThan(0)
    fireEvent.click(screen.getByRole('radio', { name: 'Menu normal (ícones e nomes)' }))
    expect(document.querySelectorAll('.v3-rail .v3-pet')).toHaveLength(0)
    expect(badge('Projetos')).toBe('?')
    expect(robot().querySelector('.v3-pet')).toBeTruthy()
    expect(JSON.parse(window.localStorage.getItem(PREFS_KEY))).toMatchObject({ enabled: true, railStyle: 'plain' })

    view.unmount()
    await open()
    expect(document.querySelectorAll('.v3-rail .v3-pet')).toHaveLength(0)
    expect(badge('Projetos')).toBe('?')
  })
})

// QA: acceptance criteria that had no test through the shell.
const openAssistant = () => {
  if (screen.queryAllByRole('button', { name: /^Ver: / }).length === 0) {
    fireEvent.click(screen.getByRole('button', { name: /^Assistente/ }))
  }
}
const watchBadges = () => {
  const added = []
  const observer = new MutationObserver((records) => {
    for (const record of records) {
      for (const node of record.addedNodes) if (node.classList?.contains('v3-rail__badge')) added.push(node)
    }
  })
  observer.observe(document.body, { childList: true, subtree: true })
  return { added, stop: () => observer.disconnect() }
}
const viewerReady = async () => {
  const [feed] = FakeWebSocket.instances.filter((socket) => socket.url.endsWith('/ws/viewer'))
  await act(async () => { feed.onmessage({ data: JSON.stringify({ type: 'ready' }) }) })
  await advance(400)
}

describe('QA: requests of every kind', () => {
  it.each([
    ['a pending permission after the ack', { pending_permissions: 1 }],
    ['a live wait for approval', { live_status: 'awaiting_permission' }],
  ])('keeps the question for %s, until it is answered elsewhere (CA07)', async (_name, extra) => {
    chats = [chat(extra)]
    await open(CHAT_PATH)
    await goTo('/tasks')
    await nextTick()
    expect(badge('Projetos')).toBe('?')
    chats = [chat()]
    await nextTick()
    expect(badge('Projetos')).toBeNull()
  })

  it('counts two requests with the number on the badge (CA05)', async () => {
    chats = [asking(), asking({ session_key: 'acme/site::claude::b2' })]
    await open()
    expect(badge('Projetos')).toBe('?2')
    expect(nameOf('Projetos')).toBe('Projetos e agentes, 2 perguntas')
  })
})

describe('QA: seeing errors', () => {
  it.each(['/automations/runs', '/automations/activity', '/automations/new'])('marks them seen on %s too (CA10)', async (url) => {
    runs = [failed()]
    await open()
    await goTo(url)
    expect(badge('Automações')).toBeNull()
    await goTo('/tasks')
    expect(badge('Automações')).toBeNull()
  })

  it('marks them seen through "Ver" of the assistant (CA10)', async () => {
    runs = [failed()]
    await open()
    await nextTick()
    openAssistant()
    fireEvent.click(screen.getAllByRole('button', { name: /^Ver: / })[0])
    await settle()
    expect(window.location.pathname).toBe('/automations/runs')
    await goTo('/tasks')
    expect(badge('Automações')).toBeNull()
  })

  it('keeps the "!" of an error read on another screen while the tab was hidden (CA11)', async () => {
    await open()
    const answers = []
    automationsApi.fetchRuns.mockImplementation(() => new Promise((resolve) => answers.push(resolve)))
    await nextTick()
    await setTabHidden(true)
    await act(async () => {
      for (const answer of answers) answer({ runs: [failed()], next_before: null, summary: { attention: 0, active: 0 } })
    })
    await settle()
    automationsApi.fetchRuns.mockImplementation(async () => ({ runs: [failed()], next_before: null, summary: { attention: 0, active: 0 } }))
    await setTabHidden(false)
    await nextTick()
    expect(badge('Automações')).toBe('!')
    expect(window.localStorage.getItem(ERRORS_SEEN_KEY)).toBeNull()
  })

  it('shows no "!" for a failure already marked as seen in "Erros" (CA13)', async () => {
    window.localStorage.setItem(RUNS_SEEN_BY_ID_KEY, JSON.stringify({ r1: 50 }))
    window.dispatchEvent(new StorageEvent('storage', { key: RUNS_SEEN_BY_ID_KEY }))
    runs = [failed()]
    await open()
    await nextTick()
    expect(badge('Automações')).toBeNull()
    expect(nameOf('Automações')).toBe('Automações')
  })

  it('follows what another tab has seen (CA15)', async () => {
    runs = [failed()]
    await open()
    expect(badge('Automações')).toBe('!')
    await act(async () => {
      window.localStorage.setItem(ERRORS_SEEN_KEY, JSON.stringify({ r1: 50 }))
      window.dispatchEvent(new StorageEvent('storage', { key: ERRORS_SEEN_KEY }))
    })
    expect(badge('Automações')).toBeNull()
  })

  it('records nothing from a failed first read, and lights once it can be read (CA19)', async () => {
    automationsApi.fetchRuns.mockRejectedValue(new Error('down'))
    await open('/automations')
    expect(window.localStorage.getItem(ERRORS_SEEN_KEY)).toBeNull()
    await goTo('/tasks')
    automationsApi.fetchRuns.mockImplementation(async () => ({ runs: [failed()], next_before: null, summary: { attention: 0, active: 0 } }))
    await nextTick()
    expect(badge('Automações')).toBe('!')
  })

  it('keeps working when the storage refuses every write (RNF04)', async () => {
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('denied') })
    runs = [failed()]
    await open()
    expect(badge('Automações')).toBe('!')
    await goTo('/automations')
    await goTo('/tasks')
    expect(badge('Automações')).toBeNull()
    artifacts = [artifact()]
    await comeBack()
    expect(badge('Artefatos')).toBe('1')
  })
})

describe('QA: seeing news', () => {
  it('never shows for an artifact that arrives while Artefatos is on the screen (CA14)', async () => {
    await open('/artifacts')
    const watch = watchBadges()
    artifacts = [artifact()]
    await comeBack()
    watch.stop()
    expect(watch.added).toEqual([])
    expect(window.localStorage.getItem(ARTIFACTS_SEEN_KEY)).toBe('100')
  })

  it('keeps the badge of an artifact read on another screen while the tab was hidden (CA14)', async () => {
    await open()
    await setTabHidden(true)
    artifacts = [artifact()]
    await viewerReady()
    await setTabHidden(false)
    await comeBack()
    expect(badge('Artefatos')).toBe('1')
    expect(window.localStorage.getItem(ARTIFACTS_SEEN_KEY)).toBe('0')
  })

  it('shows up when the tab becomes visible again (CA18)', async () => {
    await open()
    await setTabHidden(true)
    artifacts = [artifact()]
    await advance(2500)
    await setTabHidden(false)
    expect(badge('Artefatos')).toBe('1')
  })

  it('counts every client, and not an edit of what was seen (CA17)', async () => {
    artifacts = [artifact()]
    await open()
    artifacts = [
      artifact({ updated_at: 900, title: 'Plan v2' }),
      artifact({ artifact_id: 'a2', cliente_id: 'c1', created_at: 200 }),
      artifact({ artifact_id: 'a3', cliente_id: 'c2', created_at: 300 }),
    ]
    await comeBack()
    expect(badge('Artefatos')).toBe('2')
    expect(artifactReads().every(([url]) => !String(url).includes('cliente_id'))).toBe(true)
  })

  it('stays seen after a reload (CA15)', async () => {
    const view = await open()
    artifacts = [artifact()]
    await comeBack()
    await goTo('/artifacts')
    view.unmount()
    await open()
    expect(badge('Artefatos')).toBeNull()
  })
})

describe('QA: the assistant notices', () => {
  it('keep their count after the "!" of the menu was seen (CA13)', async () => {
    runs = [failed()]
    await open()
    await nextTick()
    const count = () => screen.getByRole('button', { name: /^Assistente/ }).getAttribute('aria-label').match(/(\d+) avisos?\./)[1]
    const before = count()
    expect(before).toBe('1')
    await goTo('/automations')
    await goTo('/tasks')
    await nextTick()
    expect(badge('Automações')).toBeNull()
    expect(count()).toBe(before)
  })
})
