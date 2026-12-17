import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, cleanup, within, fireEvent, act } from '@testing-library/react'
import MonitorScreen, { DESKTOP_QUERY } from './MonitorScreen.jsx'
import { BUSY_RECHECK_MS } from './TerminalPanel.jsx'

// The real TerminalPanel, TerminalFrame and useTerminalSurface: only xterm and the socket are doubles. The xterm
// double moves the DOM focus in focus(), as the real one does, so a panel that grabs it is seen here.
vi.mock('@xterm/xterm', () => ({
  Terminal: class {
    constructor(options) {
      this.options = { ...options }
      this.cols = 80
      this.rows = 24
      this.textarea = document.createElement('textarea')
      this.textarea.setAttribute('aria-label', 'xterm input')
    }
    focus() { this.textarea.focus() }
    loadAddon() {}
    open(element) { element.appendChild(this.textarea) }
    onData() { return { dispose() {} } }
    onResize() { return { dispose() {} } }
    write() {}
    dispose() { this.textarea.remove() }
  },
}))
vi.mock('@xterm/addon-fit', () => ({ FitAddon: class { fit() {} } }))
vi.mock('@xterm/addon-webgl', () => ({ WebglAddon: class { dispose() {} } }))
vi.mock('@xterm/addon-web-links', () => ({ WebLinksAddon: class {} }))

// The screen test drives the rows by hand: neither the polling nor the stored grid is under test here.
const screenData = vi.hoisted(() => ({ rows: [], panels: [] }))
vi.mock('./useActivity.js', () => ({
  useActivity: () => ({ status: 'ready', rows: screenData.rows, schedules: null, error: null, refetch: () => {} }),
}))
// Only the hook is replaced (the texts of the grids stay the real ones): one saved grid holding the panels of the test.
vi.mock('./useMonitorLayout.js', async (importOriginal) => ({
  ...(await importOriginal()),
  useMonitorLayout: () => {
    const active = { id: 'g1', name: 'Grade 1', panels: screenData.panels, revision: 1, position: 0, persisted: true }
    const done = () => Promise.resolve({ ok: true, layout: active })
    return {
      status: 'ready', layouts: [active], limits: { max_layouts: 8, max_panels: 12, max_terminal_panels: 6, max_name_length: 24 },
      activeId: 'g1', active, panels: screenData.panels, busy: false, notice: null, undo: null,
      select: () => {}, create: done, rename: done, remove: done, undoRemove: done, dismissUndo: () => {}, dismissNotice: () => {},
      move: done, pin: done, unpin: done, retry: () => {},
    }
  },
}))

const sockets = []
class FakeWebSocket {
  static CONNECTING = 0
  static OPEN = 1
  readyState = FakeWebSocket.CONNECTING
  constructor() { sockets.push(this) }
  send() {}
  close() {}
}

const waitingRow = {
  kind: 'run', id: 'w', title: 'Rodar w', status: 'waiting_retry', origin: 'automation', agent_kind: 'terminal', panel: 'terminal',
  refs: { run_id: 'w' }, started_at: 100, ended_at: null, attempt_count: 1, retry_max: 2, next_attempt_at: 1765303000,
  parent_run_id: null, chain_depth: 0,
}
const runningRow = { ...waitingRow, status: 'running', next_attempt_at: null, refs: { run_id: 'w', attempt_id: 'a2' } }

describe('focus when a terminal panel of the grid leaves the waiting state', () => {
  const waiting = { actions: { retryNow: vi.fn(() => Promise.resolve()), switchAgent: vi.fn(), cancel: vi.fn(), ack: vi.fn() }, notify: vi.fn() }
  const element = () => <MonitorScreen source="project" workspaceKey="w1" navigate={vi.fn()} waiting={waiting} />

  beforeEach(() => {
    vi.stubGlobal('WebSocket', FakeWebSocket)
    vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
    // Desktop: the queue stays open beside the grid, so its search box is reachable.
    vi.stubGlobal('matchMedia', (query) => ({ matches: query === DESKTOP_QUERY, addEventListener() {}, removeEventListener() {} }))
    screenData.rows = [waitingRow]
    screenData.panels = [{ kind: 'terminal', ref: { run_id: 'w' } }]
  })

  afterEach(() => {
    cleanup()
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  // Re-renders with the running row and lets the delayed focus of the visibility effect run.
  async function startAttempt(rerender) {
    screenData.rows = [runningRow]
    rerender(element())
    await act(async () => { await vi.advanceTimersByTimeAsync(100) })
    expect(screen.getByRole('textbox', { name: 'xterm input' })).toBeTruthy()
  }

  it('leaves the focus on the panel title after "Retentar agora" (CA20, CA21)', async () => {
    vi.useFakeTimers()
    const { rerender } = render(element())
    const grid = screen.getByRole('region', { name: 'Grade ao vivo' })
    const retry = within(grid).getByRole('button', { name: /Retentar agora/ })
    act(() => retry.focus())
    fireEvent.click(retry)
    await act(async () => {})
    await startAttempt(rerender)
    expect(document.activeElement).toBe(within(grid).getByRole('heading', { level: 3, name: 'Rodar w' }))
  })

  it('leaves the focus in the queue search when the terminal mounts (CA22)', async () => {
    vi.useFakeTimers()
    const { rerender } = render(element())
    const search = screen.getByRole('searchbox', { name: 'Buscar na fila' })
    act(() => search.focus())
    await startAttempt(rerender)
    expect(document.activeElement).toBe(search)
  })

  // The person asked for this terminal again: the button they pressed is gone, so the new terminal takes the focus.
  it('gives the focus to the terminal reopened with "Tentar de novo", and not to the one of the next attempt', async () => {
    vi.useFakeTimers()
    const { rerender } = render(element())
    await startAttempt(rerender)
    await act(async () => { sockets.at(-1).onclose({ code: 1000 }) })
    const reopen = screen.getByRole('button', { name: 'Tentar de novo' })
    act(() => reopen.focus())
    fireEvent.click(reopen)
    await act(async () => { await vi.advanceTimersByTimeAsync(100) })
    expect(document.activeElement).toBe(screen.getByRole('textbox', { name: 'xterm input' }))

    const search = screen.getByRole('searchbox', { name: 'Buscar na fila' })
    act(() => search.focus())
    screenData.rows = [{ ...runningRow, refs: { run_id: 'w', attempt_id: 'a3' } }]
    rerender(element())
    await act(async () => { await vi.advanceTimersByTimeAsync(100) })
    expect(document.activeElement).toBe(search)
  })

  it('does not pull the focus from the search when the recheck of a "busy" remounts a reopened terminal', async () => {
    vi.useFakeTimers()
    const { rerender } = render(element())
    await startAttempt(rerender)
    await act(async () => { sockets.at(-1).onclose({ code: 1000 }) })
    const reopen = screen.getByRole('button', { name: 'Tentar de novo' })
    act(() => reopen.focus())
    fireEvent.click(reopen)
    await act(async () => { await vi.advanceTimersByTimeAsync(100) })

    const before = sockets.length
    await act(async () => { await sockets.at(-1).onmessage({ data: JSON.stringify({ type: 'busy' }) }) })
    const search = screen.getByRole('searchbox', { name: 'Buscar na fila' })
    act(() => search.focus())
    await act(async () => { await vi.advanceTimersByTimeAsync(BUSY_RECHECK_MS + 100) })
    expect(sockets.length).toBe(before + 1)
    expect(document.activeElement).toBe(search)
  })
})
