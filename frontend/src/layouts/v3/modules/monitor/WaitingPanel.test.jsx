import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, screen, cleanup } from '@testing-library/react'
import ChatPanel from './ChatPanel.jsx'
import { withRunDetails } from './activityModel.js'

afterEach(cleanup)

const waitingRow = (id, extra = {}) => ({
  kind: 'run', id, title: `Rodar ${id}`, status: 'waiting_retry', origin: 'automation', agent_kind: 'claude', panel: 'chat',
  refs: { run_id: id, chat_session_key: `old-${id}` }, started_at: 100, ended_at: null, attempt_count: 1, retry_max: 2,
  next_attempt_at: 1765303000, parent_run_id: null, chain_depth: 0, ...extra,
})
const runningRow = (id) => ({ ...waitingRow(id), status: 'running', next_attempt_at: null })

const actions = () => ({ retryNow: vi.fn(() => Promise.resolve()), switchAgent: vi.fn(), cancel: vi.fn(() => Promise.resolve()), ack: vi.fn(() => Promise.resolve()) })

it('joins the retry numbers of the run of the list of runs', () => {
  const rows = withRunDetails([{ kind: 'run', id: 'a', status: 'waiting_retry' }], new Map([['a', { id: 'a', attempt_count: 1, retry_max: 2, next_attempt_at: 5 }]]))
  expect(rows[0].retry_max).toBe(2)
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
