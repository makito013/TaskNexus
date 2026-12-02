import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, screen, cleanup, fireEvent, within } from '@testing-library/react'
import SubagentsPanel, { SubagentsAnnouncer, SubagentsButton } from './SubagentsPanel.jsx'
import {
  durationLabel,
  orderSubagents,
  subagentEndAnnouncement,
  subagentMetaText,
  subagentOriginText,
  subagentStateText,
  subagentsSummary,
} from './chatLabels.js'

afterEach(cleanup)

const V3 = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const readV3 = (relative) => readFileSync(path.join(V3, relative), 'utf8')

const entry = (id, extra = {}) => ({
  id, taskId: `task-${id}`, description: `Subagente ${id}`, type: 'Explore', background: false, status: 'running',
  startedAt: 1000, endedAt: null, lastTool: null, usage: null, summary: '', items: [], dropped: 0, ...extra,
})

describe('sub-agent labels', () => {
  it('says the state in text with the running clock or the duration', () => {
    expect(subagentStateText(entry('a'), 43_000)).toBe('Rodando · 0:42')
    expect(subagentStateText(entry('a', { status: 'completed', endedAt: 43_000 }))).toBe('Concluído · 42 s')
    expect(subagentStateText(entry('a', { status: 'failed', endedAt: 66_000 }))).toBe('Falhou · 1 min 5 s')
    expect(subagentStateText(entry('a', { status: 'stopped', endedAt: 2_000 }))).toBe('Parado · 1 s')
    expect(durationLabel(59_400)).toBe('59 s')
  })

  it('the second line has the type, the actions and the tool in use only while it runs', () => {
    expect(subagentMetaText(entry('a', { items: ['t1', 't2'], lastTool: 'Grep' }))).toBe('Explore · 2 ações · usando Grep')
    expect(subagentMetaText(entry('a', { type: null, items: ['t1'], status: 'completed', lastTool: 'Grep' }))).toBe('1 ação')
    expect(subagentMetaText(entry('a', { usage: { tool_uses: 12 } }))).toBe('Explore · 12 ações')
  })

  it('orders running first, then the most recent start first', () => {
    const subagents = {
      order: ['a', 'b', 'c'],
      byId: {
        a: entry('a', { startedAt: 1, status: 'completed' }),
        b: entry('b', { startedAt: 2 }),
        c: entry('c', { startedAt: 3, status: 'failed' }),
      },
    }
    expect(orderSubagents(subagents).map((item) => item.id)).toEqual(['b', 'c', 'a'])
  })

  it('a sub-agent given up after a long silence reads "Sem resposta", never as completed', () => {
    const lost = entry('a', { status: 'unresponsive', endedAt: 43_000 })
    expect(subagentStateText(lost)).toBe('Sem resposta · 42 s')
    expect(subagentEndAnnouncement(lost)).toBe('Subagente "Subagente a" sem resposta.')
    expect(subagentsSummary([lost])).toBe('1 encerrado')
    expect(subagentsSummary([entry('b', { status: 'completed' }), entry('c', { status: 'failed' })])).toBe('2 encerrados')
    expect(subagentsSummary([entry('b', { status: 'completed' }), entry('c', { status: 'completed' })])).toBe('2 concluídos')
  })

  it('cuts the description of the card chip at 28 characters', () => {
    expect(subagentOriginText(entry('a', { description: 'curto' }))).toBe('Subagente: curto')
    expect(subagentOriginText(entry('a', { description: 'x'.repeat(40) }))).toBe(`Subagente: ${'x'.repeat(27)}…`)
  })
})

describe('SubagentsPanel', () => {
  it('says it is loading while the replay runs', () => {
    render(<SubagentsPanel entries={[]} loading onOpen={vi.fn()} onCollapse={vi.fn()} />)
    expect(screen.getByText('Carregando subagentes…').getAttribute('aria-busy')).toBe('true')
  })

  it('lists five sub-agents as buttons inside list items with the summary and the queue', () => {
    const entries = ['a', 'b', 'c', 'd', 'e'].map((id, index) => entry(id, index > 1 ? { status: 'completed', endedAt: 5000 } : {}))
    render(<SubagentsPanel entries={entries} queueCount={2} onOpen={vi.fn()} onCollapse={vi.fn()} />)

    const list = screen.getByRole('list', { name: 'Subagentes da conversa' })
    expect(within(list).getAllByRole('listitem')).toHaveLength(5)
    expect(within(list).getAllByRole('button')).toHaveLength(5)
    expect(screen.getByText('2 rodando')).toBeTruthy()
    expect(screen.getByText('Na fila: 2')).toBeTruthy()
  })

  it('a row opens its sub-agent with the row as origin, and "Recolher" collapses', () => {
    const onOpen = vi.fn()
    const onCollapse = vi.fn()
    render(<SubagentsPanel entries={[entry('a', { status: 'completed', endedAt: 3000 })]} onOpen={onOpen} onCollapse={onCollapse} />)
    const row = screen.getByRole('button', { name: /Subagente a/ })
    fireEvent.click(row)
    fireEvent.click(screen.getByRole('button', { name: 'Recolher' }))

    expect(onOpen).toHaveBeenCalledWith('a', row)
    expect(onCollapse).toHaveBeenCalled()
    expect(screen.getByText('1 concluído')).toBeTruthy()
  })
})

describe('the "Recolher" button', () => {
  it('has the control size, the 44 px touch target, not the 36 px small one', () => {
    render(<SubagentsPanel entries={[entry('a')]} onOpen={vi.fn()} onCollapse={vi.fn()} />)
    const collapse = screen.getByRole('button', { name: 'Recolher' })

    expect(collapse.classList.contains('v3-button--md')).toBe(true)
    expect(collapse.classList.contains('v3-button--sm')).toBe(false)
    expect(readV3('components/Button/Button.css'))
      .toMatch(/\.v3-button\s*\{[^}]*min-height:\s*var\(--v3-control\)/)
    expect(readV3('theme/tokens.css')).toMatch(/--v3-control:\s*44px/)
  })
})

describe('SubagentsButton', () => {
  it('shows the text, the count and how many run, with the full sentence as its name', () => {
    render(<SubagentsButton entries={[entry('a'), entry('b', { status: 'completed' })]} expanded={false} onToggle={vi.fn()} />)
    const button = screen.getByRole('button', { name: 'Subagentes: 2, 1 rodando' })
    expect(button.textContent).toBe('Subagentes21 rodando')
    expect(button.getAttribute('data-running')).toBe('true')
    expect(button.getAttribute('aria-controls')).toBe('v3-chat-agents-panel')
  })
})

describe('SubagentsAnnouncer', () => {
  const region = () => screen.getByRole('status')
  const done = (id, extra = {}) => entry(id, { status: 'completed', endedAt: 5000, ...extra })

  it('takes an end that lands in the same render as the end of the replay for history', () => {
    const { rerender } = render(<SubagentsAnnouncer entries={[entry('a')]} live={false} />)
    rerender(<SubagentsAnnouncer entries={[done('a')]} live />)

    expect(region().textContent).toBe('')
  })

  it('reads every end that arrives in the same render', () => {
    const { rerender } = render(<SubagentsAnnouncer entries={[entry('a'), entry('b')]} live />)
    rerender(<SubagentsAnnouncer entries={[done('a'), done('b', { status: 'failed' })]} live />)

    expect(region().textContent).toBe('Subagente "Subagente a" concluído. Subagente "Subagente b" falhou.')
  })

  it('reads again an end whose text equals the one already on screen', () => {
    const twin = { description: 'Mesma tarefa' }
    const { rerender } = render(<SubagentsAnnouncer entries={[entry('a', twin), entry('b', twin)]} live />)
    rerender(<SubagentsAnnouncer entries={[done('a', twin), entry('b', twin)]} live />)
    const first = region().textContent
    rerender(<SubagentsAnnouncer entries={[done('a', twin), done('b', twin)]} live />)

    expect(first).toBe('Subagente "Mesma tarefa" concluído.')
    expect(region().textContent).not.toBe(first)
    expect(region().textContent.trim()).toBe(first)
  })

  it('reads a real end that comes after a sub-agent was given up', () => {
    const { rerender } = render(<SubagentsAnnouncer entries={[entry('a')]} live />)
    rerender(<SubagentsAnnouncer entries={[done('a', { status: 'unresponsive' })]} live />)
    expect(region().textContent).toBe('Subagente "Subagente a" sem resposta.')
    rerender(<SubagentsAnnouncer entries={[done('a')]} live />)

    expect(region().textContent).toBe('Subagente "Subagente a" concluído.')
  })
})
