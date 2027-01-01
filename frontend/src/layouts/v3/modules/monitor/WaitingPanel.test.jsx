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

describe('what the waiting panel says (card 443)', () => {
  const show = (extra) => {
    const { container } = render(<ChatPanel panelId="p" row={waitingRow('w', extra)} title="t" caption="" sessionKey="old-w" />)
    return container.querySelector('.v3-mon-waiting').textContent
  }

  it('shows a wait for the usage limit without a counter or a last failure', () => {
    const shown = show({ limit_wait: true, resumes_chat: true, tries_used: 0, attempts: [{ status: 'failed', error_kind: 'rate_limited' }] })
    expect(shown).toMatch(/^Aguardando o limite de uso do Claude\. Continua .+\.No mesmo chat\. Esta espera não gasta tentativa\./)
    expect(shown).not.toMatch(/Tentativa |Última falha/)
  })

  it('says the conversation is busy', () => {
    expect(show({ waiting_for_chat: true, limit_wait: true })).toBe('Esperando a conversa ficar livre.')
  })

  it('counts the tries really spent and says the chat goes on', () => {
    const shown = show({ attempt_count: 3, tries_used: 1, resumes_chat: true, attempts: [{ status: 'failed', error_kind: 'process_exited' }] })
    expect(shown).toContain('Tentativa 2 de 3.')
    expect(shown).toContain('Última falha: O processo do agente terminou antes da hora. Continua no mesmo chat.')
  })

  it('takes the fields of the wait from the run of the list of runs', () => {
    const fields = { tries_used: 0, limit_waits: 1, limit_wait: true, waiting_for_chat: false, chat_session_key: 'k', resumes_chat: true }
    const [row] = withRunDetails([{ kind: 'run', id: 'a', status: 'waiting_retry' }], new Map([['a', { id: 'a', ...fields }]]))
    expect(row).toMatchObject(fields)
  })
})
