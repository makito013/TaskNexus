import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, screen, fireEvent, cleanup, act } from '@testing-library/react'
import { installDialogElementStub } from '../../../../test/dialogElementStub.js'
import TerminalPanel, { BUSY_RECHECK_MS, CLOSE_NOT_FOUND, CLOSE_TAKEN_OVER, estimateTerminalSize, terminalSocketUrl } from './TerminalPanel.jsx'

installDialogElementStub()

// The terminal itself (xterm + the socket, useTerminalSurface) is proven by TerminalFrame.connection.test.jsx; here the
// frame is a stand-in that records each mount and lets the test play the server's frames and closes.
const mounts = []
vi.mock('../chat/terminal/TerminalFrame.jsx', async () => {
  const { useEffect } = await import('react')
  return {
    default: function FakeFrame(props) {
      useEffect(() => {
        mounts.push(props)
      }, [])
      return <div data-testid="terminal" aria-label={`Terminal de ${props.connection.label}`} />
    },
  }
})

afterEach(() => {
  cleanup()
  mounts.length = 0
})

const row = (extra = {}) => ({
  kind: 'run', id: 'r1', title: 'Deploy', status: 'running', origin: 'automation', agent_kind: 'terminal', panel: 'terminal',
  refs: { run_id: 'r1', attempt_id: 'a1' }, ...extra,
})

function panelOf(props = {}) {
  return (
    <TerminalPanel
      panelId="p1"
      row={props.row === undefined ? row() : props.row}
      title="Deploy"
      caption="Automação · terminal"
      attemptId={props.attemptId === undefined ? 'a1' : props.attemptId}
      agentName="terminal"
      onUnpin={vi.fn()}
      {...(props.connect === undefined ? {} : { connect: props.connect })}
      onConnect={props.onConnect}
      onVisibleChange={props.onVisibleChange}
      onReadingChange={props.onReadingChange}
    />
  )
}
function renderPanel(props = {}) {
  return render(panelOf(props))
}

const latest = () => mounts.at(-1)
const frame = (data) => act(() => latest().onControlFrame(data))
const close = (code) => act(() => latest().connection.onTerminalClose(code))
// Another device really reads it: busy on the first attach AND on the one more attach after the pause.
function busyElsewhere() {
  vi.useFakeTimers()
  frame({ type: 'busy' })
  act(() => vi.advanceTimersByTime(BUSY_RECHECK_MS))
  frame({ type: 'busy' })
  vi.useRealTimers()
}

describe('TerminalPanel', () => {
  it('attaches to the attempt with a first frame "attach" that does not take over', () => {
    renderPanel()
    const { connection } = latest()
    expect(connection.wsUrl).toBe(terminalSocketUrl('a1'))
    expect(connection.wsUrl).toMatch(/\/ws\/automation-terminal\/a1$/)
    expect(connection.initFrame({ cols: 80, rows: 24 })).toEqual({ type: 'attach', takeover: false, cols: 80, rows: 24 })
    expect(connection.terminalCloseCodes).toEqual(expect.arrayContaining([CLOSE_TAKEN_OVER, CLOSE_NOT_FOUND]))
    expect(screen.getByRole('article', { name: 'Deploy' })).toBeTruthy()
  })

  it('busy: an inline block, never a black screen; "Assumir aqui" asks, then attaches again taking over', () => {
    renderPanel()
    busyElsewhere()
    expect(screen.queryByTestId('terminal')).toBeNull()
    expect(screen.getByText('Este terminal está aberto em outro aparelho.')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Assumir aqui' }))
    expect(screen.getByRole('alertdialog', { name: 'Assumir este terminal?' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Assumir' }))
    expect(screen.getByTestId('terminal')).toBeTruthy()
    expect(latest().connection.initFrame({ cols: 100, rows: 30 })).toEqual({ type: 'attach', takeover: true, cols: 100, rows: 30 })
    // Once the server says ready, a later reconnection does not take the terminal back silently.
    frame({ type: 'ready', state: 'running' })
    expect(latest().connection.initFrame({ cols: 100, rows: 30 }).takeover).toBe(false)
  })

  it('"Agora não" keeps the block with only "Assumir aqui"; "Cancelar" of the question attaches nothing', () => {
    renderPanel()
    busyElsewhere()
    fireEvent.click(screen.getByRole('button', { name: 'Agora não' }))
    expect(screen.queryByRole('button', { name: 'Agora não' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Assumir aqui' }))
    fireEvent.click(screen.getByRole('button', { name: 'Cancelar' }))
    expect(screen.queryByRole('alertdialog')).toBeNull()
    expect(mounts).toHaveLength(2) // the first attach and the one more after the pause, none taking over
    expect(mounts.every((mount) => mount.connection.initFrame({ cols: 1, rows: 1 }).takeover === false)).toBe(true)
  })

  it('a busy right after a reload (its own old reader not released yet): attaches once more and reads, asking nothing', () => {
    vi.useFakeTimers()
    renderPanel()
    frame({ type: 'busy' })
    expect(screen.queryByText('Este terminal está aberto em outro aparelho.')).toBeNull()
    act(() => vi.advanceTimersByTime(BUSY_RECHECK_MS))
    vi.useRealTimers()
    expect(mounts).toHaveLength(2)
    expect(latest().connection.initFrame({ cols: 1, rows: 1 }).takeover).toBe(false)
    frame({ type: 'ready', state: 'running' })
    expect(screen.getByTestId('terminal')).toBeTruthy()
    expect(screen.queryByText('Este terminal está aberto em outro aparelho.')).toBeNull()
  })

  it('taken over elsewhere (4409): the screen freezes as it was and offers "Assumir de volta", no new attach', () => {
    renderPanel()
    close(CLOSE_TAKEN_OVER)
    expect(screen.getByTestId('terminal')).toBeTruthy()
    expect(screen.getByText('Outro aparelho assumiu este terminal.')).toBeTruthy()
    expect(mounts).toHaveLength(1)
    fireEvent.click(screen.getByRole('button', { name: 'Assumir de volta' }))
    fireEvent.click(screen.getByRole('button', { name: 'Assumir' }))
    expect(mounts).toHaveLength(2)
    expect(latest().connection.initFrame({ cols: 1, rows: 1 }).takeover).toBe(true)
  })

  it('tells the grid it stopped reading when it unmounts, so the old key is not kept as connected', () => {
    const onReadingChange = vi.fn()
    const view = renderPanel({ onReadingChange })
    expect(onReadingChange).toHaveBeenLastCalledWith(true)
    view.unmount()
    expect(onReadingChange).toHaveBeenLastCalledWith(false)
  })

  it('a terminal taken over elsewhere (lost) reports not reading, so the grid does not keep it connected', () => {
    const onReadingChange = vi.fn()
    renderPanel({ onReadingChange })
    expect(onReadingChange).toHaveBeenLastCalledWith(true)
    close(CLOSE_TAKEN_OVER)
    expect(screen.getByText('Outro aparelho assumiu este terminal.')).toBeTruthy()
    expect(onReadingChange).toHaveBeenLastCalledWith(false)
  })

  it('no longer kept (4404): says so', () => {
    renderPanel()
    close(CLOSE_NOT_FOUND)
    expect(screen.getByText('A saída deste terminal não está mais guardada.')).toBeTruthy()
  })

  it('an error frame: "Tentar de novo" opens it again without taking over', () => {
    renderPanel()
    frame({ type: 'error', code: 'x' })
    fireEvent.click(screen.getByRole('button', { name: 'Tentar de novo' }))
    expect(mounts).toHaveLength(2)
    expect(latest().connection.initFrame({ cols: 1, rows: 1 }).takeover).toBe(false)
  })

  it('an ended run shows the strip with the exit code the terminal told', () => {
    renderPanel({ row: row({ status: 'succeeded' }) })
    frame({ type: 'exited', exit_code: 3 })
    expect(screen.getByText(/Terminou com código 3\./)).toBeTruthy()
  })

  it('a queued run has no terminal yet', () => {
    renderPanel({ row: row({ status: 'queued', refs: { run_id: 'r1' } }), attemptId: null })
    expect(screen.getByText('Na fila. Esperando vaga para abrir o terminal.')).toBeTruthy()
    expect(mounts).toHaveLength(0)
  })
})

describe('the panel title as a focus destination', () => {
  it('is focusable by script only, out of the Tab order', () => {
    renderPanel()
    expect(screen.getByRole('heading', { name: 'Deploy' }).getAttribute('tabindex')).toBe('-1')
  })
})

describe('the gate of the connection (C26.5)', () => {
  it('does not mount the terminal while connect is false and shows "Tocar para conectar"', () => {
    const onConnect = vi.fn()
    const { rerender } = renderPanel({ connect: false, onConnect })
    expect(mounts).toHaveLength(0)
    expect(screen.getByText('Terminal desconectado.')).toBeTruthy()
    // jsdom measures nothing: the hint goes without numbers (C152).
    expect(screen.getByText('Ao conectar, o terminal passa a ter o tamanho deste painel e muda no outro aparelho.')).toBeTruthy()
    expect(screen.queryByText(/Desconectado para poupar/)).toBeNull()
    const button = screen.getByRole('button', { name: 'Tocar para conectar' })
    act(() => button.focus())
    fireEvent.click(button)
    expect(onConnect).toHaveBeenCalledTimes(1)
    rerender(panelOf({ connect: true, onConnect }))
    expect(mounts).toHaveLength(1)
    // The person asked for it: the terminal takes the focus (the button that had it is gone), and never takes over.
    expect(latest().autoFocus).toBe(true)
    expect(latest().connection.initFrame({ cols: 1, rows: 1 }).takeover).toBe(false)
  })

  it('closing the gate unmounts the terminal and says it let go to spare battery and network', () => {
    const { rerender } = renderPanel({ connect: true })
    expect(screen.getByTestId('terminal')).toBeTruthy()
    rerender(panelOf({ connect: false }))
    expect(screen.queryByTestId('terminal')).toBeNull()
    expect(screen.getByText('Desconectado para poupar bateria e rede.')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Tocar para conectar' })).toBeTruthy()
  })

  it('a reading that ended blocked starts fresh when the gate opens again', () => {
    const { rerender } = renderPanel({ connect: true })
    close(CLOSE_NOT_FOUND)
    expect(screen.getByText('A saída deste terminal não está mais guardada.')).toBeTruthy()
    rerender(panelOf({ connect: false }))
    rerender(panelOf({ connect: true }))
    expect(screen.getByTestId('terminal')).toBeTruthy()
  })

  it('"Tocar para conectar" on a terminal another device reads: the focus lands on the block, never on <body>', () => {
    const { rerender } = renderPanel({ connect: false })
    const button = screen.getByRole('button', { name: 'Tocar para conectar' })
    act(() => button.focus())
    fireEvent.click(button)
    rerender(panelOf({ connect: true }))
    busyElsewhere()
    const block = screen.getByText('Este terminal está aberto em outro aparelho.').closest('.v3-mon-panel__block')
    expect(document.activeElement).toBe(block)
    expect(screen.getByRole('button', { name: 'Assumir aqui' })).toBeTruthy()
  })

  it('a "busy" that comes while the person is elsewhere does not pull the focus', () => {
    const outside = document.createElement('input')
    document.body.appendChild(outside)
    const { rerender } = renderPanel({ connect: false })
    const button = screen.getByRole('button', { name: 'Tocar para conectar' })
    act(() => button.focus())
    fireEvent.click(button)
    rerender(panelOf({ connect: true }))
    act(() => outside.focus())
    busyElsewhere()
    expect(document.activeElement).toBe(outside)
    outside.remove()
  })

  it('reports whether its terminal is reading: yes while mounted, no once blocked, and never for a queued one', () => {
    const onReadingChange = vi.fn()
    renderPanel({ onReadingChange })
    expect(onReadingChange).toHaveBeenLastCalledWith(true)
    busyElsewhere()
    expect(onReadingChange).toHaveBeenLastCalledWith(false)
    cleanup()
    const queued = vi.fn()
    renderPanel({ onReadingChange: queued, attemptId: null, row: row({ status: 'queued', refs: { run_id: 'r1' } }) })
    expect(queued).toHaveBeenLastCalledWith(false)
    expect(queued).not.toHaveBeenCalledWith(true)
  })

  it('a dead terminal never offers to connect', () => {
    renderPanel({ connect: false, row: null, attemptId: null })
    expect(screen.queryByRole('button', { name: 'Tocar para conectar' })).toBeNull()
    expect(screen.getByText('Este item não tem atividade recente.')).toBeTruthy()
  })

  it('a waiting run shows its waiting block, not the gate', () => {
    renderPanel({ connect: false, row: row({ status: 'waiting_retry', next_attempt_at: 1765303000, attempt_count: 1, retry_max: 2 }) })
    expect(screen.queryByRole('button', { name: 'Tocar para conectar' })).toBeNull()
  })

  it('reports whether it is on screen (no IntersectionObserver counts as on screen)', () => {
    const onVisibleChange = vi.fn()
    renderPanel({ onVisibleChange })
    expect(onVisibleChange).toHaveBeenCalledWith(true)
  })

  it('estimates the size from the box, and nothing from a box without size', () => {
    expect(estimateTerminalSize(0, 300)).toBeNull()
    expect(estimateTerminalSize(390, 0)).toBeNull()
    const size = estimateTerminalSize(390, 300)
    expect(size.cols).toBeGreaterThan(30)
    expect(size.rows).toBeGreaterThan(10)
  })
})
