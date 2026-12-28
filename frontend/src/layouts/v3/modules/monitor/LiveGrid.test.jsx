import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, screen, cleanup } from '@testing-library/react'
import LiveGrid, { effectiveColumns } from './LiveGrid.jsx'

// The panels themselves have their own tests: here they only show which kind went where.
vi.mock('./ChatPanel.jsx', () => ({ default: ({ title }) => <article aria-label={`chat ${title}`} /> }))
vi.mock('./TerminalPanel.jsx', () => ({ default: ({ title, attemptId, connect }) => <article aria-label={`terminal ${title}`} data-attempt={attemptId} data-connect={String(connect)} /> }))

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

const row = (id, panel) => ({
  kind: 'run', id, title: `Run ${id}`, status: 'running', origin: 'automation', agent_kind: 'claude', panel,
  refs: { run_id: id, attempt_id: `${id}-a` },
})
const ROWS = new Map([row('r1', 'terminal'), row('r2', 'chat')].map((item) => [item.id, item]))
const PANELS = [{ kind: 'chat', ref: { run_id: 'r2' } }, { kind: 'terminal', ref: { run_id: 'r1' } }]

const renderGrid = (props = {}) => render(
  <LiveGrid gridId="g" name="Grade 1" panels={PANELS} rowsByKey={ROWS} panelsPerRow={3} gate={{ isOpen: (slot) => slot === 'g\nr1' }} {...props} />,
)

describe('effectiveColumns', () => {
  it('keeps the choice while the width holds 300 px panels, and never draws less than one', () => {
    expect([[3, 1200], [3, 0], [6, 950], [2, 200]].map((args) => effectiveColumns(...args))).toEqual([3, 3, 3, 1])
  })
})

describe('LiveGrid', () => {
  it('draws the panels in order, each of its kind, in a region with the name of the grid', () => {
    renderGrid()
    expect(screen.getByRole('region', { name: 'Grade 1' })).toBeTruthy()
    expect(screen.getAllByRole('article').map((item) => item.getAttribute('aria-label'))).toEqual(['chat Run r2', 'terminal Run r1'])
    expect(screen.getByRole('article', { name: 'terminal Run r1' }).dataset).toMatchObject({ attempt: 'r1-a', connect: 'true' })
  })

  it('has the chosen columns, fewer when the width does not hold them, and one on the phone', () => {
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(700)
    const { rerender } = renderGrid({ panelsPerRow: 4 })
    expect(screen.getByRole('list').dataset.columns).toBe('2')
    rerender(<LiveGrid gridId="g" name="Grade 1" panels={PANELS} rowsByKey={ROWS} panelsPerRow={4} gate={{ isOpen: () => false }} phone />)
    expect(screen.getByRole('list').dataset.columns).toBe('1')
  })

  it('an own panel of the host takes the place of the default one', () => {
    renderGrid({ renderPanel: (panel) => (panel.kind === 'terminal' ? <article aria-label="own" /> : null) })
    expect(screen.getAllByRole('article').map((item) => item.getAttribute('aria-label'))).toEqual(['chat Run r2', 'own'])
  })

  it('with no panel draws no list', () => {
    renderGrid({ panels: [] })
    expect(screen.queryByRole('list')).toBeNull()
  })
})
