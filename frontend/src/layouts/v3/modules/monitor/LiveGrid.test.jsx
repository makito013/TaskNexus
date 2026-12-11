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

function renderGrid(props = {}) {
  const rows = [runRow('r1', 'terminal'), runRow('r2', 'chat')]
  const onChange = vi.fn()
  render(
    <LiveGrid
      panels={props.panels ?? [{ kind: 'chat', ref: { run_id: 'r2' } }, { kind: 'terminal', ref: { run_id: 'r1' } }]}
      rowsByKey={new Map(rows.map((row) => [row.id, row]))}
      panelsPerRow={props.panelsPerRow ?? 3}
      onPanelsPerRowChange={onChange}
      onUnpin={vi.fn()}
      onOpenChat={vi.fn()}
      onSeeDenied={vi.fn()}
    />,
  )
  return { onChange }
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

  it('an empty grid says how to fill it', () => {
    renderGrid({ panels: [] })
    expect(screen.getByText('Nenhum painel fixado.')).toBeTruthy()
    expect(screen.getByText('Marque linhas na fila e toque em Fixar.')).toBeTruthy()
  })
})
