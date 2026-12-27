// QA coverage of the contingencies of the assistant: Escape under a drawer and in a terminal, "Ignorar" while a source
// fails, a gesture the system takes from a saved place, and the focus when the bubble goes away.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { installPointerCapture } from '../../../../test/fakeVisualViewport.js'
import { moduleById } from '../../modules.js'
import { AttentionContext } from '../../sessions/useAttention.js'
import { INERT_SESSIONS, ProjectsSessionsContext } from '../../sessions/useProjectsSessions.js'
import { pushOverlay } from '../Dialog/modalStack.js'
import { POSITION_KEY } from './assistantGeometry.js'
import { FIRST_READ_LIMIT_MS } from './useAssistantNotices.js'

// Stable, as the real one: the sync effect of the notices depends on it.
const announce = vi.fn()
vi.mock('../StatusAnnouncer/StatusAnnouncer.jsx', () => ({ useAnnounce: () => announce }))
const { default: Assistant } = await import('./Assistant.jsx')
const { AssistantPrefsProvider } = await import('./AssistantPrefsContext.jsx')

const READY = { chats: 'ready', terminals: 'ready', runs: 'ready' }
const request = {
  id: 'chat:a', type: 'request', product: 'projects', agentName: 'Claude', name: 'Chat a', projectName: 'site', since: 1,
  target: '/projects/chat/a',
}
const problem = {
  id: 'run:1', type: 'problem', product: 'automations', agentName: null, name: 'Revisar card', projectName: 'site', since: 1,
  target: '/automations/runs?run=1',
}
const releases = []

function setup(initial = {}) {
  let current = { items: [], sources: READY, ...initial }
  const tree = () => (
    <ProjectsSessionsContext.Provider value={{ ...INERT_SESSIONS, projectsLive: { active: {}, persisted: {} } }}>
      <AssistantPrefsProvider>
      <AttentionContext.Provider value={{ items: current.items, sources: current.sources }}>
        <main className="v3-shell__screen"><textarea aria-label="Terminal" /></main>
        <Assistant module={moduleById('tasks')} report={null} openKey={null} location="/tasks" navigate={vi.fn()} />
      </AttentionContext.Provider>
      </AssistantPrefsProvider>
    </ProjectsSessionsContext.Provider>
  )
  const view = render(tree())
  return {
    ...view,
    change: (next) => {
      current = { ...current, ...next }
      view.rerender(tree())
    },
  }
}

const robot = () => screen.getByRole('button', { name: /^Assistente/ })
const bubble = () => screen.queryByRole('region', { name: 'Aviso do assistente' })
const talk = () => screen.queryByRole('dialog')
const button = (name) => screen.getByRole('button', { name })
const place = () => ({ left: parseFloat(robot().style.left), top: parseFloat(robot().style.top) })
const pointer = (type, x, y) => {
  const event = new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, button: 0 })
  Object.defineProperties(event, { pointerId: { value: 1 }, isPrimary: { value: true } })
  return fireEvent(robot(), event)
}

let capture
beforeEach(() => {
  vi.useFakeTimers()
  announce.mockClear()
  window.localStorage.clear()
  window.innerWidth = 1280
  window.innerHeight = 800
  capture = installPointerCapture()
})
afterEach(() => {
  cleanup()
  act(() => { while (releases.length) releases.pop()() })
  capture.restore()
  vi.useRealTimers()
})

describe('Escape that belongs to someone else', () => {
  it('under a drawer, closes nothing and is not used up', () => {
    setup({ items: [request] })
    act(() => { releases.push(pushOverlay()) })
    // fireEvent returns false when a listener called preventDefault.
    expect(fireEvent.keyDown(document.body, { key: 'Escape' })).toBe(true)
    expect(bubble()).toBeTruthy()
  })

  it('typed in a terminal, leaves the conversation open and reaches the agent untouched', () => {
    setup()
    fireEvent.click(robot())
    const terminal = screen.getByLabelText('Terminal')
    act(() => terminal.focus())
    expect(fireEvent.keyDown(terminal, { key: 'Escape' })).toBe(true)
    expect(talk()).toBeTruthy()
  })
})

describe('"Ignorar" while the source of the item fails', () => {
  it.each([
    ['a failed run, reading the runs', problem, 'runs', 'Ignorar: Revisar card, site'],
    ['a request, reading the terminals', request, 'terminals', 'Ignorar: Chat a, site'],
  ])('is kept for %s', (_label, item, source, name) => {
    const { change } = setup({ items: [item] })
    fireEvent.click(button(name))
    change({ items: [], sources: { ...READY, [source]: 'failed' } })
    change({ items: [item], sources: READY })
    expect(bubble()).toBeNull()
    expect(robot().textContent).toBe('')
  })
})

describe('a gesture the system takes from a robot the person had already placed', () => {
  it('goes back to the saved place, not to the default, and the next drag works', () => {
    window.localStorage.setItem(POSITION_KEY, '{"v":1,"x":0.5,"y":0.5}')
    setup()
    const from = place()
    const saved = window.localStorage.getItem(POSITION_KEY)
    pointer('pointerdown', 100, 100)
    pointer('pointermove', 200, 180)
    pointer('pointercancel', 0, 0)
    pointer('lostpointercapture', 0, 0)
    expect(place()).toEqual(from)
    expect(window.localStorage.getItem(POSITION_KEY)).toBe(saved)
    pointer('pointerdown', 100, 100)
    pointer('pointermove', 150, 100)
    pointer('pointerup', 0, 0)
    pointer('lostpointercapture', 0, 0)
    expect(place().left).toBeCloseTo(from.left + 50)
    expect(window.localStorage.getItem(POSITION_KEY)).not.toBe(saved)
  })
})

describe('the time of a bubble under the pointer', () => {
  const finished = { ...request, id: 'chat:d', type: 'done', name: 'Chat d' }
  const wait = () => act(() => { vi.advanceTimersByTime(20_000) })

  it('stays stopped when another bubble takes the place of the one closed there', () => {
    const { change } = setup()
    change({ items: [request, finished] })
    fireEvent.pointerEnter(bubble().parentElement)
    fireEvent.click(button('Fechar aviso'))
    wait()
    expect(bubble()).toBeTruthy()
  })

  it('runs again when the window went away under the pointer', () => {
    const { change } = setup()
    change({ items: [finished] })
    fireEvent.pointerEnter(bubble().parentElement)
    fireEvent.click(button('Fechar aviso'))
    change({ items: [] })
    change({ items: [finished] })
    expect(bubble()).toBeTruthy()
    wait()
    expect(bubble()).toBeNull()
  })
})

describe('a first read that is late', () => {
  it.each(['loading', 'failed'])('is told as one summary when the chats were still %s', (state) => {
    const { change } = setup({ sources: { chats: state, terminals: state, runs: 'ready' } })
    act(() => { vi.advanceTimersByTime(FIRST_READ_LIMIT_MS) })
    change({ items: ['a', 'b', 'c'].map((key) => ({ ...request, id: `chat:${key}` })), sources: READY })
    expect(announce.mock.calls).toEqual([['3 avisos esperando você.']])
  })
})

describe('the focus when the last bubble goes away', () => {
  it.each([
    ['is closed by the person', () => fireEvent.click(button('Fechar aviso'))],
    ['is resolved somewhere else', ({ change }) => change({ items: [] })],
  ])('returns to the robot when the bubble %s', (_label, leave) => {
    const view = setup({ items: [request] })
    act(() => button('Fechar aviso').focus())
    leave(view)
    expect(bubble()).toBeNull()
    expect(document.activeElement).toBe(robot())
  })

  it('goes to the list of the conversation when the focused item is resolved somewhere else', () => {
    const { change } = setup({ items: [request, problem] })
    fireEvent.click(robot())
    act(() => button('Ir para lá: Chat a, site').focus())
    change({ items: [problem] })
    expect(document.activeElement).toBe(within(talk()).getByRole('list'))
  })
})
