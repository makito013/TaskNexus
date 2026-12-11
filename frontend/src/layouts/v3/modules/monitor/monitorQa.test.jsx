// QA of phase F (monitor): edges the Dev's suites leave open. Each block says what it guards.
import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, screen, fireEvent, cleanup, act, waitFor } from '@testing-library/react'
import { installDialogElementStub } from '../../../../test/dialogElementStub.js'
import { routeForPath, projectsMonitorPath } from '../../modules.js'
import ActivityList from './ActivityList.jsx'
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

  it('"Soltar" during the recheck pause cancels it (no attach after unmount)', () => {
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

describe('the projects monitor route', () => {
  it.each(['Meu Projeto', 'Finanças', '.w5', 'a:b'])('round-trips the key %s', (key) => {
    expect(routeForPath(projectsMonitorPath(key))).toEqual({ moduleId: 'projects', view: 'monitor', sessionKey: null, workspaceKey: key })
  })

  it.each(['/projects/monitor/__none', '/projects/monitor/..', '/projects/monitor/a%2Fb', '/projects/monitor/%E0%A4%A', '/projects/monitor/a%3Fb'])(
    'refuses %s',
    (path) => {
      expect(routeForPath(path)).toBeNull()
    },
  )

  it('the bare path is the monitor with no project; a workspace named "monitor" keeps its own path', () => {
    expect(routeForPath('/projects/monitor')).toEqual({ moduleId: 'projects', view: 'monitor', sessionKey: null, workspaceKey: '' })
    expect(routeForPath('/projects/w/monitor')).toMatchObject({ view: 'workspace', workspaceKey: 'monitor' })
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

describe('ActivityList of a project: a chat switched to the terminal (same key as its PTY)', () => {
  // The backend lists the chat row (status switched_to_pty) AND the process row with the same session key.
  const key = 'proj::claude::ab12cd'
  const rows = [
    { kind: 'chat', id: key, title: 'Chat A', status: 'switched_to_pty', origin: 'manual', agent_kind: 'claude', panel: 'chat', refs: { chat_session_key: key } },
    { kind: 'process', id: key, title: 'Chat A', status: 'running', origin: 'manual', agent_kind: 'claude', panel: null, refs: { pty_session_key: key } },
  ]

  // QA bug F-1: rowKey collided and byKey kept the process row, so the marked chat was dropped.
  it('the chat row that has a checkbox can still be pinned', async () => {
    const onPin = vi.fn(() => Promise.resolve({ ok: true }))
    render(<ActivityList status="ready" rows={rows} pinnedKeys={new Set()} pinnedTerminals={0} onPin={onPin} onUnpin={vi.fn()} onRetry={vi.fn()} onOpenProcess={vi.fn()} />)
    fireEvent.click(screen.getByRole('checkbox', { name: 'Selecionar Chat A' }))
    await waitFor(() => expect(screen.getByRole('button', { name: 'Fixar (1)' })).toBeTruthy())
  })
})
