// QA of phase F (monitor): edges the Dev's suites leave open. Each block says what it guards.
import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, screen, fireEvent, cleanup, act, waitFor } from '@testing-library/react'
import { installDialogElementStub } from '../../../../test/dialogElementStub.js'
import TerminalPanel, { BUSY_RECHECK_MS, CLOSE_TAKEN_OVER } from './TerminalPanel.jsx'
import { scanChatSource } from '../chat/chatWriteGuard.test.js'
import { effectiveColumns } from './LiveGrid.jsx'

installDialogElementStub()

const mounts = []
vi.mock('../chat/terminal/TerminalFrame.jsx', async () => {
  const { useEffect } = await import('react')
  return {
    default: function FakeFrame(props) {
      useEffect(() => {
        mounts.push(props)
      }, [])
      return <div data-testid="terminal" />
    },
  }
})

afterEach(() => {
  cleanup()
  mounts.length = 0
  vi.useRealTimers()
})

const terminalRow = { kind: 'run', id: 'r1', title: 'Deploy', status: 'running', origin: 'automation', agent_kind: 'terminal', panel: 'terminal', refs: { run_id: 'r1', attempt_id: 'a1' } }
const latest = () => mounts.at(-1)
const frame = (data) => act(() => latest().onControlFrame(data))
const everyAttachTakesOver = () => mounts.map((mount) => mount.connection.initFrame({ cols: 1, rows: 1 }).takeover)

describe('TerminalPanel never takes another device\'s terminal without the confirmation', () => {
  it('a busy after a good read (a reconnection) rechecks once without taking over, then asks', () => {
    vi.useFakeTimers()
    render(<TerminalPanel panelId="p" row={terminalRow} title="Deploy" caption="" attemptId="a1" agentName="terminal" onUnpin={vi.fn()} />)
    frame({ type: 'ready', state: 'running' })
    // The network dropped; meanwhile another device attached: the reconnection gets busy.
    frame({ type: 'busy' })
    act(() => vi.advanceTimersByTime(BUSY_RECHECK_MS))
    frame({ type: 'busy' })
    expect(screen.getByText('Este terminal está aberto em outro aparelho.')).toBeTruthy()
    // Nothing more happens by itself, however long it waits.
    act(() => vi.advanceTimersByTime(60_000))
    expect(everyAttachTakesOver()).toEqual([false, false])
  })

  it('a second busy before the recheck fires asks at once and never chains attaches', () => {
    vi.useFakeTimers()
    render(<TerminalPanel panelId="p" row={terminalRow} title="Deploy" caption="" attemptId="a1" agentName="terminal" onUnpin={vi.fn()} />)
    frame({ type: 'busy' })
    frame({ type: 'busy' })
    act(() => vi.advanceTimersByTime(BUSY_RECHECK_MS * 5))
    expect(screen.getByText('Este terminal está aberto em outro aparelho.')).toBeTruthy()
    expect(mounts).toHaveLength(1)
    expect(everyAttachTakesOver()).toEqual([false])
  })

  it('after 4409 nothing reattaches by itself, even after a long wait', () => {
    vi.useFakeTimers()
    render(<TerminalPanel panelId="p" row={terminalRow} title="Deploy" caption="" attemptId="a1" agentName="terminal" onUnpin={vi.fn()} />)
    act(() => latest().connection.onTerminalClose(CLOSE_TAKEN_OVER))
    act(() => vi.advanceTimersByTime(60_000))
    expect(mounts).toHaveLength(1)
    expect(screen.getByText('Outro aparelho assumiu este terminal.')).toBeTruthy()
  })

  it('"Tirar" during the recheck pause cancels it (no attach after unmount)', () => {
    vi.useFakeTimers()
    const { unmount } = render(<TerminalPanel panelId="p" row={terminalRow} title="Deploy" caption="" attemptId="a1" agentName="terminal" onUnpin={vi.fn()} />)
    frame({ type: 'busy' })
    unmount()
    act(() => vi.advanceTimersByTime(BUSY_RECHECK_MS * 2))
    expect(mounts).toHaveLength(1)
  })
})

describe('effectiveColumns = min(chosen, floor(width / 300))', () => {
  it.each([
    [3, 899, 2], [3, 900, 3], [6, 1799, 5], [6, 1800, 6], [1, 5000, 1], [5, 299, 1], [4, 0, 4],
  ])('chosen %i at %i px draws %i', (chosen, width, expected) => {
    expect(effectiveColumns(chosen, width)).toBe(expected)
  })
})

describe('the read-only chat feed guard', () => {
  // QA finding F-4: the detector used to know only `.send(`.
  it('goes red on a destructured send, not only on `.send(`', () => {
    const imports = "import { connect } from '../../../../services/chatSocket.js'"
    const source = `${imports}\nconst { send } = connect(key, handlers)\nsend({ type: 'send', text: 'hi' })`
    expect(scanChatSource('useChatPanelFeed.js', source).join()).toMatch(/never sends/)
  })
})

