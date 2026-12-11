import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, cleanup, act } from '@testing-library/react'
import { Terminal } from '@xterm/xterm'
import TerminalFrame from './TerminalFrame.jsx'

// The optional `connection` of the frame (the terminal panel of the monitor) and the optional options of the hook it
// feeds. Without them, TerminalFrame.test.jsx and the hook's own tests prove nothing changed.
vi.mock('@xterm/xterm', () => ({
  Terminal: class {
    static instances = []
    constructor(options) {
      this.options = { ...options }
      this.cols = 90
      this.rows = 20
      this.textarea = document.createElement('textarea')
      this.write = vi.fn()
      this.reset = vi.fn()
      this.dispose = vi.fn()
      this.focus = vi.fn()
      this.constructor.instances.push(this)
    }
    loadAddon() {}
    open(element) { if (element) element.appendChild(this.textarea) }
    onData() { return { dispose() {} } }
    onResize() { return { dispose() {} } }
    attachCustomKeyEventHandler() {}
  },
}))
vi.mock('@xterm/addon-fit', () => ({ FitAddon: class { fit() {} } }))
vi.mock('@xterm/addon-webgl', () => ({ WebglAddon: class { dispose() {} } }))
vi.mock('@xterm/addon-web-links', () => ({ WebLinksAddon: class {} }))

class FakeWebSocket {
  static instances = []
  static CONNECTING = 0
  static OPEN = 1
  static CLOSED = 3
  constructor(url) {
    this.url = url
    this.readyState = 0
    this.sent = []
    this.close = vi.fn(() => { this.readyState = 3 })
    FakeWebSocket.instances.push(this)
  }
  send(data) { this.sent.push(data) }
}

let originalWebSocket
let originalResizeObserver
beforeEach(() => {
  Terminal.instances = []
  FakeWebSocket.instances = []
  originalWebSocket = global.WebSocket
  originalResizeObserver = global.ResizeObserver
  global.WebSocket = FakeWebSocket
  global.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} }
})

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  global.WebSocket = originalWebSocket
  global.ResizeObserver = originalResizeObserver
})

const connection = (extra = {}) => ({
  wsUrl: 'ws://test/ws/automation-terminal/a1',
  initFrame: ({ cols, rows }) => ({ type: 'attach', takeover: false, cols, rows }),
  controlFrameTypes: ['ready', 'busy', 'exited', 'error'],
  resetOnFrames: ['ready'],
  terminalCloseCodes: [1000, 4404, 4409],
  label: 'Deploy #12',
  ...extra,
})

const open = () => {
  const ws = FakeWebSocket.instances.at(-1)
  ws.readyState = 1
  act(() => { ws.onopen() })
  return ws
}
const message = (ws, data) => act(async () => { await ws.onmessage({ data }) })

describe('TerminalFrame with a connection', () => {
  it('connects to the given socket and sends the given first frame with the fitted size', () => {
    render(<TerminalFrame agentName="codex" connection={connection()} />)
    const ws = open()

    expect(ws.url).toBe('ws://test/ws/automation-terminal/a1')
    expect(JSON.parse(ws.sent[0])).toEqual({ type: 'attach', takeover: false, cols: 90, rows: 20 })
  })

  it('hands the extra control frames over instead of printing them, and clears the terminal on ready', async () => {
    const frames = []
    render(<TerminalFrame agentName="codex" connection={connection()} onControlFrame={(frame) => frames.push(frame)} />)
    const ws = open()
    const term = Terminal.instances.at(-1)

    await message(ws, JSON.stringify({ type: 'busy' }))
    await message(ws, JSON.stringify({ type: 'ready', state: 'running' }))
    await message(ws, JSON.stringify({ type: 'exited', exit_code: 3 }))
    await message(ws, '{"type":"other"}')

    expect(frames.map((frame) => frame.type)).toEqual(['busy', 'ready', 'exited'])
    expect(term.reset).toHaveBeenCalledTimes(1)
    expect(term.write).toHaveBeenCalledTimes(1)
    expect(term.write).toHaveBeenCalledWith('{"type":"other"}')
  })

  it('never reconnects on a final close code and says which one it was', () => {
    vi.useFakeTimers()
    const onTerminalClose = vi.fn()
    const statuses = []
    render(<TerminalFrame agentName="codex" connection={connection({ onTerminalClose })} onStatusChange={(s) => statuses.push(s)} />)
    const ws = open()

    act(() => ws.onclose({ code: 4409 }))
    act(() => { vi.advanceTimersByTime(30000) })

    expect(onTerminalClose).toHaveBeenCalledWith(4409)
    expect(statuses.at(-1)).toBe('evicted')
    expect(FakeWebSocket.instances).toHaveLength(1)
  })

  it('still reconnects on a drop that is not final (1013, fell behind)', () => {
    vi.useFakeTimers()
    render(<TerminalFrame agentName="codex" connection={connection()} />)
    const ws = open()

    act(() => ws.onclose({ code: 1013 }))
    act(() => { vi.advanceTimersByTime(1500) })

    expect(FakeWebSocket.instances).toHaveLength(2)
  })

  it('names the group by the label and keeps the bar state out of the live regions', () => {
    render(<TerminalFrame agentName="codex" connection={connection()} />)

    expect(screen.getByRole('group', { name: 'Terminal de Deploy #12' })).toBeTruthy()
    expect(screen.queryByRole('status')).toBeNull()
  })

  it('without a connection keeps the V2 socket, the init frame and the status region', () => {
    render(<TerminalFrame sessionKey="Pessoal/tn::codex::ab12cd" agentName="codex" />)
    const ws = open()

    expect(ws.url).toMatch(/\/ws\/pty\/Pessoal\/tn::codex::ab12cd$/)
    expect(JSON.parse(ws.sent[0])).toMatchObject({ type: 'init', project_id: 'Pessoal/tn', agent_id: 'codex' })
    expect(screen.getByRole('status')).toBeTruthy()
  })
})
