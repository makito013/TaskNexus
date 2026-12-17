import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, screen, fireEvent, cleanup, act } from '@testing-library/react'
import LiveGrid, { RELEASE_OFF_SCREEN_MS, effectiveColumns } from './LiveGrid.jsx'

// The panels themselves have their own tests: here they only show which kind went where.
vi.mock('./ChatPanel.jsx', () => ({ default: ({ title, connect }) => <article aria-label={`chat ${title}`} data-connect={String(connect ?? true)} /> }))
// The terminal mock exposes the gate (data-connect) and keeps its callbacks so a test can tap or scroll it away.
const terminalProps = vi.hoisted(() => new Map())
vi.mock('./TerminalPanel.jsx', () => ({
  default: (props) => {
    terminalProps.set(props.title, props)
    return <article aria-label={`terminal ${props.title}`} data-attempt={props.attemptId} data-connect={String(props.connect ?? true)} />
  },
}))

afterEach(() => {
  cleanup()
  terminalProps.clear()
  vi.useRealTimers()
})

const runRow = (id, panel) => ({
  kind: 'run', id, title: `Run ${id}`, status: 'running', origin: 'automation', agent_kind: panel === 'terminal' ? 'terminal' : 'claude',
  panel, refs: { run_id: id, attempt_id: `${id}-a`, chat_session_key: panel === 'chat' ? `k-${id}` : null },
})

const LIMITS = { max_layouts: 8, max_panels: 12, max_terminal_panels: 6, max_name_length: 24 }
const savedGrid = (id, name, panels = []) => ({ id, name, panels, revision: 1, position: 0, persisted: true })

// What useMonitorLayout returns, for a grid the test describes; every action is a spy.
function fakeGrids({ panels = [], layouts = null, status = 'ready', ...rest } = {}) {
  const list = layouts ?? [savedGrid('g1', 'Grade 1', panels)]
  const active = list[0]
  return {
    status, layouts: status === 'ready' ? list : [], limits: LIMITS, activeId: status === 'ready' ? active.id : null,
    active: status === 'ready' ? active : null, panels: status === 'ready' ? active.panels : [], busy: false, notice: null, undo: null,
    select: vi.fn(), create: vi.fn(), rename: vi.fn(), remove: vi.fn(), undoRemove: vi.fn(), dismissUndo: vi.fn(), dismissNotice: vi.fn(),
    move: vi.fn(), pin: vi.fn(), unpin: vi.fn(), retry: vi.fn(),
    ...rest,
  }
}

function renderGrid(props = {}) {
  const rows = [runRow('r1', 'terminal'), runRow('r2', 'chat')]
  const onChange = vi.fn()
  const announce = vi.fn()
  const grids = props.grids ?? fakeGrids({ panels: props.panels ?? [{ kind: 'chat', ref: { run_id: 'r2' } }, { kind: 'terminal', ref: { run_id: 'r1' } }] })
  const element = (extra = {}) => (
    <LiveGrid
      phone={extra.phone ?? props.phone ?? false}
      inView={extra.inView ?? props.inView ?? true}
      onOpenSheet={props.onOpenSheet ?? null}
      onGoToQueue={props.onGoToQueue ?? null}
      grids={grids}
      announce={announce}
      queueReady={props.queueReady ?? true}
      rowsByKey={new Map((props.rows ?? rows).map((row) => [row.id, row]))}
      panelsPerRow={props.panelsPerRow ?? 3}
      onPanelsPerRowChange={onChange}
      onUnpin={vi.fn()}
      onOpenChat={vi.fn()}
      onSeeDenied={vi.fn()}
    />
  )
  const view = render(element())
  return { onChange, announce, grids, rerender: (extra) => view.rerender(element(extra)) }
}

describe('effectiveColumns', () => {
  it('keeps the choice while the width holds 300 px panels', () => {
    expect(effectiveColumns(3, 1200)).toBe(3)
    expect(effectiveColumns(3, 0)).toBe(3)
  })

  it('draws fewer when the width does not hold them, never less than one', () => {
    expect(effectiveColumns(6, 950)).toBe(3)
    expect(effectiveColumns(2, 200)).toBe(1)
  })
})

describe('LiveGrid', () => {
  it('draws the pinned panels in the order they were pinned, each of its kind', () => {
    renderGrid()
    const items = screen.getAllByRole('article').map((item) => item.getAttribute('aria-label'))
    expect(items).toEqual(['chat Run r2', 'terminal Run r1'])
    expect(screen.getByRole('article', { name: 'terminal Run r1' }).dataset.attempt).toBe('r1-a')
    expect(screen.getByText(/2 fixados · 1 terminal \(máx\. 6\)/)).toBeTruthy()
  })

  it('a grid of the chosen columns', () => {
    renderGrid({ panelsPerRow: 2 })
    const list = screen.getByRole('list')
    expect(list.style.gridTemplateColumns).toBe('repeat(2, minmax(0, 1fr))')
  })

  it('says how many fit when the width holds fewer than chosen', () => {
    const spy = vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(700)
    renderGrid({ panelsPerRow: 4 })
    expect(screen.getByText(/Cabem 2 por linha nesta largura\./)).toBeTruthy()
    expect(screen.getByRole('list').dataset.columns).toBe('2')
    spy.mockRestore()
  })

  it('the "Painéis por linha" choice goes up to the screen', () => {
    const { onChange } = renderGrid()
    fireEvent.click(screen.getByRole('radio', { name: '5' }))
    expect(onChange).toHaveBeenCalledWith(5)
  })

  it('counts the panels out of the queue', () => {
    renderGrid({ rows: [runRow('r1', 'terminal')] })
    expect(screen.getByText(/1 fora da fila/)).toBeTruthy()
    expect(screen.getByText('Fora da fila')).toBeTruthy()
    expect(screen.getByRole('button', { name: /Soltar Item fora da fila da grade/ })).toBeTruthy()
  })

  it('a dead terminal panel never connects', () => {
    renderGrid({ panels: [{ kind: 'terminal', ref: { run_id: 'gone' } }], rows: [] })
    expect(screen.queryByRole('article', { name: /terminal/ })).toBeNull()
    expect(screen.getByText(/saiu da janela de 48 horas/)).toBeTruthy()
  })

  it('does not call a panel out of the queue before the queue was read', () => {
    renderGrid({ panels: [{ kind: 'terminal', ref: { run_id: 'gone' } }], rows: [], queueReady: false })
    expect(screen.queryByText(/fora da fila$/)).toBeNull()
    expect(screen.getByRole('article', { name: 'terminal Item fora da fila' })).toBeTruthy()
  })

  it('only the active grid is mounted, in a tabpanel named by its tab', () => {
    renderGrid({ grids: fakeGrids({ layouts: [savedGrid('g1', 'Grade 1', [{ kind: 'terminal', ref: { run_id: 'r1' } }]), savedGrid('g2', 'Grade 2', [{ kind: 'chat', ref: { run_id: 'r2' } }])] }) })
    expect(screen.getAllByRole('article')).toHaveLength(1)
    expect(screen.getByRole('tabpanel', { name: /^Grade 1/ })).toBeTruthy()
  })

  it('an empty grid says how to fill it', () => {
    renderGrid({ panels: [] })
    expect(screen.getByText('Nenhum painel fixado.')).toBeTruthy()
    expect(screen.getByText('Marque linhas na fila e toque em Fixar.')).toBeTruthy()
  })
})

describe('LiveGrid on the phone', () => {
  const twoTerminals = [{ kind: 'terminal', ref: { run_id: 't1' } }, { kind: 'terminal', ref: { run_id: 't2' } }]
  const terminalRows = [runRow('t1', 'terminal'), runRow('t2', 'terminal')]
  const gate = (title) => screen.getByRole('article', { name: `terminal ${title}` }).dataset.connect

  it('desktop and tablet connect every terminal as before', () => {
    renderGrid({ panels: twoTerminals, rows: terminalRows })
    expect(gate('Run t1')).toBe('true')
    expect(gate('Run t2')).toBe('true')
  })

  it('one column, no "Painéis por linha", and a grid selector instead of the tabs', () => {
    const onOpenSheet = vi.fn()
    renderGrid({ phone: true, onOpenSheet, panels: twoTerminals, rows: terminalRows, panelsPerRow: 4 })
    expect(screen.getByRole('list').dataset.columns).toBe('1')
    expect(screen.queryByRole('radiogroup', { name: /Painéis por linha/ })).toBeNull()
    expect(screen.queryByRole('tablist')).toBeNull()
    expect(screen.queryByRole('tabpanel')).toBeNull()
    const selector = screen.getByRole('button', { name: 'Trocar de grade. Atual: Grade 1, 2 painéis' })
    expect(selector.getAttribute('aria-haspopup')).toBe('dialog')
    fireEvent.click(selector)
    expect(onOpenSheet).toHaveBeenCalledTimes(1)
  })

  it('only one terminal connected; tapping another lets go of the first', () => {
    renderGrid({ phone: true, panels: twoTerminals, rows: terminalRows })
    expect(gate('Run t1')).toBe('false')
    expect(gate('Run t2')).toBe('false')
    act(() => terminalProps.get('Run t1').onConnect())
    expect(gate('Run t1')).toBe('true')
    expect(gate('Run t2')).toBe('false')
    act(() => terminalProps.get('Run t2').onConnect())
    expect(gate('Run t1')).toBe('false')
    expect(gate('Run t2')).toBe('true')
  })

  it('a terminal that leaves the viewport disconnects after 3 s, and coming back in time keeps it', () => {
    vi.useFakeTimers()
    renderGrid({ phone: true, panels: twoTerminals, rows: terminalRows })
    act(() => terminalProps.get('Run t1').onConnect())
    act(() => terminalProps.get('Run t1').onVisibleChange(false))
    act(() => vi.advanceTimersByTime(RELEASE_OFF_SCREEN_MS - 100))
    act(() => terminalProps.get('Run t1').onVisibleChange(true))
    act(() => vi.advanceTimersByTime(RELEASE_OFF_SCREEN_MS))
    expect(gate('Run t1')).toBe('true')
    act(() => terminalProps.get('Run t1').onVisibleChange(false))
    act(() => vi.advanceTimersByTime(RELEASE_OFF_SCREEN_MS - 1))
    expect(gate('Run t1')).toBe('true')
    act(() => vi.advanceTimersByTime(1))
    expect(gate('Run t1')).toBe('false')
  })

  it('a hidden grid has no terminal connected, and showing it again connects nothing by itself', () => {
    const { rerender } = renderGrid({ phone: true, panels: twoTerminals, rows: terminalRows })
    act(() => terminalProps.get('Run t1').onConnect())
    rerender({ inView: false })
    expect(gate('Run t1')).toBe('false')
    rerender({ inView: true })
    expect(gate('Run t1')).toBe('false')
  })

  it('falling to the phone keeps the first terminal on screen connected (C144) and the others go', () => {
    const { rerender } = renderGrid({ panels: twoTerminals, rows: terminalRows })
    act(() => terminalProps.get('Run t1').onReadingChange(true))
    act(() => terminalProps.get('Run t2').onReadingChange(true))
    act(() => terminalProps.get('Run t1').onVisibleChange(false))
    act(() => terminalProps.get('Run t2').onVisibleChange(true))
    rerender({ phone: true })
    expect(gate('Run t1')).toBe('false')
    expect(gate('Run t2')).toBe('true')
    rerender({ phone: false })
    expect(gate('Run t1')).toBe('true')
    expect(gate('Run t2')).toBe('true')
  })

  it('a chat panel connects only while the grid is in view (desktop: always)', () => {
    const chats = [{ kind: 'chat', ref: { run_id: 'r2' } }]
    const { rerender } = renderGrid({ panels: chats })
    const chatGate = () => screen.getByRole('article', { name: 'chat Run r2' }).dataset.connect
    expect(chatGate()).toBe('true')
    rerender({ phone: true, inView: false })
    expect(chatGate()).toBe('false')
    rerender({ phone: true, inView: true })
    expect(chatGate()).toBe('true')
  })

  it('falling to the phone never keeps a terminal that was not reading (queued, waiting, blocked) over the one that was', () => {
    const { rerender } = renderGrid({ panels: twoTerminals, rows: terminalRows })
    act(() => terminalProps.get('Run t1').onReadingChange(false))
    act(() => terminalProps.get('Run t2').onReadingChange(true))
    rerender({ phone: true })
    expect(gate('Run t1')).toBe('false')
    expect(gate('Run t2')).toBe('true')
  })

  it('an empty grid on the phone sends the person to the queue', () => {
    const onGoToQueue = vi.fn()
    renderGrid({ phone: true, panels: [], onGoToQueue })
    expect(screen.getByText('Nenhum painel nesta grade.')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Ir para a fila' }))
    expect(onGoToQueue).toHaveBeenCalledTimes(1)
  })
})
