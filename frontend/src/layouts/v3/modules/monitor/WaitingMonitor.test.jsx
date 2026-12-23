import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, screen, fireEvent, cleanup, within, waitFor, act } from '@testing-library/react'
import ActivityList from './ActivityList.jsx'
import MobileMonitor from './MobileMonitor.jsx'
import ChatPanel from './ChatPanel.jsx'
import MonitorScreen from './MonitorScreen.jsx'
import TerminalPanel from './TerminalPanel.jsx'
import { isQueueRow, sortRows, waitingSummary, withRunDetails } from './activityModel.js'

// The screen test drives the rows by hand: neither the polling nor the stored grid is under test here.
const screenData = vi.hoisted(() => ({ rows: [], panels: [] }))
vi.mock('./useActivity.js', () => ({
  useActivity: () => ({ status: 'ready', rows: screenData.rows, schedules: null, error: null, refetch: () => {} }),
}))
// Only the hook is replaced (the texts of the grids stay the real ones): one saved grid holding the panels of the test.
vi.mock('./useMonitorLayout.js', async (importOriginal) => ({
  ...(await importOriginal()),
  useMonitorLayout: () => {
    const active = { id: 'g1', name: 'Grade 1', panels: screenData.panels, revision: 1, position: 0, persisted: true }
    const done = () => Promise.resolve({ ok: true, layout: active })
    return {
      status: 'ready', layouts: [active], limits: { max_layouts: 8, max_panels: 12, max_terminal_panels: 6, max_name_length: 24 },
      activeId: 'g1', active, panels: screenData.panels, busy: false, notice: null, undo: null,
      select: () => {}, create: done, rename: done, remove: done, undoRemove: done, dismissUndo: () => {}, dismissNotice: () => {},
      move: done, pin: done, unpin: done, retry: () => {},
    }
  },
}))
vi.mock('../chat/terminal/TerminalFrame.jsx', () => ({ default: () => <div data-testid="terminal" /> }))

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

  it('keeps the failures among the ones that ask for attention, until the person decides on them', () => {
    const ended = (id, status, startedAt, extra = {}) => ({ kind: 'run', id, status, started_at: startedAt, ...extra })
    const rows = [ended('ok', 'succeeded', 90), ended('warned', 'succeeded_with_warnings', 80), ended('failed', 'failed', 10), ended('notice', 'succeeded', 5, { attention_at: 6 })]
    expect(sortRows(rows).map((row) => row.id)).toEqual(['warned', 'failed', 'notice', 'ok'])
    const triaged = withRunDetails(rows, new Map([['warned', { id: 'warned', triage: 'done' }], ['notice', { id: 'notice', triage: 'error' }]]))
    expect(sortRows(triaged).map((row) => row.id)).toEqual(['failed', 'ok', 'warned', 'notice'])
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

// Focus moves with the real element.focus(): a synthetic focusout would give a false green.
describe('focus when a run leaves the waiting state', () => {
  const listProps = { status: 'ready', pinnedKeys: new Set(), pinnedTerminals: 0, onPin: vi.fn(), onUnpin: vi.fn(), onRetry: vi.fn() }
  const flush = () => act(async () => {})
  const openActions = (title) => {
    const item = screen.getByText(title).closest('li')
    fireEvent.click(within(item).getByRole('button', { name: 'Ações' }))
    return within(item).getByRole('button', { name: /Retentar agora/ })
  }
  const queueTitle = () => screen.getByRole('heading', { name: 'Fila de atividade' })

  it('keeps focus on the queue row when a run leaves waiting after "Retentar agora"', async () => {
    const waiting = { actions: actions(), notify: vi.fn() }
    const { rerender } = render(<ActivityList {...listProps} rows={[waitingRow('w')]} waiting={waiting} />)
    const retry = openActions('Rodar w')
    act(() => retry.focus())
    fireEvent.click(retry)
    await flush()
    rerender(<ActivityList {...listProps} rows={[runningRow('w')]} waiting={waiting} />)
    expect(document.activeElement).toBe(screen.getByText('Rodar w').closest('li'))
  })

  it('keeps focus in the search field when another row leaves waiting (CA22)', async () => {
    const waiting = { actions: actions(), notify: vi.fn() }
    const { rerender } = render(<ActivityList {...listProps} rows={[waitingRow('a'), waitingRow('b')]} waiting={waiting} />)
    const retry = openActions('Rodar a')
    act(() => retry.focus())
    const search = screen.getByRole('searchbox', { name: 'Buscar na fila' })
    act(() => search.focus())
    await flush()
    rerender(<ActivityList {...listProps} rows={[runningRow('a'), waitingRow('b')]} waiting={waiting} />)
    expect(document.activeElement).toBe(search)
  })

  it('focuses the queue title when the focused row leaves the list (CA23)', async () => {
    const waiting = { actions: actions(), notify: vi.fn() }
    const { rerender } = render(<ActivityList {...listProps} rows={[waitingRow('a'), waitingRow('b')]} waiting={waiting} />)
    const retry = openActions('Rodar a')
    act(() => retry.focus())
    rerender(<ActivityList {...listProps} rows={[waitingRow('b')]} waiting={waiting} />)
    await flush()
    expect(document.activeElement).toBe(queueTitle())
  })

  it('focuses the queue title when the list itself gives way to "Nada nesta busca" (CA23)', async () => {
    const waiting = { actions: actions(), notify: vi.fn() }
    const { rerender } = render(<ActivityList {...listProps} rows={[waitingRow('a'), waitingRow('b')]} waiting={waiting} />)
    fireEvent.change(screen.getByRole('searchbox', { name: 'Buscar na fila' }), { target: { value: 'Rodar a' } })
    const retry = openActions('Rodar a')
    act(() => retry.focus())
    rerender(<ActivityList {...listProps} rows={[waitingRow('b')]} waiting={waiting} />)
    await flush()
    expect(screen.getByText('Nada nesta busca.')).toBeTruthy()
    expect(document.activeElement).toBe(queueTitle())
  })

  it.each([
    ['chat', ChatPanel, { sessionKey: null }],
    ['terminal', TerminalPanel, { attemptId: null }],
  ])('focuses the panel title of the grid when the waiting block goes away (%s)', async (_kind, Panel, extra) => {
    const waiting = { actions: actions(), notify: vi.fn() }
    const panel = (row) => <Panel panelId="p" row={row} title="Rodar w" caption="" waiting={waiting} {...extra} />
    const { rerender } = render(panel(waitingRow('w')))
    const retry = screen.getByRole('button', { name: /Retentar agora/ })
    act(() => retry.focus())
    fireEvent.click(retry)
    await flush()
    rerender(panel({ ...runningRow('w'), refs: { run_id: 'w' } }))
    expect(document.activeElement).toBe(screen.getByRole('heading', { name: 'Rodar w' }))
  })

  it('the status region announces once', async () => {
    const waiting = { actions: actions(), notify: vi.fn() }
    screenData.rows = [{ ...waitingRow('w'), panel: 'chat' }]
    screenData.panels = [{ kind: 'chat', ref: { run_id: 'w' } }]
    const element = () => <MonitorScreen source="project" workspaceKey="w1" navigate={vi.fn()} waiting={waiting} />
    const { rerender } = render(element())
    const grid = screen.getByRole('region', { name: 'Grade ao vivo' })
    const retry = within(grid).getByRole('button', { name: /Retentar agora/ })
    act(() => retry.focus())
    screenData.rows = [{ ...runningRow('w'), refs: { run_id: 'w' } }]
    rerender(element())
    await flush()
    const regions = screen.getAllByRole('status')
    expect(regions).toHaveLength(1)
    expect(regions[0].textContent).toBe('Rodar w: rodando.')
    expect(document.activeElement).toBe(within(grid).getByRole('heading', { name: 'Rodar w' }))
  })
})
