import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, cleanup, within, fireEvent, act } from '@testing-library/react'
import LiveGrid from './LiveGrid.jsx'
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
  let row
  const element = () => (
    <>
      <input type="search" aria-label="Buscar" />
      <LiveGrid
        gridId="g"
        name="Grade"
        panels={[{ kind: 'terminal', ref: { run_id: 'w' } }]}
        rowsByKey={new Map([['w', row]])}
        panelsPerRow={1}
        gate={{ isOpen: () => true, connect() {}, onVisibleChange() {}, onReadingChange() {} }}
        waiting={waiting}
      />
    </>
  )

  beforeEach(() => {
    vi.stubGlobal('WebSocket', FakeWebSocket)
    vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
    row = waitingRow
  })

  afterEach(() => {
    cleanup()
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  // Re-renders with the running row and lets the delayed focus of the visibility effect run.
  async function startAttempt(rerender) {
    row = runningRow
    rerender(element())
    await act(async () => { await vi.advanceTimersByTimeAsync(100) })
    expect(screen.getByRole('textbox', { name: 'xterm input' })).toBeTruthy()
  }

  it('leaves the focus on the panel title after "Retentar agora" (CA20, CA21)', async () => {
    vi.useFakeTimers()
    const { rerender } = render(element())
    const grid = screen.getByRole('region', { name: 'Grade' })
    const retry = within(grid).getByRole('button', { name: /Retentar agora/ })
    act(() => retry.focus())
    fireEvent.click(retry)
    await act(async () => {})
    await startAttempt(rerender)
    expect(document.activeElement).toBe(within(grid).getByRole('heading', { level: 3, name: 'Rodar w' }))
  })

  it('leaves the focus in a search box when the terminal mounts (CA22)', async () => {
    vi.useFakeTimers()
    const { rerender } = render(element())
    const search = screen.getByRole('searchbox', { name: 'Buscar' })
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

    const search = screen.getByRole('searchbox', { name: 'Buscar' })
    act(() => search.focus())
    row = { ...runningRow, refs: { run_id: 'w', attempt_id: 'a3' } }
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
    const search = screen.getByRole('searchbox', { name: 'Buscar' })
    act(() => search.focus())
    await act(async () => { await vi.advanceTimersByTimeAsync(BUSY_RECHECK_MS + 100) })
    expect(sockets.length).toBe(before + 1)
    expect(document.activeElement).toBe(search)
  })
})
