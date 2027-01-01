import { StrictMode } from 'react'
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { installFakeVisualViewport, installPointerCapture } from '../../../../test/fakeVisualViewport.js'
import { moduleById } from '../../modules.js'
import { AttentionContext } from '../../sessions/useAttention.js'
import { INERT_SESSIONS, ProjectsSessionsContext } from '../../sessions/useProjectsSessions.js'
import { pushModal, pushOverlay } from '../Dialog/modalStack.js'
import { REPORT_SETTLE_MS } from '../StatusAnnouncer/ScreenReportAnnouncer.jsx'
import { POSITION_KEY } from './assistantGeometry.js'
import { IGNORED_QUESTION_KEY, PREFS_KEY } from './assistantPrefs.js'
import { BUBBLE_MS, LEFT_CHAT_GRACE_MS } from './assistantNotices.js'
import { FIRST_READ_LIMIT_MS } from './useAssistantNotices.js'
import { MOVED_DELAY_MS, SWALLOW_CLICK_MS } from './useDragPosition.js'
import { ALERT_MOVES_MS, ASLEEP_AFTER_MS, TALKING_MS } from './useRobotMood.js'

const announce = vi.fn()
vi.mock('../StatusAnnouncer/StatusAnnouncer.jsx', () => ({ useAnnounce: () => announce }))
const { default: Assistant } = await import('./Assistant.jsx')
const { AssistantPrefsProvider } = await import('./AssistantPrefsContext.jsx')

const READY = { chats: 'ready', terminals: 'ready', runs: 'ready' }
const chat = (key, type = 'request', extra = {}) => ({
  id: `chat:${key}`, type, product: 'projects', agentName: 'Claude', name: `Chat ${key}`, projectName: 'site', since: 1,
  target: `/projects/chat/${key}`, ...extra,
})
const problem = {
  id: 'run:1', type: 'problem', product: 'automations', agentName: null, name: 'Revisar card', projectName: 'site', since: 1,
  target: '/automations/runs?run=1',
}
const REQUEST_TEXT = 'Claude está esperando você em site.'

const navigate = vi.fn()
const releases = []

function setup({ items = [], strict = false, ...initial } = {}) {
  let current = { items, sources: READY, report: null, openKey: null, openType: null, moduleId: 'tasks', location: '/tasks', active: {}, ...initial }
  const Wrapper = strict ? StrictMode : ({ children }) => children
  const tree = () => (
    <Wrapper>
      <ProjectsSessionsContext.Provider value={{ ...INERT_SESSIONS, projectsLive: { active: current.active, persisted: {} } }}>
        <AssistantPrefsProvider>
        <AttentionContext.Provider value={{ items: current.items, openType: current.openType, runsActive: current.runsActive, sources: current.sources }}>
          <main className="v3-shell__screen"><h1 tabIndex={-1}>Tela</h1><input aria-label="Campo" /></main>
          <Assistant
            module={moduleById(current.moduleId)}
            report={current.report}
            openKey={current.openKey}
            location={current.location}
            navigate={navigate}
          />
        </AttentionContext.Provider>
        </AssistantPrefsProvider>
      </ProjectsSessionsContext.Provider>
    </Wrapper>
  )
  const view = render(tree())
  const change = (next) => {
    current = { ...current, ...next }
    view.rerender(tree())
  }
  return { ...view, change }
}

const robot = () => screen.getByRole('button', { name: /^Assistente/ })
const bubble = () => screen.queryByRole('region', { name: 'Aviso do assistente' })
const talk = () => screen.queryByRole('dialog')
const button = (name) => screen.getByRole('button', { name })
const advance = (ms) => act(() => { vi.advanceTimersByTime(ms) })
const said = () => announce.mock.calls.map(([text]) => text)
const place = () => ({ left: parseFloat(robot().style.left), top: parseFloat(robot().style.top) })
const saved = () => JSON.parse(window.localStorage.getItem(POSITION_KEY))
const escape = (target = document.body) => fireEvent.keyDown(target, { key: 'Escape' })
const resize = (width, height) => act(() => {
  window.innerWidth = width
  window.innerHeight = height
  window.dispatchEvent(new Event('resize'))
})
const setTabHidden = (hidden) => act(() => {
  Object.defineProperty(document, 'visibilityState', { value: hidden ? 'hidden' : 'visible', configurable: true })
  document.dispatchEvent(new Event('visibilitychange'))
})

const pointer = (type, x, y, extra = {}) => {
  const event = new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, button: 0, ...extra })
  Object.defineProperties(event, {
    pointerId: { value: extra.pointerId ?? 1 },
    isPrimary: { value: extra.isPrimary ?? true },
  })
  return fireEvent(robot(), event)
}
const drag = (x, y) => {
  pointer('pointerdown', 100, 100)
  pointer('pointermove', 100 + x, 100 + y)
}
const drop = () => {
  pointer('pointerup', 0, 0)
  // As the browser does after every normal release.
  pointer('lostpointercapture', 0, 0)
}

let capture
beforeEach(() => {
  vi.useFakeTimers()
  window.localStorage.clear()
  window.innerWidth = 1280
  window.innerHeight = 800
  announce.mockClear()
  navigate.mockClear()
  capture = installPointerCapture()
})
afterEach(() => {
  cleanup()
  act(() => { while (releases.length) releases.pop()() })
  capture.restore()
  delete document.visibilityState
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

describe('the robot', () => {
  it('wears the pet of the open module and stays where it is when the module changes', () => {
    const { change } = setup()
    const before = place()
    const node = robot()
    expect(robot().getAttribute('aria-label')).toBe('Assistente Tiq, ocioso. 0 avisos. Abrir')
    change({ moduleId: 'automations' })
    expect(robot()).toBe(node)
    expect(robot().getAttribute('aria-label')).toMatch(/^Assistente Volt/)
    expect(place()).toEqual(before)
  })

  it('says it opens a dialog and how to move it', () => {
    setup()
    expect(robot().getAttribute('aria-haspopup')).toBe('dialog')
    expect(robot().getAttribute('aria-expanded')).toBe('false')
    expect(document.getElementById(robot().getAttribute('aria-describedby')).textContent).toContain('setas')
  })

  it('counts requests and problems on the badge, not what finished', () => {
    setup({ items: [chat('a'), problem, chat('b', 'done')] })
    expect(robot().textContent).toBe('2')
    expect(robot().getAttribute('aria-label')).toBe('Assistente Kan, com dúvida; Volt, com erro. 2 avisos. Abrir')
  })

  it('stops moving after three cycles of alert, and moves again for a new request', () => {
    const { change } = setup({ items: [chat('a')] })
    const moving = () => robot().querySelector('animateTransform') !== null
    expect(moving()).toBe(true)
    advance(ALERT_MOVES_MS)
    expect(moving()).toBe(false)
    expect(robot().getAttribute('aria-label')).toMatch(/com dúvida/)
    change({ items: [chat('a'), chat('b')] })
    expect(moving()).toBe(true)
  })

  it('talks for a moment, thinks while an agent works, and sleeps after a while with nobody around', () => {
    const { change } = setup()
    change({ report: { moduleId: 'projects', scope: 'k', message: 'x', state: 'idle', bubble: 'brief', turnKey: 1, actions: [] } })
    advance(REPORT_SETTLE_MS)
    expect(robot().getAttribute('aria-label')).toMatch(/falando/)
    advance(TALKING_MS)
    expect(robot().getAttribute('aria-label')).toMatch(/Kan, falando/)
    advance(BUBBLE_MS.brief - TALKING_MS)
    expect(robot().getAttribute('aria-label')).toMatch(/Tiq, ocioso/)
    change({ report: null })
    change({ active: { k: { status: 'running' } } })
    expect(robot().getAttribute('aria-label')).toMatch(/pensando/)
    advance(ASLEEP_AFTER_MS)
    change({ active: {} })
    expect(robot().getAttribute('aria-label')).toMatch(/ocioso/)
    advance(ASLEEP_AFTER_MS)
    expect(robot().getAttribute('aria-label')).toMatch(/dormindo/)
    fireEvent.keyDown(screen.getByLabelText('Campo'), { key: 'a' })
    expect(robot().getAttribute('aria-label')).toMatch(/ocioso/)
  })
})

describe('moving the robot', () => {
  it('stays exactly where it was dropped, after the release of the capture too, and after a reload', () => {
    const { unmount } = setup()
    const from = place()
    drag(-300, -200)
    expect(robot().getAttribute('aria-label')).toMatch(/ouvindo/)
    drop()
    const dropped = place()
    expect(dropped.left).toBeCloseTo(from.left - 300)
    expect(dropped.top).toBeCloseTo(from.top - 200)
    unmount()
    setup()
    expect(place()).toEqual(dropped)
  })

  it('is a click below 8px and never saves', () => {
    setup()
    drag(5, 5)
    drop()
    expect(saved()).toBeNull()
    fireEvent.click(robot(), { detail: 1 })
    expect(talk()).toBeTruthy()
  })

  it('does not open with the click a drag ends with, but opens with Enter right after it', () => {
    setup()
    drag(-100, 0)
    drop()
    fireEvent.click(robot(), { detail: 1 })
    expect(talk()).toBeNull()
    drag(-100, 0)
    drop()
    fireEvent.click(robot(), { detail: 0 })
    expect(talk()).toBeTruthy()
  })

  it('swallows no later click when the browser sent none after the drag', () => {
    setup()
    drag(-100, 0)
    drop()
    advance(SWALLOW_CLICK_MS)
    fireEvent.click(robot(), { detail: 1 })
    expect(talk()).toBeTruthy()
  })

  it.each(['pointercancel', 'lostpointercapture'])('goes back and saves nothing when the system takes the gesture: %s', (type) => {
    setup()
    const from = place()
    drag(-300, -200)
    pointer(type, 0, 0)
    expect(place()).toEqual(from)
    expect(saved()).toBeNull()
    pointer('pointermove', 5, 5)
    expect(place()).toEqual(from)
    expect(robot().className).not.toContain('dragging')
    expect(talk()).toBeNull()
  })

  it('ignores other buttons, other fingers and a browser without pointer capture', () => {
    setup()
    const from = place()
    pointer('pointerdown', 100, 100, { button: 2 })
    pointer('pointermove', 0, 0)
    pointer('pointerdown', 100, 100, { isPrimary: false })
    pointer('pointermove', 0, 0)
    pointer('pointerdown', 100, 100)
    pointer('pointermove', 0, 0, { pointerId: 2 })
    expect(place()).toEqual(from)
    pointer('pointerup', 0, 0)
    capture.restore()
    drag(-50, 0)
    expect(place().left).toBeCloseTo(from.left - 50)
  })

  it('hides the bubble while it moves and closes the conversation', () => {
    setup({ items: [chat('a')] })
    const isHidden = () => bubble().parentElement.className.includes('--hidden')
    drag(-50, 0)
    expect(isHidden()).toBe(true)
    drop()
    expect(isHidden()).toBe(false)
    fireEvent.click(robot())
    drag(-50, 0)
    drop()
    expect(talk()).toBeNull()
  })

  it('moves with the arrows inside the screen, saves, and says so once they stop', () => {
    setup()
    const from = place()
    fireEvent.keyDown(robot(), { key: 'ArrowLeft' })
    fireEvent.keyDown(robot(), { key: 'ArrowUp' })
    expect(place().left).toBeLessThan(from.left)
    expect(place().top).toBeLessThan(from.top)
    expect(saved()).toEqual({ v: 1, x: 0.95, y: 0.7 - 0.05 })
    expect(said()).toEqual([])
    advance(MOVED_DELAY_MS)
    expect(said()).toEqual(['Assistente a 95% da largura e 65% da altura da tela.'])
    for (let index = 0; index < 30; index += 1) fireEvent.keyDown(robot(), { key: 'ArrowRight' })
    expect(place().left).toBe(1208)
  })

  it('leaves the shortcuts of the browser and the other keys alone', () => {
    setup()
    expect(fireEvent.keyDown(robot(), { key: 'ArrowLeft', altKey: true })).toBe(true)
    expect(fireEvent.keyDown(robot(), { key: 'Tab' })).toBe(true)
    expect(fireEvent.keyDown(robot(), { key: 'ArrowLeft' })).toBe(false)
  })

  it('is whole on the screen after a resize, and drops a broken saved place', () => {
    window.localStorage.setItem(POSITION_KEY, '{"v":1,"x":9,"y":0}')
    setup()
    expect(place()).toEqual({ left: 1208, top: 12 + 0.7 * 716 })
    resize(320, 480)
    expect(place()).toEqual({ left: 248, top: 12 + 0.7 * 396 })
  })

  it('is smaller on a phone', () => {
    vi.stubGlobal('matchMedia', (query) => ({ matches: query.includes('767px'), addEventListener() {}, removeEventListener() {} }))
    window.innerWidth = 375
    window.innerHeight = 667
    setup()
    expect(robot().style.width).toBe('48px')
    expect(place().left).toBe(315)
    expect(place().top).toBeCloseTo(12 + 0.7 * 595)
  })
})

describe('the bubble', () => {
  it('shows a request with its origin until the person acts, and "Ver" goes there', () => {
    setup({ items: [chat('a')] })
    expect(within(bubble()).getByText(REQUEST_TEXT)).toBeTruthy()
    expect(within(bubble()).getByText('Projetos')).toBeTruthy()
    advance(60_000)
    expect(bubble()).toBeTruthy()
    fireEvent.click(button('Ver: Chat a, site'))
    expect(navigate).toHaveBeenCalledWith('/projects/chat/a')
    expect(bubble()).toBeNull()
    expect(document.activeElement).toBe(robot())
  })

  it('"Ignorar" lowers the badge; "Fechar", a click on the body and Escape do not', () => {
    setup({ items: [chat('a'), chat('b'), chat('c'), problem] })
    expect(within(bubble()).getByText('1 de 4')).toBeTruthy()
    fireEvent.click(button('Ignorar: Chat a, site'))
    expect(robot().textContent).toBe('3')
    fireEvent.click(button('Fechar aviso'))
    fireEvent.click(within(bubble()).getByText(REQUEST_TEXT))
    expect(within(bubble()).getByText('Automações')).toBeTruthy()
    escape()
    expect(bubble()).toBeNull()
    expect(robot().textContent).toBe('3')
  })

  it('tells an ignored item again only after it went away', () => {
    const { change } = setup({ items: [chat('a')] })
    fireEvent.click(button('Ignorar: Chat a, site'))
    change({ items: [], sources: { ...READY, chats: 'failed' } })
    change({ items: [chat('a')], sources: READY })
    expect(bubble()).toBeNull()
    change({ items: [] })
    change({ items: [chat('a')] })
    expect(bubble()).toBeTruthy()
  })

  it('groups four requests under one text that opens the conversation', () => {
    setup({ items: ['a', 'b', 'c', 'd'].map((key) => chat(key)) })
    expect(within(bubble()).getByText('4 chats esperando você.')).toBeTruthy()
    fireEvent.click(button('Ver todos'))
    expect(within(talk()).getAllByRole('button', { name: /^Ir para lá/ })).toHaveLength(4)
  })

  it('goes away by itself 8s after something finished, and what was finished on arrival never shows', () => {
    const { change } = setup({ items: [chat('old', 'done')] })
    expect(bubble()).toBeNull()
    change({ items: [chat('old', 'done'), chat('a', 'done')] })
    expect(within(bubble()).getByText('Claude terminou em site.')).toBeTruthy()
    expect(within(bubble()).getByRole('button', { name: 'Ignorar: Chat a, site' })).toBeTruthy()
    advance(7999)
    expect(bubble()).toBeTruthy()
    advance(1)
    expect(bubble()).toBeNull()
  })

  it('stops its time under the pointer, with the focus inside, in a hidden tab and behind a modal, and then goes on', () => {
    const { change } = setup()
    change({ items: [chat('a', 'done')] })
    advance(6000)
    const pauses = [
      [() => fireEvent.pointerEnter(bubble().parentElement), () => fireEvent.pointerLeave(bubble().parentElement)],
      [() => act(() => button('Fechar aviso').focus()), () => act(() => button('Fechar aviso').blur())],
      [() => setTabHidden(true), () => setTabHidden(false)],
      [() => act(() => { releases.push(pushModal(document.createElement('dialog'))) }), () => act(() => releases.pop()())],
    ]
    for (const [pause, resume] of pauses) {
      pause()
      advance(20_000)
      expect(bubble()).toBeTruthy()
      resume()
    }
    advance(1999)
    expect(bubble()).toBeTruthy()
    advance(1)
    expect(bubble()).toBeNull()
  })

  it('never takes the focus, is not replaced while it has it, and hands it to the robot when it goes', () => {
    const { change } = setup()
    screen.getByLabelText('Campo').focus()
    change({ items: [problem] })
    expect(document.activeElement).toBe(screen.getByLabelText('Campo'))
    act(() => button('Ver: Revisar card, site').focus())
    change({ items: [chat('a'), problem] })
    expect(within(bubble()).getByText(/Revisar card/)).toBeTruthy()
    change({ items: [chat('a')] })
    expect(within(bubble()).getByText(REQUEST_TEXT)).toBeTruthy()
    expect(document.activeElement).toBe(robot())
  })

  it('says each notice once, a summary first, and is no live region itself', () => {
    const { change } = setup({ items: [chat('a'), problem], strict: true })
    expect(said()).toEqual(['2 avisos esperando você.'])
    change({ items: [chat('a'), problem, chat('b', 'done')] })
    expect(said().slice(1)).toEqual(['Claude terminou em site.'])
    expect(document.querySelector('.v3-assistant [role="status"], .v3-assistant [aria-live]')).toBeNull()
  })

  it('waits for the runs before the first bubble, up to a limit', () => {
    const { change } = setup({ items: [chat('a')], sources: { ...READY, runs: 'loading' } })
    expect(bubble()).toBeNull()
    expect(robot().textContent).toBe('1')
    change({ sources: READY })
    expect(bubble()).toBeTruthy()
    cleanup()
    setup({ items: [chat('a')], sources: { ...READY, runs: 'loading' } })
    advance(FIRST_READ_LIMIT_MS)
    expect(bubble()).toBeTruthy()
  })

  it('leaves the open chat out, and does not reopen on the way out what the person had closed', () => {
    const { change } = setup({ items: [chat('a')] })
    fireEvent.click(button('Fechar aviso'))
    change({ openKey: 'a', openType: 'request' })
    expect(robot().textContent).toBe('')
    change({ openKey: null, openType: null })
    expect(bubble()).toBeNull()
    expect(robot().textContent).toBe('1')
  })

  const answered = { moduleId: 'projects', scope: 'a', message: 'Chat aberto com Claude.', state: 'idle', waiting: false }

  it('tells the next request of a chat whose ignored one was answered on its screen', () => {
    const { change } = setup({ items: [chat('a')] })
    fireEvent.click(button('Ignorar: Chat a, site'))
    change({ openKey: 'a', openType: 'request', items: [], report: answered })
    advance(REPORT_SETTLE_MS)
    change({ report: { ...answered, state: 'alert', waiting: true } })
    change({ openKey: null, openType: null, items: [chat('a')], report: null })
    expect(bubble()).toBeTruthy()
    expect(robot().textContent).toBe('1')
  })

  it.each([
    ['a request already answered', () => chat('a')],
    ['an end already seen', () => chat('a', 'done')],
  ])('holds %s that a late read brings back after leaving the chat, and tells it if it stays', (_label, row) => {
    const { change } = setup({ openKey: 'a', openType: 'request', report: answered })
    advance(REPORT_SETTLE_MS)
    announce.mockClear()
    change({ openKey: null, openType: null, items: [row()], report: null })
    expect(bubble()).toBeNull()
    expect(robot().textContent).toBe('')
    expect(said()).toEqual([])
    advance(LEFT_CHAT_GRACE_MS)
    expect(bubble()).toBeTruthy()
    expect(said()).toHaveLength(1)
  })

  it('does not believe the first report of a chat, which may be about the one open before', () => {
    const { change } = setup({ items: [chat('a')] })
    fireEvent.click(button('Ignorar: Chat a, site'))
    change({ openKey: 'a', openType: 'request', items: [], report: answered })
    change({ report: { ...answered, waiting: undefined } })
    advance(REPORT_SETTLE_MS)
    change({ report: { ...answered, state: 'alert', waiting: true } })
    change({ openKey: null, openType: null, items: [chat('a')], report: null })
    expect(bubble()).toBeNull()
    expect(robot().textContent).toBe('')
  })

  it('says "nenhum outro" only when the open chat is the one waiting', () => {
    const { change } = setup({ openKey: 'a', report: { ...answered, state: 'alert', waiting: true } })
    fireEvent.click(robot())
    expect(within(talk()).getByText('Nenhum outro chat está esperando você agora.')).toBeTruthy()
    change({ report: { ...answered, state: 'alert', waiting: undefined } })
    expect(within(talk()).getByText('Ninguém está esperando você agora.')).toBeTruthy()
  })

  it('takes nothing in and forgets nothing in a hidden tab, where the open chat stands for its run', () => {
    const { change } = setup({ openKey: 'a', items: [problem] })
    fireEvent.click(button(/^Ignorar/))
    setTabHidden(true)
    change({ items: [chat('a')], openType: 'request' })
    setTabHidden(false)
    change({ items: [problem] })
    expect(bubble()).toBeNull()
    expect(robot().textContent).toBe('')
  })
})

describe('the conversation', () => {
  it('opens on the robot with the focus on the list, and closes on it again with the focus back', () => {
    setup()
    fireEvent.click(robot())
    expect(talk().getAttribute('aria-label')).toBe('Conversa com Tiq')
    expect(document.activeElement).toBe(within(talk()).getByRole('list'))
    expect(robot().getAttribute('aria-expanded')).toBe('true')
    fireEvent.click(robot())
    expect(talk()).toBeNull()
    expect(document.activeElement).toBe(robot())
  })

  it('closes on Escape with the focus back, and on a press outside without touching the focus', () => {
    setup()
    fireEvent.click(robot())
    escape(document.activeElement)
    expect(talk()).toBeNull()
    expect(document.activeElement).toBe(robot())
    fireEvent.click(robot())
    const field = screen.getByLabelText('Campo')
    field.focus()
    fireEvent.pointerDown(field)
    expect(talk()).toBeNull()
    expect(document.activeElement).toBe(field)
  })

  it('leaves alone an Escape of a field, of the terminal or already used', () => {
    setup({ items: [chat('a')] })
    escape(screen.getByLabelText('Campo'))
    const used = (event) => event.preventDefault()
    document.body.addEventListener('keydown', used)
    escape()
    document.body.removeEventListener('keydown', used)
    expect(bubble()).toBeTruthy()
    escape()
    expect(bubble()).toBeNull()
  })

  it('lists requests (the ignored too), problems and what finished', () => {
    const { change } = setup({ items: [chat('a')] })
    change({ items: [chat('a'), problem, chat('b', 'done')] })
    fireEvent.click(button('Ignorar: Chat a, site'))
    fireEvent.click(robot())
    const goes = () => within(talk()).getAllByRole('button', { name: /^Ir para lá/ }).map((node) => node.getAttribute('aria-label'))
    expect(goes()).toEqual(['Ir para lá: Chat a, site', 'Ir para lá: Revisar card, site', 'Ir para lá: Chat b, site'])
    expect(within(talk()).queryByRole('button', { name: 'Ignorar: Chat a, site' })).toBeNull()

    act(() => button('Ignorar: Revisar card, site').focus())
    fireEvent.click(button('Ignorar: Revisar card, site'))
    expect(document.activeElement).toBe(within(talk()).getByRole('list'))
    fireEvent.click(button('Ignorar avisos que já terminaram'))
    expect(goes()).toEqual(['Ir para lá: Chat a, site'])
    expect(robot().textContent).toBe('')
  })

  it('closes the bubbles of the moment, and what arrives meanwhile is said without one', () => {
    const { change } = setup({ items: [chat('a')] })
    fireEvent.click(robot())
    change({ items: [chat('a'), problem] })
    expect(said()).toContain('A automação “Revisar card” precisa de atenção.')
    fireEvent.click(robot())
    expect(bubble()).toBeNull()
    expect(robot().textContent).toBe('2')
  })

  it('takes the person there and puts the focus on the heading, if the screen did not', () => {
    const { change } = setup({ items: [problem] })
    fireEvent.click(robot())
    fireEvent.click(button('Ir para lá: Revisar card, site'))
    expect(navigate).toHaveBeenCalledWith(problem.target)
    expect(talk()).toBeNull()
    // The editor may still be asking: the focus waits on the robot for the address to change.
    advance(5000)
    expect(document.activeElement).toBe(robot())
    change({ location: problem.target })
    advance(0)
    expect(document.activeElement).toBe(screen.getByRole('heading', { level: 1 }))

    fireEvent.click(robot())
    fireEvent.click(button('Ir para lá: Revisar card, site'))
    screen.getByLabelText('Campo').focus()
    change({ location: '/other' })
    advance(1000)
    expect(document.activeElement).toBe(screen.getByLabelText('Campo'))
  })

  it('says nobody waits only when every source answered', () => {
    const { change } = setup()
    fireEvent.click(robot())
    expect(within(talk()).getByText('Ninguém está esperando você agora.')).toBeTruthy()
    change({ sources: { ...READY, runs: 'failed' } })
    expect(within(talk()).getByText('Não consegui conferir todos os avisos agora.')).toBeTruthy()
    expect(within(talk()).queryByText('Ninguém está esperando você agora.')).toBeNull()
  })

  it('has the field for later, disabled', () => {
    setup()
    fireEvent.click(robot())
    expect(within(talk()).getByLabelText('Pergunte algo, em breve').disabled).toBe(true)
  })
})

describe('the report of the screen', () => {
  const retry = vi.fn()
  const failure = { moduleId: 'tasks', message: 'Não consegui carregar.', state: 'alert', bubble: 'sticky', actions: [{ label: 'Tentar de novo', onClick: retry }] }
  const reading = { moduleId: 'tasks', message: 'Carregando.', state: 'thinking', actions: [] }
  const working = (turnKey, scope = 'k') => ({ moduleId: 'projects', scope, message: 'Claude está trabalhando.', state: 'thinking', bubble: 'brief', turnKey, actions: [] })
  const settle = () => advance(REPORT_SETTLE_MS)
  beforeEach(() => retry.mockClear())

  it('shows a failure once it settled, without counting it or saying it', () => {
    setup({ report: failure })
    expect(bubble()).toBeNull()
    settle()
    expect(within(bubble()).getByText('Não consegui carregar.')).toBeTruthy()
    expect(robot().textContent).toBe('')
    expect(said()).toEqual([])
  })

  it('runs its action, and tells again when the new try fails', () => {
    const { change } = setup({ report: failure })
    settle()
    fireEvent.click(button('Tentar de novo'))
    expect(retry).toHaveBeenCalledTimes(1)
    settle()
    expect(bubble()).toBeNull()
    change({ report: reading })
    change({ report: failure })
    settle()
    expect(bubble()).toBeTruthy()
  })

  it('stays closed after a trip to another screen', () => {
    const { change } = setup({ report: failure })
    settle()
    fireEvent.click(button('Fechar aviso'))
    change({ report: null })
    settle()
    change({ report: reading })
    settle()
    change({ report: failure })
    settle()
    expect(bubble()).toBeNull()
  })

  it('keeps its actions in the conversation, with or without a bubble', () => {
    setup({ report: { ...failure, bubble: undefined } })
    settle()
    expect(bubble()).toBeNull()
    fireEvent.click(robot())
    fireEvent.click(within(talk()).getByRole('button', { name: 'Tentar de novo' }))
    expect(retry).toHaveBeenCalledTimes(1)
    expect(talk()).toBeNull()
  })

  it('shows "working" for 5s, once per turn and per chat', () => {
    const { change } = setup({ report: working(1) })
    settle()
    expect(bubble()).toBeTruthy()
    advance(5000)
    expect(bubble()).toBeNull()
    const waiting = { ...working(1), bubble: undefined, message: 'Claude está esperando você.', turnKey: undefined }
    const next = (report) => {
      change({ report })
      settle()
    }
    next(waiting)
    next(working(1))
    expect(bubble()).toBeNull()
    next(working(2))
    expect(bubble()).toBeTruthy()
    next(waiting)
    expect(bubble()).toBeNull()
    next(working(2))
    expect(bubble()).toBeNull()
    next(working(2, 'other'))
    expect(bubble()).toBeTruthy()
  })

  it('does not blink when only the text of the same report changes', () => {
    const { change } = setup({ report: failure })
    settle()
    change({ report: { ...failure, message: 'Ainda não consegui.' } })
    expect(within(bubble()).getByText('Ainda não consegui.')).toBeTruthy()
  })
})

describe('what is over or under the assistant', () => {
  it('a drawer makes it inert and closes the conversation; Escape is then not its own', () => {
    setup({ items: [chat('a')] })
    fireEvent.click(robot())
    act(() => { releases.push(pushOverlay()) })
    expect(document.querySelector('.v3-assistant').hasAttribute('inert')).toBe(true)
    expect(talk()).toBeNull()
    act(() => releases.pop()())
    expect(document.querySelector('.v3-assistant').hasAttribute('inert')).toBe(false)
  })

  it('a modal closes the conversation and keeps Escape, but the robot can still get the focus back', () => {
    const { change } = setup()
    fireEvent.click(robot())
    act(() => { releases.push(pushModal(document.createElement('dialog'))) })
    expect(talk()).toBeNull()
    change({ items: [chat('a')] })
    escape()
    expect(bubble()).toBeTruthy()
    expect(document.querySelector('.v3-assistant').hasAttribute('inert')).toBe(false)
  })

  it('hides with the soft keyboard and comes back with the queue, the time and the badge', () => {
    const { vv, restore } = installFakeVisualViewport({ width: 1280, height: 800 })
    const { change } = setup()
    change({ items: [chat('a', 'done')] })
    advance(5000)
    const node = robot()
    const show = (height) => act(() => {
      vv.set({ height })
      vv.fire('resize')
    })
    show(400)
    expect(node.className).toContain('--hidden')
    expect(document.querySelector('.v3-assistant__window').className).toContain('--hidden')
    advance(20_000)
    change({ items: [problem, chat('a', 'done')] })
    show(800)
    expect(robot()).toBe(node)
    expect(node.className).not.toContain('--hidden')
    expect(node.textContent).toBe('1')
    expect(within(bubble()).getByText('1 de 2')).toBeTruthy()
    fireEvent.click(button('Fechar aviso'))
    expect(within(bubble()).getByText('Claude terminou em site.')).toBeTruthy()
    advance(2999)
    expect(bubble()).toBeTruthy()
    advance(1)
    expect(bubble()).toBeNull()
    restore()
  })

  it('on a phone, a press outside sends the whole queue to the badge, but not a press on a toast', () => {
    vi.stubGlobal('matchMedia', (query) => ({ matches: query.includes('767px'), addEventListener() {}, removeEventListener() {} }))
    setup({ items: [chat('a'), problem] })
    const toast = document.createElement('div')
    toast.className = 'v3-toast-region'
    document.body.append(toast)
    fireEvent.pointerDown(toast)
    expect(bubble()).toBeTruthy()
    toast.remove()
    fireEvent.pointerDown(document.body)
    expect(bubble()).toBeNull()
    expect(robot().textContent).toBe('2')
  })

  it('keeps the bubble on a press outside on a large screen', () => {
    setup({ items: [chat('a')] })
    fireEvent.pointerDown(document.body)
    expect(bubble()).toBeTruthy()
  })

  it('lifts the toasts only while it stands in their corner, and not inside a modal', () => {
    const lift = () => document.documentElement.style.getPropertyValue('--v3-toast-lift')
    const room = () => document.documentElement.style.getPropertyValue('--v3-toast-room')
    const { unmount } = setup()
    expect(lift()).toBe('0px')
    expect(parseInt(room(), 10)).toBeGreaterThan(0) // it stands above them
    drag(0, 1000)
    drop()
    expect(lift()).toBe('72px')
    expect(room()).toBe('')
    act(() => { releases.push(pushModal(document.createElement('dialog'))) })
    expect(lift()).toBe('0px')
    act(() => releases.pop()())
    drag(-1000, 0)
    drop()
    expect(lift()).toBe('0px')
    unmount()
    expect(lift()).toBe('')
  })

  it('leaves no timer and no listener behind', () => {
    const removed = vi.spyOn(document, 'removeEventListener')
    const { unmount } = setup({ items: [chat('a')], strict: true, report: { moduleId: 'tasks', message: 'x', state: 'idle' } })
    fireEvent.keyDown(robot(), { key: 'ArrowLeft' })
    drag(-50, 0)
    drop()
    // The storage of jsdom has timers of its own, due at once.
    advance(0)
    unmount()
    expect(vi.getTimerCount()).toBe(0)
    expect(removed.mock.calls.map(([type]) => type)).toEqual(expect.arrayContaining(['keydown', 'pointerdown', 'visibilitychange']))
    removed.mockRestore()
  })
})

describe('the pets of who the notices come from (card 342)', () => {
  const label = () => robot().getAttribute('aria-label')
  const pets = () => [...robot().querySelectorAll('svg.v3-pet')].map((svg) => svg.getAttribute('class').match(/v3-pet--(\w+)/)[1])
  const overdue = {
    moduleId: 'tasks', message: '2 tarefas atrasadas.', state: 'alert', bubble: 'sticky', actions: [{ label: 'Ver atrasadas', onClick: vi.fn() }],
  }
  const openChat = { moduleId: 'projects', scope: 'a', message: 'Chat aberto com Claude.', state: 'idle', waiting: false }
  const phone = () => {
    vi.stubGlobal('matchMedia', (query) => ({ matches: query.includes('767px'), addEventListener() {}, removeEventListener() {} }))
    window.innerWidth = 360
    window.innerHeight = 640
  }

  it('wears the pet of the owner over the chosen one, which comes back after it', () => {
    window.localStorage.setItem(PREFS_KEY, JSON.stringify({ enabled: true, pet: 'fin' }))
    const { change } = setup()
    expect(pets()).toEqual(['fin'])
    change({ items: [chat('a')] })
    expect(pets()).toEqual(['kan'])
    fireEvent.click(button('Ignorar: Chat a, site'))
    expect(pets()).toEqual(['fin'])
  })

  it('stands one pet per module side by side, inside a 360px screen', () => {
    phone()
    setup({ items: [chat('a'), problem], report: overdue })
    advance(REPORT_SETTLE_MS)
    expect(pets()).toEqual(['kan', 'volt', 'tiq'])
    expect(robot().style.width).toBe('152px')
    expect(place().left).toBeGreaterThanOrEqual(12)
    expect(place().left + 152).toBeLessThanOrEqual(348)
    const window_ = bubble().parentElement.style
    expect(parseFloat(window_.left)).toBeGreaterThanOrEqual(8)
    expect(parseFloat(window_.left) + parseFloat(window_.width)).toBeLessThanOrEqual(352)
    fireEvent.click(robot())
    expect(talk().getAttribute('aria-label')).toBe('Conversa com Kan e Volt')
  })

  it('keeps one Kan for any number of chats, and drops only the pet of what was ignored', () => {
    const { change } = setup({ items: [chat('a'), chat('b', 'request', { agentName: 'Codex' })] })
    expect(pets()).toEqual(['kan'])
    expect(robot().textContent).toBe('2')
    change({ items: ['a', 'b', 'c', 'd'].map((key) => chat(key)).concat(problem) })
    expect(pets()).toEqual(['kan', 'volt'])
    expect(within(bubble()).queryByRole('button', { name: 'Ver: undefined' })).toBeNull()
    fireEvent.click(button('Ignorar'))
    expect(pets()).toEqual(['volt'])
    expect(robot().textContent).toBe('1')
  })

  describe('while the "working" bubble is on the screen', () => {
    const brief = { moduleId: 'projects', scope: 'k', message: 'Claude está trabalhando.', state: 'thinking', bubble: 'brief', turnKey: 1, actions: [] }
    const chooseFin = () => window.localStorage.setItem(PREFS_KEY, JSON.stringify({ enabled: true, pet: 'fin' }))

    it('shows who is talking instead of the chosen pet, until the bubble is gone', () => {
      chooseFin()
      setup({ report: brief, active: { k: { status: 'running' } } })
      expect(pets()).toEqual(['fin'])
      advance(REPORT_SETTLE_MS)
      expect(label()).toBe('Assistente Kan, falando. 0 avisos. Abrir')
      advance(BUBBLE_MS.brief - 1)
      expect(label()).toMatch(/Kan, falando/)
      advance(1)
      expect(bubble()).toBeNull()
      expect(pets()).toEqual(['fin'])
    })

    it('shows the pet of the report instead of the one of the open module', () => {
      setup({ report: brief })
      expect(pets()).toEqual(['tiq'])
      advance(REPORT_SETTLE_MS)
      expect(pets()).toEqual(['kan'])
      advance(BUBBLE_MS.brief)
      expect(pets()).toEqual(['tiq'])
    })

    it('stands beside a pet with a notice, without moving that one again', () => {
      const { change } = setup({ items: [problem] })
      fireEvent.click(button('Fechar aviso'))
      advance(ALERT_MOVES_MS)
      const still = () => robot().querySelector('svg.v3-pet--volt animate, svg.v3-pet--volt animateTransform') === null
      expect(still()).toBe(true)
      change({ report: brief })
      advance(REPORT_SETTLE_MS)
      expect(label()).toBe('Assistente Volt, com erro; Kan, falando. 1 aviso. Abrir')
      expect(still()).toBe(true)
      advance(BUBBLE_MS.brief)
      expect(pets()).toEqual(['volt'])
      expect(still()).toBe(true)
    })

    it('keeps one pet with the stronger state when its module already has a notice', () => {
      setup({ items: [chat('a')], report: brief })
      fireEvent.click(button('Fechar aviso'))
      advance(REPORT_SETTLE_MS)
      expect(within(bubble()).getByText(brief.message)).toBeTruthy()
      expect(label()).toBe('Assistente Kan, com dúvida. 1 aviso. Abrir')
    })
  })

  it.each([
    ['sub-agents or shells of the open chat', { openKey: 'a', report: { ...openChat, state: 'thinking' } }],
    ['a running automation', { runsActive: true }],
  ])('works and does not sleep with %s', (_label, situation) => {
    setup(situation)
    expect(label()).toMatch(/pensando/)
    advance(ASLEEP_AFTER_MS)
    expect(label()).toMatch(/pensando/)
  })

  it('does not believe a turn of a chat still being replayed', () => {
    setup({ openKey: 'a', report: { ...openChat, state: 'thinking', waiting: undefined } })
    expect(label()).toMatch(/ocioso/)
    advance(ASLEEP_AFTER_MS)
    expect(label()).toMatch(/dormindo/)
  })

  it('asks while the open chat waits, with no bubble nor badge, and goes back once answered', () => {
    const waiting = { ...openChat, state: 'alert', waiting: true }
    const { change } = setup({ openKey: 'a', report: waiting })
    advance(REPORT_SETTLE_MS)
    expect(label()).toBe('Assistente Kan, com dúvida. 0 avisos. Abrir')
    expect(bubble()).toBeNull()
    advance(ASLEEP_AFTER_MS)
    expect(label()).toMatch(/com dúvida/)
    change({ report: openChat })
    advance(REPORT_SETTLE_MS)
    expect(label()).toBe('Assistente Tiq, ocioso. 0 avisos. Abrir')
  })

  it('shows an error for the open chat that failed', () => {
    setup({ openKey: 'a', report: { ...openChat, state: 'alert', failed: true, waiting: undefined } })
    advance(REPORT_SETTLE_MS)
    expect(label()).toMatch(/Kan, com erro/)
  })

  it('is happy while a "finished" has its bubble, and "Ignorar" takes it off the conversation too', () => {
    const { change } = setup()
    change({ items: [chat('a', 'done')] })
    expect(label()).toMatch(/Kan, feliz/)
    fireEvent.click(button('Ignorar: Chat a, site'))
    expect(label()).toMatch(/Tiq/)
    fireEvent.click(robot())
    expect(within(talk()).queryByRole('button', { name: /Chat a/ })).toBeNull()
  })

  it('offers "Ignorar" on each "finished" of the conversation', () => {
    setup({ items: [chat('a', 'done')] })
    fireEvent.click(robot())
    fireEvent.click(button('Ignorar: Chat a, site'))
    expect(within(talk()).queryByRole('button', { name: /Chat a/ })).toBeNull()
  })

  it('ignores a "sticky" until its situation is over, and tells it when it comes back', () => {
    const { change } = setup({ report: overdue, items: [chat('a')] })
    advance(REPORT_SETTLE_MS)
    expect(pets()).toEqual(['kan', 'tiq'])
    // The request leaves the bubble; its pet stays, and the "sticky" comes next.
    fireEvent.click(button('Fechar aviso'))
    expect(pets()).toEqual(['kan', 'tiq'])
    const settle = (report) => {
      change({ report })
      advance(REPORT_SETTLE_MS)
    }
    expect(button('Ver atrasadas')).toBeTruthy()
    fireEvent.click(button('Ignorar'))
    expect(pets()).toEqual(['kan'])
    settle({ ...overdue, message: '3 tarefas atrasadas.' })
    expect(pets()).toEqual(['kan'])
    settle({ moduleId: 'tasks', message: 'Tudo em dia.', state: 'idle', actions: [] })
    settle(overdue)
    expect(pets()).toEqual(['kan', 'tiq'])
  })

  it('renders no animation with reduced motion, and still tells each situation', () => {
    vi.stubGlobal('matchMedia', (query) => ({ matches: query.includes('reduced-motion'), addEventListener() {}, removeEventListener() {} }))
    setup({ items: [chat('a'), problem] })
    expect(robot().querySelectorAll('animate, animateTransform')).toHaveLength(0)
    expect(label()).toMatch(/Kan, com dúvida; Volt, com erro/)
  })
})

describe('cards with questions', () => {
  const ONE = 'Tem um card que precisa da sua atenção.'
  const card = (id, lastQuestionId) => ({
    id: `card:${id}`, type: 'request', product: 'board', agentName: null, name: `Card ${id}`, projectName: 'site', since: 1,
    target: `/board?card=${id}`, lastQuestionId,
  })
  const readyWithCards = { ...READY, cards: 'ready' }
  const open = (state) => setup({ sources: readyWithCards, ...state })

  it('says the sentence once, and "Ver" opens the card', () => {
    open({ items: [card(1, 4)] })
    advance(0)
    expect(said()).toEqual([ONE])
    expect(within(bubble()).getByText(ONE)).toBeTruthy()
    expect(robot().textContent).toBe('1')
    expect(robot().getAttribute('aria-label')).toMatch(/Navi, com dúvida/)
    fireEvent.click(button('Ver: Card 1, site'))
    expect(navigate).toHaveBeenCalledWith('/board?card=1')
    expect(bubble()).toBeNull()
  })

  it('with several cards there is one bubble, and "Ver todos" lists each one', () => {
    open({ items: [1, 2, 3, 4].map((id) => card(id, id)) })
    advance(0)
    expect(said()).toEqual(['Tem 4 cards precisando da sua atenção.'])
    expect(within(bubble()).queryByRole('button', { name: /^Ver:/ })).toBeNull()
    fireEvent.click(button('Ver todos'))
    expect(within(talk()).getByText('Tem 4 cards precisando da sua atenção.')).toBeTruthy()
    expect(within(talk()).getAllByRole('button', { name: /^Ir para lá: Card/ })).toHaveLength(4)
    expect(within(talk()).queryByText('Ninguém está esperando você agora.')).toBeNull()
  })

  it('does not count the cards as chats', () => {
    open({ items: [chat('a'), card(1, 1), card(2, 2)] })
    fireEvent.click(robot())
    expect(within(talk()).getByText('Um chat está esperando você. Quer ir até lá?')).toBeTruthy()
  })

  it('"Ignorar" survives a reload; a partial answer stays quiet and a new question comes back', () => {
    const first = open({ items: [card(1, 4), card(2, 9)] })
    advance(0)
    fireEvent.click(button('Ignorar'))
    expect(bubble()).toBeNull()
    expect(robot().textContent).toBe('')
    expect(window.localStorage.getItem(IGNORED_QUESTION_KEY)).toBe('9')
    first.unmount()
    announce.mockClear()

    const { change } = open({ items: [card(1, 4), card(2, 7)] })
    advance(0)
    expect(bubble()).toBeNull()
    expect(said()).toEqual([])
    change({ items: [card(1, 4), card(2, 7), card(3, 10)] })
    advance(0)
    expect(within(bubble()).getByText('Tem 3 cards precisando da sua atenção.')).toBeTruthy()
    expect(said()).toEqual(['Tem 3 cards precisando da sua atenção.'])
  })

  it('a failed read keeps what was ignored and does not claim that nobody waits', () => {
    const { change } = open({ items: [card(1, 4)] })
    advance(0)
    fireEvent.click(button('Ignorar: Card 1, site'))
    change({ items: [], sources: { ...READY, cards: 'failed' } })
    fireEvent.click(robot())
    expect(within(talk()).queryByText('Ninguém está esperando você agora.')).toBeNull()
    change({ items: [card(1, 4)], sources: readyWithCards })
    expect(window.localStorage.getItem(IGNORED_QUESTION_KEY)).toBe('4')
    expect(robot().textContent).toBe('')
  })

  it('keeps "Ignorar" in memory when the device refuses the storage', () => {
    const refused = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('refused') })
    const { change } = open({ items: [card(1, 4)] })
    advance(0)
    fireEvent.click(button('Ignorar: Card 1, site'))
    change({ items: [card(1, 4)] })
    expect(bubble()).toBeNull()
    expect(robot().textContent).toBe('')
    refused.mockRestore()
  })

  it('turned off, the "Avisos" list has the cards, said once, and they get no bubble when turned on', () => {
    window.localStorage.setItem(PREFS_KEY, JSON.stringify({ enabled: false }))
    open({ items: [card(1, 4)] })
    advance(0)
    expect(said()).toEqual([ONE])
    expect(bubble()).toBeNull()
  })
})
