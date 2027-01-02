// Opening a chat through the real shell (card 438): when the transition runs, the screen it ends on, and where the
// browser's back leads. The network is a stub; jsdom has no View Transitions and no layout, so both are given here.
import { forwardRef, useEffect, useRef } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { installDialogElementStub } from '../../test/dialogElementStub.js'
import { resetNotifiedLedger } from '../../utils/notifiedLedger.js'
import { api } from '../../services/api.js'
import { automationsApi } from '../../services/automationsApi.js'
import { chatApi } from '../../services/chatApi.js'
import { monitorApi } from '../../services/monitorApi.js'
import { workspacesApi } from '../../services/workspacesApi.js'
import { CAPABILITIES, automation } from './modules/automations/automationsFixtures.js'
import { FakeWebSocket, frames, lastSocket, resetSockets } from './modules/chat/chatTestKit.js'
import { createDashboardServer, installServer, waitingWidget } from './modules/dashboard/dashboardFixtures.js'
import { POLL_INTERVAL_MS } from './sessions/sessionsPoll.js'
import AppV3 from './AppV3.jsx'

// The terminal takes the focus by itself, as the real one does.
vi.mock('./modules/chat/terminal/TerminalFrame.jsx', () => ({
  default: forwardRef(function TerminalFrameStub() {
    const ref = useRef(null)
    useEffect(() => ref.current.focus(), [])
    return <textarea aria-label="Terminal" ref={ref} />
  }),
}))
installDialogElementStub()

const chat = (project, suffix, name, extra = {}) => ({
  session_key: `${project}::claude::${suffix}`, project_ref: project, agent_id: 'claude', display_name: name, engine: 'chat',
  origin: 'v3', status: 'idle', live_status: 'idle', pending_permissions: 0, needs_attention: false, model: 'haiku',
  permission_mode: 'default', last_error: null, updated_at: 100, created_at: '2026-01-01T00:00:00Z', ...extra,
})
const waiting = { needs_attention: true, attention_kind: 'question' }
const A = chat('acme/site', 'aaa111', 'Chat alfa')
const B = chat('acme/lab', 'bbb222', 'Chat beta')
const C = chat('acme/site', 'ccc333', 'Chat gama')
const addressOf = (row) => `/projects/chat/${encodeURIComponent(row.session_key)}`

const project = (id, key, name) => ({
  id, key, name, origin: 'seed', archived: false, primary_locked: false,
  folders: [{ id, path: `D:\\p\\${name}`, is_primary: true, position: 0, exists: true }],
})
const REGISTRY = {
  seeded: null,
  workspaces: [{ id: 1, key: 'acme', name: 'Acme', origin: 'seed', archived: false, projects: [project(1, 'acme/site', 'site'), project(2, 'acme/lab', 'lab')] }],
}

const SHEET = '.v3-ws-chats .v3-folders__sheet'
const LIST = '.v3-chat-list'
const box = (top, height, width = 1000, left = 84) => ({ top, height, width, left, bottom: top + height, right: left + width })

let rows
let boxes
let reducedMotion
let transitions
let firstFrame

const startAt = (url) => window.history.replaceState({}, '', url)
const advance = (ms) => act(() => vi.advanceTimersByTimeAsync(ms))
const settle = async () => {
  for (let step = 0; step < 4; step += 1) await advance(200)
}
const start = async (url) => {
  startAt(url)
  render(<AppV3 initialTheme="light" />)
  await settle()
}
const press = async (node) => {
  await act(async () => { fireEvent.click(node) })
  await settle()
}
const back = async () => {
  await act(async () => {
    window.history.back()
    await vi.advanceTimersByTimeAsync(50)
  })
  await settle()
}
const at = () => window.location.pathname
const main = () => within(screen.getByRole('main'))
const rowInProjects = (row) => main().getByRole('link', { name: new RegExp(`^${row.display_name}`) })
const list = () => document.querySelector(LIST)
const pickInList = (row) => press(within(list()).getByRole('link', { name: new RegExp(row.display_name) }))
const title = () => screen.getByRole('heading', { level: 1 })
const inRail = (name) => within(screen.getByRole('navigation', { name: 'Módulos' })).getByRole('button', { name })
const robot = () => screen.getByRole('button', { name: /^Assistente/ })
const openByAssistant = async (row) => {
  await press(robot())
  await press(within(screen.getByRole('dialog', { name: /^Conversa com/ })).getByRole('button', { name: new RegExp(`^Ir para lá: ${row.display_name}`) }))
}
const spoken = () => document.querySelector('.v3-status-announcer').textContent

// The callback runs later, as in the browser, also when the transition was skipped before it.
function installTransitions() {
  transitions = []
  document.startViewTransition = vi.fn((callback) => {
    let end
    const finished = new Promise((resolve) => { end = resolve })
    const transition = { ready: Promise.resolve(), finished, skipTransition: vi.fn(() => end()) }
    transitions.push(transition)
    setTimeout(() => {
      callback()
      firstFrame = { html: list()?.outerHTML ?? null, focus: document.activeElement?.textContent }
    }, 0)
    return transition
  })
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(new Date('2026-01-01T12:00:00Z'))
  window.localStorage.clear()
  resetNotifiedLedger()
  resetSockets()
  rows = [A, B, C]
  boxes = {}
  reducedMotion = false
  firstFrame = null
  installTransitions()
  vi.stubGlobal('WebSocket', FakeWebSocket)
  vi.stubGlobal('matchMedia', (query) => ({
    media: query, matches: reducedMotion && query.includes('prefers-reduced-motion'),
    addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {},
  }))
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function measure() {
    const selector = Object.keys(boxes).find((candidate) => this.matches(candidate))
    return selector ? boxes[selector] : box(0, 800)
  })
  vi.spyOn(api, 'fetchAgents').mockResolvedValue([{ id: 'claude', nome: 'Claude', ia: 'claude' }])
  vi.spyOn(api, 'fetchPersistedSessions').mockResolvedValue({})
  vi.spyOn(api, 'fetchActiveSessions').mockResolvedValue({})
  vi.spyOn(api, 'fetchNotificationSettings').mockResolvedValue({})
  vi.spyOn(api, 'fetchProjects').mockResolvedValue([])
  vi.spyOn(api, 'fetchGlobalTasks').mockResolvedValue([])
  vi.spyOn(api, 'fetchCards').mockResolvedValue([])
  vi.spyOn(api, 'fetchBoardColumns').mockResolvedValue([])
  vi.spyOn(chatApi, 'listSessions').mockImplementation(async () => rows)
  vi.spyOn(chatApi, 'listHiddenSessions').mockResolvedValue([])
  vi.spyOn(chatApi, 'listLiveSessions').mockResolvedValue({})
  vi.spyOn(chatApi, 'health').mockResolvedValue({})
  vi.spyOn(chatApi, 'fetchEvents').mockResolvedValue({ events: [] })
  vi.spyOn(chatApi, 'fetchModels').mockResolvedValue([{ value: 'opus', display_name: 'Opus', enabled: true }])
  vi.spyOn(workspacesApi, 'fetchWorkspaces').mockResolvedValue(REGISTRY)
  installServer(vi, monitorApi, createDashboardServer(waitingWidget()))
  vi.spyOn(automationsApi, 'fetchRuns').mockResolvedValue({ runs: [], next_before: null, summary: { attention: 0, active: 0 } })
  vi.spyOn(automationsApi, 'fetchCapabilities').mockResolvedValue(CAPABILITIES)
  vi.spyOn(automationsApi, 'fetchAutomations').mockResolvedValue([automation()])
  vi.spyOn(automationsApi, 'fetchCommands').mockResolvedValue([])
  vi.spyOn(automationsApi, 'previewCommand').mockResolvedValue({ mode: 'inline_data', text: 'x', env: null, problems: [] })
})

afterEach(() => {
  cleanup()
  delete document.startViewTransition
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.useRealTimers()
  window.localStorage.clear()
  document.documentElement.removeAttribute('data-v3-chat-open')
  document.documentElement.removeAttribute('style')
  startAt('/')
})

describe('who opens with the transition', () => {
  it('a row of Projetos does; a chat picked in the list beside it does not', async () => {
    await start('/projects')
    await press(rowInProjects(A))
    expect(at()).toBe(addressOf(A))
    expect(transitions).toHaveLength(1)
    await pickInList(B)
    expect(at()).toBe(addressOf(B))
    expect(transitions).toHaveLength(1)
  })

  it('a link and a push link do not', async () => {
    await start(addressOf(A))
    expect(title().textContent).toBe('Chat alfa')
    cleanup()
    await start(`/?session=${encodeURIComponent(A.session_key)}`)
    expect(at()).toBe(addressOf(A))
    expect(transitions).toHaveLength(0)
  })

  it('the assistant does from Projetos, and not from the Dashboard', async () => {
    rows = [{ ...A, ...waiting }, B]
    await start('/home')
    await openByAssistant(A)
    expect(at()).toBe(addressOf(A))
    expect(transitions).toHaveLength(0)
    cleanup()
    await start('/projects')
    await openByAssistant(A)
    expect(at()).toBe(addressOf(A))
    expect(transitions).toHaveLength(1)
    expect(document.activeElement).toBe(title())
  })

  it('a push clicked over Projetos opens the chat without the transition under reduced motion, and React accepts it', async () => {
    const worker = new EventTarget()
    Object.defineProperty(navigator, 'serviceWorker', { value: worker, configurable: true })
    const errors = vi.spyOn(console, 'error')
    reducedMotion = true
    boxes = {
      '.v3-main-column': box(0, 800),
      [LIST]: box(100, 600, 272),
      '.v3-ws-chats a[href]': box(420, 40),
      '.v3-chat-row__link[aria-current="true"]': box(700, 40, 272),
    }
    try {
      await start('/projects')
      errors.mockClear()
      await act(async () => {
        worker.dispatchEvent(Object.assign(new Event('message'), {
          data: { type: 'open-session', session_key: A.session_key, expires_at: Date.now() + 3000 }, ports: [],
        }))
      })
      await settle()
    } finally {
      delete navigator.serviceWorker
    }
    expect(at()).toBe(addressOf(A))
    expect(transitions).toHaveLength(0)
    expect(list().scrollTop).toBe(280)
    expect(errors.mock.calls.flat().join(' ')).not.toContain('flushSync')
  })

  it('a session opened inside "Gerenciar pastas" does not', async () => {
    await start('/projects')
    await press(main().getByRole('button', { name: 'Gerenciar pastas' }))
    await press(within(document.querySelector('.v3-manage')).getAllByRole('button', { name: 'Abrir sessão' })[0])
    expect(at()).toMatch(/^\/projects\/chat\//)
    expect(transitions).toHaveLength(0)
  })

  it('a list with nothing in view does not', async () => {
    boxes[SHEET] = box(900, 400)
    await start('/projects')
    await press(rowInProjects(A))
    expect(at()).toBe(addressOf(A))
    expect(transitions).toHaveLength(0)
  })

  it('a new chat does, on the model that was chosen, with the dialog gone and the title focused', async () => {
    const created = chat('acme/site', 'new999', null)
    vi.spyOn(chatApi, 'createSession').mockImplementation(async () => {
      rows = [...rows, created]
      return created
    })
    await start('/projects')
    await press(main().getAllByRole('button', { name: 'Novo chat' })[0])
    fireEvent.change(screen.getByLabelText('Pasta', { selector: '#new-chat-project' }), { target: { value: 'acme/site' } })
    fireEvent.change(screen.getByLabelText('Modelo'), { target: { value: 'opus' } })
    const entries = window.history.length
    await press(screen.getByRole('button', { name: 'Iniciar chat' }))
    expect(chatApi.createSession).toHaveBeenCalledTimes(1)
    expect(chatApi.createSession).toHaveBeenCalledWith({ projectRef: 'acme/site', agentId: 'claude', model: 'opus' })
    expect(at()).toBe(addressOf(created))
    expect(window.history.length).toBe(entries + 1)
    expect(transitions).toHaveLength(1)
    expect(screen.queryByRole('button', { name: 'Iniciar chat' })).toBeNull()
    expect(document.activeElement).toBe(title())
  })

  it('an opening overtaken before it swapped the screen never swaps it', async () => {
    await start('/projects')
    const entries = window.history.length
    await act(async () => {
      fireEvent.click(rowInProjects(A))
      fireEvent.click(inRail('Board'))
    })
    await settle()
    expect(at()).toBe('/board')
    expect(window.history.length).toBe(entries + 1)
    expect(document.documentElement.hasAttribute('data-v3-chat-open')).toBe(false)
  })
})

describe('the screen it ends on', () => {
  const search = (text) => fireEvent.change(main().getByRole('searchbox', { name: 'Buscar chat' }), { target: { value: text } })
  const searchInList = () => within(list()).getByRole('searchbox', { name: 'Buscar chat' })
  const foldLab = () => press(main().getByRole('button', { name: /^lab/, expanded: true }))

  it('the first frame already has the folds and the search of Projetos, and Projetos is as it was on the way back', async () => {
    await start('/projects')
    await foldLab()
    search('chat')
    await press(rowInProjects(A))
    const frame = document.createElement('div')
    frame.innerHTML = firstFrame.html
    expect(frame.querySelector('input[type="search"]').getAttribute('value')).toBe('chat')
    expect(frame.textContent).toContain('Chat gama')
    expect(firstFrame.focus).toBe('Chat alfa')

    fireEvent.change(searchInList(), { target: { value: 'gama' } })
    await back()
    expect(main().getByRole('searchbox', { name: 'Buscar chat' }).value).toBe('chat')
    search('')
    expect(main().getByRole('button', { name: /^lab/, expanded: false })).toBeTruthy()
  })

  it('a folder folded in Projetos arrives folded, the others open', async () => {
    await start('/projects')
    await foldLab()
    await press(rowInProjects(A))
    expect(within(list()).getByRole('button', { name: /^lab/, expanded: false })).toBeTruthy()
    expect(within(list()).queryByRole('link', { name: /Chat beta/ })).toBeNull()
  })

  it('the copied search does not come back in a chat opened from another screen', async () => {
    rows = [{ ...A, ...waiting }, B, C]
    await start('/projects/w/acme')
    search('alfa')
    await press(rowInProjects(A))
    expect(searchInList().value).toBe('alfa')
    await press(inRail(/^Dashboard/))
    await press(main().getByRole('button', { name: 'Ver Chat alfa' }))
    expect(at()).toBe(addressOf(A))
    expect(searchInList().value).toBe('')
  })

  it('a notice followed inside a chat does not copy the filters again', async () => {
    rows = [A, B, { ...C, ...waiting }]
    await start('/projects')
    search('chat')
    await press(rowInProjects(A))
    fireEvent.change(searchInList(), { target: { value: '' } })
    await openByAssistant(C)
    expect(at()).toBe(addressOf(C))
    expect(searchInList().value).toBe('')
  })

  it.each([
    ['with the transition', () => {}],
    ['with reduced motion', () => { reducedMotion = true }],
    ['in a browser without the API', () => { delete document.startViewTransition }],
  ])('the open chat keeps the height of the clicked row and the title takes the focus, %s', async (name, prepare) => {
    prepare()
    boxes = {
      '.v3-main-column': box(0, 800),
      [LIST]: box(100, 600, 272),
      '.v3-ws-chats a[href]': box(420, 40),
      '.v3-chat-row__link[aria-current="true"]': box(700, 40, 272),
    }
    const focus = vi.spyOn(HTMLElement.prototype, 'focus')
    await start('/projects')
    await press(rowInProjects(A))
    expect(transitions).toHaveLength(name === 'with the transition' ? 1 : 0)
    expect(list().scrollTop).toBe(280)
    expect(document.activeElement).toBe(title())
    expect(focus.mock.calls.at(-1)).toEqual([{ preventScroll: true }])
    await advance(2000)
    expect(spoken()).not.toContain('Conversa aberta')
  })

  it('picking another chat in the list keeps where the list was scrolled to', async () => {
    await start('/projects')
    await press(rowInProjects(A))
    list().scrollTop = 150
    const before = list()
    await pickInList(C)
    expect(at()).toBe(addressOf(C))
    expect(list()).not.toBe(before)
    expect(list().scrollTop).toBe(150)
  })

  it('a row out of view leaves the open chat a third of the way down the list', async () => {
    boxes = {
      [LIST]: box(100, 600, 272),
      '.v3-ws-chats a[href]': box(900, 40),
      '.v3-chat-row__link[aria-current="true"]': box(700, 40, 272),
    }
    await start('/projects')
    await press(rowInProjects(A))
    expect(list().scrollTop).toBe(400)
  })

  it('a terminal keeps its own focus, and the name of the conversation is said once', async () => {
    rows = [{ ...A, engine: 'pty' }, B]
    await start('/projects')
    const texts = []
    const region = document.querySelector('.v3-status-announcer')
    const observer = new MutationObserver(() => texts.push(region.textContent))
    observer.observe(region, { childList: true, characterData: true, subtree: true })
    await press(rowInProjects(A))
    await advance(3000)
    observer.disconnect()
    expect(document.activeElement).toBe(screen.getByLabelText('Terminal'))
    expect(texts.filter((text) => text.includes('Conversa aberta'))).toEqual(['Conversa aberta: Chat alfa'])
  })

  it('a chat with no message never takes the title of the chat that was open before', async () => {
    rows = [A, { ...B, display_name: null }, C]
    await start(addressOf(A))
    const f = frames(A.session_key)
    act(() => lastSocket().open())
    act(() => {
      lastSocket().receive(f('message.user', 1, { text: 'Texto do alfa' }))
      lastSocket().receive(f('replay.complete', null, { last_seq: 1 }))
    })
    expect(within(document.querySelector('.v3-chat-panel')).getByText('Texto do alfa')).toBeTruthy()
    await press(within(list()).getByRole('button', { name: /^lab/, expanded: false }))
    await press(within(list()).getByRole('link', { name: /Nova conversa/ }))
    expect(at()).toBe(addressOf(B))
    expect(list().textContent).not.toContain('Texto do alfa')
  })
})

describe('where the browser back leads', () => {
  it('Projetos, A, B in the list: back to Projetos', async () => {
    await start('/projects')
    await press(rowInProjects(A))
    await pickInList(B)
    expect(at()).toBe(addressOf(B))
    await back()
    expect(at()).toBe('/projects')
    expect(document.activeElement).toBe(screen.getByRole('heading', { level: 1, name: 'Projetos e agentes' }))
  })

  it('Dashboard, A, C in the list: back to the Dashboard', async () => {
    rows = [{ ...A, ...waiting }, B, C]
    await start('/home')
    await press(main().getByRole('button', { name: 'Ver Chat alfa' }))
    await pickInList(C)
    expect(at()).toBe(addressOf(C))
    await back()
    expect(at()).toBe('/home')
  })

  it.each([
    ['a link or a reload', () => addressOf(A)],
    ['a push link', () => `/?session=${encodeURIComponent(A.session_key)}`],
  ])('%s, A, C in the list: back to A', async (_name, address) => {
    await start(address())
    await pickInList(C)
    expect(at()).toBe(addressOf(C))
    await back()
    expect(at()).toBe(addressOf(A))
  })

  const forward = async () => {
    await act(async () => {
      window.history.forward()
      await vi.advanceTimersByTimeAsync(50)
    })
    await settle()
  }
  const unfoldLab = () => press(within(list()).getByRole('button', { name: /^lab/, expanded: false }))

  // An entry that is not the app's behind the link: a back that skips the chat before cannot land on it by chance.
  const followLink = async (url) => {
    window.history.pushState({}, '', '/outside')
    window.history.pushState({}, '', url)
    await start(url)
  }

  it('a link, A, Dashboard, back, C in the list: back to A', async () => {
    await followLink(addressOf(A))
    await press(inRail(/^Dashboard/))
    await back()
    expect(at()).toBe(addressOf(A))
    await pickInList(C)
    await back()
    expect(at()).toBe(addressOf(A))
  })

  it('Projetos, A, Dashboard, back, C in the list: back to Projetos', async () => {
    await start('/projects')
    await press(rowInProjects(A))
    await press(inRail(/^Dashboard/))
    await back()
    expect(at()).toBe(addressOf(A))
    await pickInList(C)
    await back()
    expect(at()).toBe('/projects')
  })

  it('Projetos, A, B then C in the list: back to Projetos', async () => {
    await start('/projects')
    await press(rowInProjects(A))
    await pickInList(B)
    await pickInList(C)
    expect(at()).toBe(addressOf(C))
    await back()
    expect(at()).toBe('/projects')
  })

  it('Projetos, A, C, back, forward, B: back to Projetos', async () => {
    await start('/projects')
    await press(rowInProjects(A))
    await pickInList(C)
    await back()
    await forward()
    expect(at()).toBe(addressOf(C))
    await pickInList(B)
    await back()
    expect(at()).toBe('/projects')
  })

  it('Projetos, A, reload, C in the list: back to Projetos', async () => {
    await start('/projects')
    await press(rowInProjects(A))
    cleanup()
    // Not `start`: it rewrites the entry, and a reload keeps what the entry holds.
    render(<AppV3 initialTheme="light" />)
    await settle()
    await pickInList(C)
    await back()
    expect(at()).toBe('/projects')
  })

  it('a link, A, C then B in the list: back to C', async () => {
    await followLink(addressOf(A))
    await pickInList(C)
    await unfoldLab()
    await pickInList(B)
    expect(at()).toBe(addressOf(B))
    await back()
    expect(at()).toBe(addressOf(C))
  })

  it('a chat opened by a notice in the middle keeps the one before it in the way back', async () => {
    rows = [A, B, { ...C, ...waiting }]
    await start('/projects')
    await press(rowInProjects(A))
    await openByAssistant(C)
    expect(at()).toBe(addressOf(C))
    await press(within(list()).getByRole('button', { name: /^lab/, expanded: false }))
    await pickInList(B)
    expect(at()).toBe(addressOf(B))
    await back()
    expect(at()).toBe(addressOf(A))
    await back()
    expect(at()).toBe('/projects')
  })

  it('so does a chat created from the list', async () => {
    const created = chat('acme/site', 'new999', 'Chat novo')
    vi.spyOn(chatApi, 'createSession').mockImplementation(async () => {
      rows = [...rows, created]
      return created
    })
    await start('/projects')
    await press(rowInProjects(A))
    await press(within(list()).getByRole('button', { name: 'Novo chat' }))
    await press(screen.getByRole('button', { name: 'Iniciar chat' }))
    expect(at()).toBe(addressOf(created))
    await back()
    expect(at()).toBe(addressOf(A))
  })
})

describe('a click on the browser notification of the tab', () => {
  let shown
  const startWaiting = async (row) => {
    rows = rows.map((other) => (other === row ? { ...row, ...waiting } : other))
    await advance(POLL_INTERVAL_MS)
    await settle()
  }
  const clickNotification = async () => {
    await act(async () => { shown.at(-1).onclick() })
    await settle()
  }

  beforeEach(() => {
    shown = []
    vi.stubGlobal('Notification', class {
      static permission = 'granted'

      constructor() {
        this.close = vi.fn()
        shown.push(this)
      }
    })
    vi.spyOn(window, 'focus').mockImplementation(() => {})
  })

  it('decides the transition by the screen of the click, not by the one it was created on', async () => {
    await start('/projects')
    await startWaiting(A)
    await press(inRail('Board'))
    await clickNotification()
    expect(at()).toBe(addressOf(A))
    expect(transitions).toHaveLength(0)
    await back()
    await press(inRail(/^Projetos/))
    await clickNotification()
    expect(at()).toBe(addressOf(A))
    expect(transitions).toHaveLength(1)
  })

  it('asks before leaving an editor with unsaved work; staying keeps the chat unseen', async () => {
    await start('/automations/7')
    fireEvent.change(screen.getByLabelText('Nome da automação'), { target: { value: 'Changed' } })
    await startWaiting(A)
    await clickNotification()
    expect(at()).toBe('/automations/7')
    await press(within(document.querySelector('dialog')).getByRole('button', { name: 'Continuar editando' }))
    expect(at()).toBe('/automations/7')
    // Not counted as looked at: its next event notifies again.
    const before = shown.length
    rows = rows.map((row) => (row.session_key === A.session_key ? { ...row, attention_kind: 'finished' } : row))
    await advance(POLL_INTERVAL_MS)
    expect(shown).toHaveLength(before + 1)
    await clickNotification()
    await press(within(document.querySelector('dialog')).getByRole('button', { name: 'Sair e guardar rascunho' }))
    expect(at()).toBe(addressOf(A))
  })
})
