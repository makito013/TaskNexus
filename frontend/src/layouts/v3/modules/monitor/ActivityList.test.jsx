import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, screen, fireEvent, cleanup, waitFor, within } from '@testing-library/react'
import ActivityList, { pinProblem } from './ActivityList.jsx'

afterEach(cleanup)

const run = (id, extra = {}) => ({
  kind: 'run', id, title: `Rodar ${id}`, status: 'running', origin: 'automation', agent_kind: 'terminal', panel: 'terminal',
  refs: { run_id: id, attempt_id: `${id}-a` }, card: null, started_at: 100, ended_at: null, ...extra,
})

function renderList(props = {}) {
  const onPin = props.onPin ?? vi.fn(() => Promise.resolve({ ok: true }))
  render(
    <ActivityList
      status="ready"
      rows={props.rows ?? [run('r1'), run('r2', { panel: 'chat', agent_kind: 'claude' })]}
      pinnedKeys={props.pinnedKeys ?? new Set()}
      pinnedTerminals={props.pinnedTerminals ?? 0}
      onPin={onPin}
      onUnpin={props.onUnpin ?? vi.fn()}
      onRetry={vi.fn()}
      onOpenProcess={props.onOpenProcess ?? null}
      markedKey={props.markedKey ?? null}
      error={props.error ?? null}
    />,
  )
  return { onPin }
}

describe('a chat switched to the terminal (its PTY row has the same key)', () => {
  const key = 'proj::claude::ab12cd'
  const rows = [
    { kind: 'process', id: key, title: 'Chat A', status: 'running', origin: 'manual', agent_kind: 'claude', panel: null, refs: { pty_session_key: key } },
    { kind: 'chat', id: key, title: 'Chat A', status: 'switched_to_pty', origin: 'manual', agent_kind: 'claude', panel: 'chat', refs: { chat_session_key: key } },
  ]

  it('is listed once, as the pinnable chat, with its state in words', () => {
    renderList({ rows })
    const items = within(screen.getByRole('list', { name: 'Itens da fila' })).getAllByRole('listitem')
    expect(items).toHaveLength(1)
    expect(within(items[0]).getByRole('checkbox', { name: 'Selecionar Chat A' })).toBeTruthy()
    expect(within(items[0]).getByText('No terminal')).toBeTruthy()
  })
})

describe('pinProblem', () => {
  it('fits: null', () => {
    expect(pinProblem({ selectedRows: [run('a')], pinnedCount: 0, pinnedTerminals: 0 })).toBeNull()
  })

  it('the 7th terminal: says how many to unmark', () => {
    const selectedRows = [run('a'), run('b')]
    expect(pinProblem({ selectedRows, pinnedCount: 5, pinnedTerminals: 5 }))
      .toBe('A grade comporta 6 terminais. Você marcou 2 e a grade já tem 5. Desmarque 1 ou solte algum da grade.')
  })

  it('the 13th panel', () => {
    const selectedRows = [run('a', { panel: 'chat' }), run('b', { panel: 'chat' })]
    expect(pinProblem({ selectedRows, pinnedCount: 11, pinnedTerminals: 0 })).toMatch(/^A grade comporta 12 painéis\. Desmarque 1/)
  })
})

describe('ActivityList', () => {
  it('marks two rows and pins both at once', async () => {
    const { onPin } = renderList()
    fireEvent.click(screen.getByRole('checkbox', { name: 'Selecionar Rodar r1' }))
    fireEvent.click(screen.getByRole('checkbox', { name: 'Selecionar Rodar r2' }))
    expect(screen.getByText('2 selecionadas')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Fixar (2)' }))
    expect(onPin).toHaveBeenCalledTimes(1)
    expect(onPin.mock.calls[0][0].map((row) => row.id)).toEqual(['r1', 'r2'])
    await waitFor(() => expect(screen.queryByRole('button', { name: /^Fixar/ })).toBeNull())
  })

  it('a 7th terminal leaves "Fixar" disabled with an alert, and nothing is pinned', () => {
    const { onPin } = renderList({ pinnedKeys: new Set(['p1', 'p2', 'p3', 'p4', 'p5', 'p6']), pinnedTerminals: 6 })
    fireEvent.click(screen.getByRole('checkbox', { name: 'Selecionar Rodar r1' }))
    const button = screen.getByRole('button', { name: 'Fixar (1)' })
    expect(button.getAttribute('aria-disabled')).toBe('true')
    expect(screen.getByRole('alert').textContent).toMatch(/A grade comporta 6 terminais/)
    expect(button.getAttribute('aria-describedby')).toBe(screen.getByRole('alert').id)
    fireEvent.click(button)
    expect(onPin).not.toHaveBeenCalled()
  })

  it('a refusal of the server is said in words and keeps the marks', async () => {
    renderList({ onPin: vi.fn(() => Promise.resolve({ ok: false, code: 'too_many_terminal_panels' })) })
    fireEvent.click(screen.getByRole('checkbox', { name: 'Selecionar Rodar r1' }))
    fireEvent.click(screen.getByRole('button', { name: 'Fixar (1)' }))
    expect(await screen.findByRole('alert')).toHaveProperty('textContent', 'Esta grade já tem 6 terminais.')
    expect(screen.getByRole('checkbox', { name: 'Selecionar Rodar r1' }).checked).toBe(true)
  })

  it('a pinned row says "Na grade" and can be released', () => {
    const onUnpin = vi.fn()
    renderList({ pinnedKeys: new Set(['r1']), pinnedTerminals: 1, onUnpin })
    const row = screen.getByText('Rodar r1').closest('li')
    expect(within(row).getByText('Na grade')).toBeTruthy()
    expect(within(row).queryByRole('checkbox')).toBeNull()
    fireEvent.click(within(row).getByRole('button', { name: 'Soltar Rodar r1 da grade' }))
    expect(onUnpin).toHaveBeenCalledWith('r1')
  })

  it('the row of the address starts marked', () => {
    renderList({ markedKey: 'r2' })
    expect(screen.getByRole('checkbox', { name: 'Selecionar Rodar r2' }).checked).toBe(true)
    expect(screen.getByRole('button', { name: 'Fixar (1)' })).toBeTruthy()
  })

  it('a row the address marks while the queue is already open gets its box checked too', () => {
    const props = {
      status: 'ready', rows: [run('r1'), run('r2')], pinnedKeys: new Set(), pinnedTerminals: 0,
      onPin: vi.fn(), onUnpin: vi.fn(), onRetry: vi.fn(),
    }
    const { rerender } = render(<ActivityList {...props} markedKey={null} />)
    expect(screen.getByRole('checkbox', { name: 'Selecionar Rodar r2' }).checked).toBe(false)
    rerender(<ActivityList {...props} markedKey="r2" />)
    expect(screen.getByRole('checkbox', { name: 'Selecionar Rodar r2' }).checked).toBe(true)
    expect(screen.getByRole('button', { name: 'Fixar (1)' })).toBeTruthy()
  })

  it('"Selecionar todas as visíveis" marks only what the filter shows', () => {
    renderList()
    fireEvent.click(screen.getByRole('button', { name: 'Chats' }))
    expect(screen.getByRole('button', { name: 'Chats' }).getAttribute('aria-pressed')).toBe('true')
    fireEvent.click(screen.getByRole('checkbox', { name: 'Selecionar todas as visíveis' }))
    fireEvent.click(screen.getByRole('button', { name: 'Tudo' }))
    expect(screen.getByRole('checkbox', { name: 'Selecionar Rodar r2' }).checked).toBe(true)
    expect(screen.getByRole('checkbox', { name: 'Selecionar Rodar r1' }).checked).toBe(false)
  })

  it('a search with no match offers to clear it', () => {
    renderList()
    fireEvent.change(screen.getByRole('searchbox', { name: 'Buscar na fila' }), { target: { value: 'zzz' } })
    expect(screen.getByText('Nada nesta busca.')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Limpar filtro' }))
    expect(screen.getByText('Rodar r1')).toBeTruthy()
  })

  it('a manual terminal has no checkbox and opens on its own screen', () => {
    const onOpenProcess = vi.fn()
    const process = { kind: 'process', id: 'k1', title: 'bash', status: 'running', origin: 'manual', agent_kind: 'terminal', panel: null, refs: { pty_session_key: 'k1' } }
    renderList({ rows: [process], onOpenProcess })
    const row = screen.getByText('bash').closest('li')
    expect(within(row).queryByRole('checkbox')).toBeNull()
    fireEvent.click(within(row).getByRole('button', { name: 'Abrir' }))
    expect(onOpenProcess).toHaveBeenCalledWith(process)
  })

  it('empty, loading and failed states', () => {
    renderList({ rows: [] })
    expect(screen.getByText('Nada rodando agora.')).toBeTruthy()
    cleanup()
    const onRetry = vi.fn()
    render(<ActivityList status="failed" rows={[]} pinnedKeys={new Set()} pinnedTerminals={0} onPin={vi.fn()} onUnpin={vi.fn()} onRetry={onRetry} />)
    fireEvent.click(screen.getByRole('button', { name: 'Tentar de novo' }))
    expect(onRetry).toHaveBeenCalled()
    cleanup()
    render(<ActivityList status="loading" rows={[]} pinnedKeys={new Set()} pinnedTerminals={0} onPin={vi.fn()} onUnpin={vi.fn()} onRetry={vi.fn()} />)
    expect(screen.getByText('Carregando a fila…')).toBeTruthy()
    expect(screen.queryByRole('status')).toBeNull()
  })
})

describe('the short warning of a run "com avisos"', () => {
  const warned = (extra = {}) => run('w', { status: 'succeeded_with_warnings', ...extra })

  it('shows the short warning line only when row.warning exists', () => {
    renderList({ rows: [warned({ warning: 'tools_denied' }), run('ok', { status: 'succeeded' })] })
    const [first, second] = within(screen.getByRole('list', { name: 'Itens da fila' })).getAllByRole('listitem')
    expect(within(first).getByTitle('Algumas ações foram negadas. Abra o painel para ver quais.').textContent).toContain('ações negadas')
    expect(second.querySelector('.v3-mon-warn')).toBeNull()
  })

  it('reads chip and warning in order in the accessible name', () => {
    renderList({ rows: [warned({ warning: 'slash_command_unknown' })] })
    const item = screen.getByRole('listitem')
    expect(item.textContent).toMatch(/Concluída com avisos.*Rodar w.*, comando não encontrado.*/)
  })
})
