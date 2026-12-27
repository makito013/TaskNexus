import { StrictMode } from 'react'
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { act, cleanup, render } from '@testing-library/react'

const announce = vi.fn()
vi.mock('./StatusAnnouncer.jsx', () => ({ useAnnounce: () => announce }))
const { default: ScreenReportAnnouncer, REPORT_SETTLE_MS } = await import('./ScreenReportAnnouncer.jsx')

const advance = (ms) => act(() => { vi.advanceTimersByTime(ms) })
const spoken = () => announce.mock.calls.map(([text]) => text)

function setup(first = null) {
  const view = render(<ScreenReportAnnouncer report={first} />)
  const change = (report) => view.rerender(<ScreenReportAnnouncer report={report} />)
  const settle = (report) => {
    change(report)
    advance(REPORT_SETTLE_MS)
  }
  return { ...view, change, settle }
}

const chat = (extra) => ({ moduleId: 'projects', scope: 'chat-1', state: 'alert', ...extra })
const waiting = (extra) => chat({ message: 'Claude está esperando você.', announce: true, ...extra })
const working = (turnKey, extra) => chat({ message: 'Claude está trabalhando.', announce: true, bubble: 'brief', turnKey, ...extra })
const idle = chat({ message: 'Chat aberto com Claude.', state: 'idle' })

describe('ScreenReportAnnouncer', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    announce.mockClear()
  })
  afterEach(() => {
    cleanup()
    vi.useRealTimers()
  })

  it('says only the reports that ask for it', () => {
    const { settle } = setup()
    settle(idle)
    settle(chat({ message: 'Erro.', bubble: 'sticky' }))
    expect(spoken()).toEqual([])
    settle(waiting())
    expect(spoken()).toEqual(['Claude está esperando você.'])
  })

  it('waits for the report to stop changing', () => {
    const { change, settle } = setup()
    change(working(1))
    advance(REPORT_SETTLE_MS - 1)
    settle(idle)
    expect(spoken()).toEqual([])
  })

  it('does not repeat an equal report that came in a new object', () => {
    const { settle } = setup()
    settle(waiting({ actions: [] }))
    settle(waiting({ actions: [] }))
    expect(spoken()).toHaveLength(1)
  })

  it('does not repeat a text that only went silent and came back', () => {
    const overdue = { moduleId: 'tasks', message: '1 atrasada. Quer ver?', state: 'alert' }
    const { settle } = setup()
    settle({ ...overdue, announce: true })
    settle(overdue)
    settle({ ...overdue, announce: true })
    expect(spoken()).toEqual(['1 atrasada. Quer ver?'])
  })

  it('says a text that was silent (the replay of a chat) when it starts to ask for it', () => {
    const { settle } = setup()
    settle(waiting({ announce: undefined }))
    expect(spoken()).toEqual([])
    settle(waiting())
    expect(spoken()).toEqual(['Claude está esperando você.'])
  })

  it('says "working" once per turn and every new wait', () => {
    const { settle } = setup()
    settle(working(1))
    settle(waiting())
    settle(working(1))
    settle(waiting())
    settle(working(2))
    expect(spoken()).toEqual([
      'Claude está trabalhando.', 'Claude está esperando você.', 'Claude está esperando você.', 'Claude está trabalhando.',
    ])
  })

  it('tells apart two chats of the same agent', () => {
    const { settle } = setup()
    settle(waiting())
    settle(waiting({ scope: 'chat-2' }))
    expect(spoken()).toHaveLength(2)
  })

  it('says again a failure that came back after a new read, however short', () => {
    const failure = { moduleId: 'board', message: 'Não consegui carregar.', state: 'alert', announce: true }
    const { settle, change } = setup()
    settle(failure)
    change({ moduleId: 'board', message: 'Pronto.', state: 'idle', loading: true })
    settle(failure)
    expect(spoken()).toHaveLength(2)
  })

  it('says it once under StrictMode and leaves no timer behind', () => {
    const { unmount } = render(<StrictMode><ScreenReportAnnouncer report={waiting()} /></StrictMode>)
    advance(REPORT_SETTLE_MS)
    expect(spoken()).toHaveLength(1)
    unmount()
    expect(vi.getTimerCount()).toBe(0)
  })
})
