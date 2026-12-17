import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, screen, fireEvent, cleanup, act } from '@testing-library/react'
import { installDialogElementStub } from '../../../../test/dialogElementStub.js'
import TerminalPanel, { BUSY_RECHECK_MS, CLOSE_NOT_FOUND, CLOSE_TAKEN_OVER, terminalSocketUrl } from './TerminalPanel.jsx'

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

function renderPanel(props = {}) {
  return render(
    <TerminalPanel panelId="p1" row={props.row ?? row()} title="Deploy" caption="Automação · terminal" attemptId={props.attemptId === undefined ? 'a1' : props.attemptId} agentName="terminal" onUnpin={vi.fn()} />,
  )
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
