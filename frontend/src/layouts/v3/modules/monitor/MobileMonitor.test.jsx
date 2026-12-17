import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, screen, fireEvent, cleanup, act, within } from '@testing-library/react'
import MobileMonitor from './MobileMonitor.jsx'

// Focus moves with the real element.focus(): a synthetic focusout would give a false green.
afterEach(cleanup)

const waitingRow = (id, extra = {}) => ({
  kind: 'run', id, title: `Rodar ${id}`, status: 'waiting_retry', origin: 'automation', agent_kind: 'claude', panel: 'chat',
  refs: { run_id: id }, started_at: 100, ended_at: null, attempt_count: 1, retry_max: 2, next_attempt_at: 1765303000, ...extra,
})
const runningRow = (id) => waitingRow(id, { status: 'running', next_attempt_at: null })
const waiting = { actions: { retryNow: vi.fn(() => Promise.resolve()), switchAgent: vi.fn(), cancel: vi.fn() }, notify: vi.fn() }
const phone = (rows) => (
  <MobileMonitor status="ready" rows={rows} onRetry={vi.fn()} onOpenChat={vi.fn()} onOpenProcess={vi.fn()} onSeeDenied={vi.fn()} waiting={waiting} />
)
const flush = () => act(async () => {})
const rowButton = (title) => screen.getByText(title).closest('button')
const queueTitle = () => screen.getByRole('heading', { name: 'Fila de atividade' })

async function focusRetry() {
  const retry = screen.getByRole('button', { name: /Retentar agora/ })
  act(() => retry.focus())
  fireEvent.click(retry)
  await flush()
}

describe('focus on the phone', () => {
  it('phone row: focus goes back to the row button when the run leaves waiting', async () => {
    const { rerender } = render(phone([waitingRow('w')]))
    fireEvent.click(screen.getByRole('button', { name: 'Ações' }))
    await focusRetry()
    rerender(phone([runningRow('w')]))
    expect(document.activeElement).toBe(rowButton('Rodar w'))
  })

  it('open item: focus goes to the panel title after "Retentar agora"', async () => {
    const { rerender } = render(phone([waitingRow('w')]))
    fireEvent.click(rowButton('Rodar w'))
    await focusRetry()
    rerender(phone([runningRow('w')]))
    expect(document.activeElement).toBe(screen.getByRole('heading', { name: 'Rodar w' }))
  })

  it('open item that disappears focuses the queue title', async () => {
    const { rerender } = render(phone([waitingRow('w')]))
    fireEvent.click(rowButton('Rodar w'))
    await focusRetry()
    rerender(phone([]))
    await flush()
    expect(document.activeElement).toBe(queueTitle())
  })

  it('a row that leaves the list with the focus inside focuses the queue title', async () => {
    const { rerender } = render(phone([waitingRow('a'), waitingRow('b')]))
    act(() => rowButton('Rodar a').focus())
    rerender(phone([waitingRow('b')]))
    await flush()
    expect(document.activeElement).toBe(queueTitle())
  })

  // Inherited from the Revisor of F4.3: by keyboard, opening an item and "← Fila" left the focus on <body>.
  it('opening an item by its row puts the focus on the title of its panel', () => {
    render(phone([waitingRow('a'), runningRow('b')]))
    const row = rowButton('Rodar b')
    act(() => row.focus())
    fireEvent.click(row)
    expect(document.activeElement).toBe(screen.getByRole('heading', { name: 'Rodar b' }))
  })

  it('"← Fila" puts the focus back on the row it came from', () => {
    render(phone([waitingRow('a'), runningRow('b')]))
    fireEvent.click(rowButton('Rodar b'))
    const back = screen.getByRole('button', { name: '← Fila' })
    act(() => back.focus())
    fireEvent.click(back)
    expect(document.activeElement).toBe(rowButton('Rodar b'))
  })

  it('an item without a panel (a manual terminal) puts the focus on "← Fila"', () => {
    const manual = { kind: 'process', id: 'p1', title: 'bash', status: 'running', origin: 'manual', agent_kind: 'terminal', panel: null, refs: { pty_session_key: 'P::terminal::x' } }
    render(phone([manual]))
    fireEvent.click(rowButton('bash'))
    expect(document.activeElement).toBe(screen.getByRole('button', { name: '← Fila' }))
  })

  it('"← Fila" asked by the person: a later change of the list does not move the focus again', async () => {
    const { rerender } = render(phone([waitingRow('a'), waitingRow('b')]))
    fireEvent.click(rowButton('Rodar a'))
    const back = screen.getByRole('button', { name: '← Fila' })
    act(() => back.focus())
    fireEvent.click(back)
    expect(document.activeElement).toBe(rowButton('Rodar a'))
    act(() => rowButton('Rodar b').focus())
    rerender(phone([waitingRow('b'), waitingRow('c')]))
    await flush()
    expect(document.activeElement).toBe(rowButton('Rodar b'))
  })
})

describe('the short warning on the phone', () => {
  it('phone row shows the short warning next to the chip', () => {
    render(phone([runningRow('w'), waitingRow('d', { status: 'succeeded_with_warnings', warning: 'tools_denied' })]))
    const row = rowButton('Rodar d')
    expect(row.textContent).toContain('Concluída com avisos, ações negadas')
    const state = row.querySelector('.v3-mon-phone-row__state')
    expect(within(state).getByTitle(/Algumas ações foram negadas/)).toBeTruthy()
    expect(rowButton('Rodar w').querySelector('.v3-mon-warn')).toBeNull()
  })
})
