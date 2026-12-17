import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, screen, fireEvent, cleanup } from '@testing-library/react'
import LiveGrid, { effectiveColumns } from './LiveGrid.jsx'

// The panels themselves have their own tests: here they only show which kind went where.
vi.mock('./ChatPanel.jsx', () => ({ default: ({ title }) => <article aria-label={`chat ${title}`} /> }))
vi.mock('./TerminalPanel.jsx', () => ({ default: ({ title, attemptId }) => <article aria-label={`terminal ${title}`} data-attempt={attemptId} /> }))

afterEach(cleanup)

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
  render(
    <LiveGrid
      grids={grids}
      announce={announce}
      queueReady={props.queueReady ?? true}
      rowsByKey={new Map((props.rows ?? rows).map((row) => [row.id, row]))}
      panelsPerRow={props.panelsPerRow ?? 3}
      onPanelsPerRowChange={onChange}
      onUnpin={vi.fn()}
      onOpenChat={vi.fn()}
      onSeeDenied={vi.fn()}
    />,
  )
  return { onChange, announce, grids }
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
