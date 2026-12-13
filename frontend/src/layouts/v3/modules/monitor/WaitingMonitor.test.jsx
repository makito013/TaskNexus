import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, screen, fireEvent, cleanup, within, waitFor } from '@testing-library/react'
import ActivityList from './ActivityList.jsx'
import MobileMonitor from './MobileMonitor.jsx'
import ChatPanel from './ChatPanel.jsx'
import { isQueueRow, sortRows, waitingSummary, withRunDetails } from './activityModel.js'

afterEach(cleanup)

const waitingRow = (id, extra = {}) => ({
  kind: 'run', id, title: `Rodar ${id}`, status: 'waiting_retry', origin: 'automation', agent_kind: 'claude', panel: 'chat',
  refs: { run_id: id, chat_session_key: `old-${id}` }, started_at: 100, ended_at: null, attempt_count: 1, retry_max: 2,
  next_attempt_at: 1765303000, parent_run_id: null, chain_depth: 0, ...extra,
})
const runningRow = (id) => ({ ...waitingRow(id), status: 'running', next_attempt_at: null })

function renderList(rows, waiting) {
  render(
    <ActivityList status="ready" rows={rows} pinnedKeys={new Set()} pinnedTerminals={0} onPin={vi.fn()} onUnpin={vi.fn()} onRetry={vi.fn()} waiting={waiting} />,
  )
}
const actions = () => ({ retryNow: vi.fn(() => Promise.resolve()), switchAgent: vi.fn(), cancel: vi.fn(() => Promise.resolve()), ack: vi.fn(() => Promise.resolve()) })

describe('waiting rows in the queue model', () => {
  it('keeps the fixed order: running, queued, waiting by earliest next attempt, then the rest', () => {
    const rows = sortRows([
      waitingRow('late', { next_attempt_at: 900 }),
      { ...runningRow('run'), status: 'queued' },
      waitingRow('soon', { next_attempt_at: 100 }),
      runningRow('now'),
    ])
    expect(rows.map((row) => row.id)).toEqual(['now', 'run', 'soon', 'late'])
  })

  it('does not list a skipped run in the queue', () => {
    expect(isQueueRow({ kind: 'run', status: 'skipped' })).toBe(false)
    expect(isQueueRow({ kind: 'run', status: 'failed' })).toBe(true)
    expect(isQueueRow({ kind: 'chat', status: 'idle' })).toBe(true)
  })

  it('joins the retry numbers of the run of the list of runs', () => {
    const rows = withRunDetails([{ kind: 'run', id: 'a', status: 'waiting_retry' }], new Map([['a', { id: 'a', attempt_count: 1, retry_max: 2, next_attempt_at: 5 }]]))
    expect(rows[0].retry_max).toBe(2)
    expect(waitingSummary({ attempt_count: 1, retry_max: 2, next_attempt_at: null })).toBe('tentativa 2 de 3')
    expect(waitingSummary({})).toBeNull()
  })
})

describe('waiting row of the activity list', () => {
  it('says the next attempt and shows the chain chip', () => {
    renderList([waitingRow('w', { parent_run_id: 'p', chain_depth: 1 })], { actions: actions(), notify: vi.fn() })
    expect(screen.getByText(/tentativa 2 de 3/)).toBeTruthy()
    expect(screen.getByText('Cadeia 2 de 3')).toBeTruthy()
  })

  it('opens the actions with the keyboard only and Esc closes them returning the focus', async () => {
    renderList([waitingRow('w')], { actions: actions(), notify: vi.fn() })
    const toggle = screen.getByRole('button', { name: 'Ações' })
    expect(toggle.getAttribute('aria-expanded')).toBe('false')
    fireEvent.click(toggle)
    expect(toggle.getAttribute('aria-expanded')).toBe('true')
    const panel = document.getElementById(toggle.getAttribute('aria-controls'))
    expect(within(panel).getByRole('button', { name: /Retentar agora/ })).toBeTruthy()
    fireEvent.keyDown(within(panel).getByRole('button', { name: /Retentar agora/ }), { key: 'Escape' })
    expect(toggle.getAttribute('aria-expanded')).toBe('false')
    await waitFor(() => expect(document.activeElement).toBe(toggle))
  })

  it('has no actions button for a row that is not waiting', () => {
    renderList([runningRow('r')], { actions: actions(), notify: vi.fn() })
    expect(screen.queryByRole('button', { name: 'Ações' })).toBeNull()
  })
})

describe('waiting row of the phone queue (360 px)', () => {
  const longTitle = 'Revisar ao entrar em Revisão · #444 Corrigir login no Safari quando a sessão expira'
  function renderPhone(rows, waiting) {
    render(<MobileMonitor status="ready" rows={rows} onRetry={vi.fn()} onOpenChat={vi.fn()} onOpenProcess={vi.fn()} onSeeDenied={vi.fn()} waiting={waiting} />)
  }

  it('has its own Ações button, outside the row button, that opens the actions and Esc closes them returning the focus', async () => {
    const wait = { actions: actions(), notify: vi.fn() }
    renderPhone([waitingRow('w', { title: longTitle })], wait)
    const toggle = screen.getByRole('button', { name: 'Ações' })
    expect(toggle.closest('.v3-mon-phone-row')).toBeNull()
    expect(toggle.getAttribute('aria-expanded')).toBe('false')
    toggle.focus()
    fireEvent.click(toggle)
    const panel = document.getElementById(toggle.getAttribute('aria-controls'))
    const retry = within(panel).getByRole('button', { name: /Retentar agora/ })
    expect(within(panel).getByRole('button', { name: /Cancelar/ })).toBeTruthy()
    fireEvent.click(retry)
    await waitFor(() => expect(wait.actions.retryNow).toHaveBeenCalled())
    fireEvent.keyDown(retry, { key: 'Escape' })
    expect(toggle.getAttribute('aria-expanded')).toBe('false')
    await waitFor(() => expect(document.activeElement).toBe(toggle))
    expect(screen.queryByRole('region', { name: /^Item / })).toBeNull()
  })

  it('has no Ações button for a row that is not waiting nor without the actions', () => {
    renderPhone([runningRow('r')], { actions: actions(), notify: vi.fn() })
    expect(screen.queryByRole('button', { name: 'Ações' })).toBeNull()
    cleanup()
    renderPhone([waitingRow('w')], null)
    expect(screen.queryByRole('button', { name: 'Ações' })).toBeNull()
  })

  it('cuts a long title inside the row and keeps it whole in title', () => {
    renderPhone([waitingRow('w', { title: longTitle })], { actions: actions(), notify: vi.fn() })
    const title = document.querySelector('.v3-mon-phone-row .v3-mon-row__title')
    expect(title.getAttribute('title')).toBe(longTitle)
    const css = readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), 'Monitor.css'), 'utf8')
    expect(css).toMatch(/\.v3-mon-phone-row > \*\s*\{\s*max-width:\s*100%/)
    expect(css).toMatch(/\.v3-mon-row__title\s*\{[^}]*overflow:\s*hidden[^}]*text-overflow:\s*ellipsis[^}]*white-space:\s*nowrap/)
  })
})

describe('waiting panel', () => {
  it('opens no connection and offers the actions', () => {
    const wait = { actions: actions(), notify: vi.fn() }
    render(<ChatPanel panelId="p" row={waitingRow('w')} title="Rodar w" caption="" sessionKey="old-w" waiting={wait} />)
    expect(screen.getByText(/Esperando a próxima tentativa/)).toBeTruthy()
    expect(screen.queryByRole('log')).toBeNull()
    expect(screen.getByRole('button', { name: /Retentar agora/ })).toBeTruthy()
  })

  it('says a new attempt began while the new session is not there yet', () => {
    render(<ChatPanel panelId="p" row={{ ...runningRow('w'), refs: { run_id: 'w' } }} title="t" caption="" sessionKey={null} />)
    expect(screen.getByText('Nova tentativa começou. Abrindo o chat…')).toBeTruthy()
  })
})
