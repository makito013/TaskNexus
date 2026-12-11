import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest'
import { render, screen, fireEvent, cleanup, waitFor, within, act } from '@testing-library/react'
import { monitorApi } from '../../../../services/monitorApi.js'
import MonitorScreen, { DESKTOP_QUERY, PHONE_QUERY } from './MonitorScreen.jsx'
import { resetMonitorPrefsMemoryForTests } from './monitorPrefs.js'

// The panels have their own tests: here they only say which item they show.
vi.mock('./ChatPanel.jsx', () => ({ default: ({ title }) => <article aria-label={`painel ${title}`} /> }))
const terminalMounts = []
vi.mock('./TerminalPanel.jsx', async () => {
  const { useEffect } = await import('react')
  return {
    default: function FakeTerminal({ title }) {
      useEffect(() => {
        terminalMounts.push(title)
      }, [title])
      return <article aria-label={`painel ${title}`} />
    },
  }
})

let listeners = []
const matchesAt = (query, width) => (query === PHONE_QUERY && width <= 767) || (query === DESKTOP_QUERY && width >= 1280)
function viewport(width) {
  listeners = []
  vi.stubGlobal('matchMedia', (query) => ({
    matches: matchesAt(query, width),
    addEventListener(_type, handler) { listeners.push({ query, handler }) },
    removeEventListener() {},
  }))
}
// The window crosses a breakpoint: every hook listening hears its new answer.
function resizeTo(width) {
  act(() => {
    for (const { query, handler } of listeners) handler({ matches: matchesAt(query, width) })
  })
}

const ROWS = [
  { kind: 'run', id: 'r1', title: 'Deploy', status: 'running', origin: 'automation', agent_kind: 'terminal', panel: 'terminal', refs: { run_id: 'r1', attempt_id: 'a1' }, started_at: 10 },
  { kind: 'run', id: 'r2', title: 'Revisar', status: 'awaiting_permission', origin: 'automation', agent_kind: 'claude', panel: 'chat', refs: { run_id: 'r2', chat_session_key: 'k2' }, started_at: 5 },
  { kind: 'process', id: 'p1', title: 'bash', status: 'running', origin: 'manual', agent_kind: 'terminal', panel: null, refs: { pty_session_key: 'P::terminal::x' } },
]

beforeEach(() => {
  terminalMounts.length = 0
  window.localStorage.clear()
  resetMonitorPrefsMemoryForTests()
  vi.spyOn(monitorApi, 'fetchActivity').mockResolvedValue({ rows: ROWS })
})
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('MonitorScreen', () => {
  it('desktop: the queue and the grid side by side; pinning puts the panel in the grid', async () => {
    viewport(1440)
    vi.spyOn(monitorApi, 'fetchLayout').mockResolvedValue({ panels: [] })
    const put = vi.spyOn(monitorApi, 'putLayout').mockImplementation((_id, panels) => Promise.resolve({ panels }))
    render(<MonitorScreen source="automations" navigate={vi.fn()} />)
    await screen.findByText('Deploy')
    expect(screen.getByRole('heading', { name: 'Fila de atividade' })).toBeTruthy()
    expect(screen.getByRole('heading', { name: 'Grade ao vivo' })).toBeTruthy()
    // The fixed order: whoever needs the user first.
    const titles = within(screen.getByRole('list', { name: 'Itens da fila' })).getAllByRole('listitem').map((item) => item.dataset.key)
    expect(titles).toEqual(['r2', 'r1', 'p1'])
    fireEvent.click(screen.getByRole('checkbox', { name: 'Selecionar Deploy' }))
    fireEvent.click(screen.getByRole('button', { name: 'Fixar (1)' }))
    await screen.findByRole('article', { name: 'painel Deploy' })
    expect(put).toHaveBeenCalledWith('automations', [{ kind: 'terminal', ref: { run_id: 'r1' } }])
    expect(screen.getAllByRole('status')).toHaveLength(1)
  })

  it('a project reads its own source and its own grid', async () => {
    viewport(1440)
    vi.spyOn(monitorApi, 'fetchLayout').mockResolvedValue({ panels: [] })
    render(<MonitorScreen source="project" workspaceKey="Pessoal" navigate={vi.fn()} />)
    await screen.findByText('Deploy')
    expect(monitorApi.fetchActivity).toHaveBeenCalledWith({ source: 'project', workspaceKey: 'Pessoal' })
    expect(monitorApi.fetchLayout).toHaveBeenCalledWith('project:Pessoal')
  })

  it('a manual terminal opens on its own screen', async () => {
    viewport(1440)
    vi.spyOn(monitorApi, 'fetchLayout').mockResolvedValue({ panels: [] })
    const navigate = vi.fn()
    render(<MonitorScreen source="project" workspaceKey="P" navigate={navigate} />)
    const row = (await screen.findByText('bash')).closest('li')
    fireEvent.click(within(row).getByRole('button', { name: 'Abrir' }))
    expect(navigate).toHaveBeenCalledWith(`/projects/chat/${encodeURIComponent('P::terminal::x')}`)
  })

  it('tablet: the queue folds above the grid, folded once something is pinned', async () => {
    viewport(1000)
    vi.spyOn(monitorApi, 'fetchLayout').mockResolvedValue({ panels: [{ kind: 'chat', ref: { run_id: 'r2' } }] })
    render(<MonitorScreen source="automations" navigate={vi.fn()} />)
    await screen.findByRole('article', { name: 'painel Revisar' })
    const fold = screen.getByRole('button', { name: 'Fila de atividade · 3' })
    expect(fold.getAttribute('aria-expanded')).toBe('false')
    fireEvent.click(fold)
    expect(fold.getAttribute('aria-expanded')).toBe('true')
  })

  it('tablet: a row the address marks opens the queue even with panels pinned (Abrir no monitor)', async () => {
    viewport(1000)
    vi.spyOn(monitorApi, 'fetchLayout').mockResolvedValue({ panels: [{ kind: 'chat', ref: { run_id: 'r2' } }] })
    render(<MonitorScreen source="automations" markedKey="r1" navigate={vi.fn()} />)
    await screen.findByRole('article', { name: 'painel Revisar' })
    expect(screen.getByRole('button', { name: 'Fila de atividade · 3' }).getAttribute('aria-expanded')).toBe('true')
    expect(screen.getByRole('checkbox', { name: 'Selecionar Deploy' }).checked).toBe(true)
  })

  it('a grid that fails to load says so and keeps the queue', async () => {
    viewport(1440)
    vi.spyOn(monitorApi, 'fetchLayout').mockRejectedValue(new Error('down'))
    render(<MonitorScreen source="automations" navigate={vi.fn()} />)
    expect(await screen.findByText('Não consegui carregar a grade.')).toBeTruthy()
    expect(screen.getByText('Deploy')).toBeTruthy()
  })

  it('phone: one item at a time with Anterior / Próximo, no grid and no checkbox', async () => {
    viewport(390)
    vi.spyOn(monitorApi, 'fetchLayout').mockResolvedValue({ panels: [] })
    const navigate = vi.fn()
    render(<MonitorScreen source="automations" navigate={navigate} />)
    fireEvent.click(await screen.findByRole('button', { name: /Revisar/ }))
    expect(screen.queryByRole('heading', { name: 'Grade ao vivo' })).toBeNull()
    expect(screen.queryByRole('checkbox')).toBeNull()
    expect(screen.getByRole('region', { name: 'Item 1 de 3' })).toBeTruthy()
    expect(screen.getByRole('article', { name: 'painel Revisar' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Anterior' }).disabled).toBe(true)
    fireEvent.click(screen.getByRole('button', { name: 'Próximo: Deploy' }))
    expect(screen.getByRole('article', { name: 'painel Deploy' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Próximo: bash' }))
    fireEvent.click(screen.getByRole('button', { name: 'Abrir' }))
    expect(navigate).toHaveBeenCalledWith(`/projects/chat/${encodeURIComponent('P::terminal::x')}`)
    fireEvent.click(screen.getByRole('button', { name: '← Fila' }))
    expect(screen.getByRole('heading', { name: 'Fila de atividade' })).toBeTruthy()
  })

  it('phone: the item of the address opens directly', async () => {
    viewport(390)
    vi.spyOn(monitorApi, 'fetchLayout').mockResolvedValue({ panels: [] })
    render(<MonitorScreen source="automations" markedKey="r1" navigate={vi.fn()} />)
    await waitFor(() => expect(screen.getByRole('article', { name: 'painel Deploy' })).toBeTruthy())
  })

  it('crossing 1280 px folds the queue but never remounts a terminal panel (it would let go of its terminal)', async () => {
    viewport(1440)
    vi.spyOn(monitorApi, 'fetchLayout').mockResolvedValue({ panels: [{ kind: 'terminal', ref: { run_id: 'r1' } }] })
    render(<MonitorScreen source="automations" navigate={vi.fn()} />)
    await screen.findByRole('article', { name: 'painel Deploy' })
    expect(terminalMounts).toEqual(['Deploy'])
    resizeTo(1000)
    expect(screen.getByRole('button', { name: 'Fila de atividade · 3' })).toBeTruthy()
    resizeTo(1440)
    expect(screen.queryByRole('button', { name: /^Fila de atividade ·/ })).toBeNull()
    expect(terminalMounts).toEqual(['Deploy'])
  })

  it('"Soltar" writes the grid without that panel and the panel leaves (its connection closes on unmount) (CA22)', async () => {
    viewport(1440)
    vi.spyOn(monitorApi, 'fetchLayout').mockResolvedValue({ panels: [{ kind: 'terminal', ref: { run_id: 'r1' } }, { kind: 'chat', ref: { run_id: 'r2' } }] })
    const put = vi.spyOn(monitorApi, 'putLayout').mockImplementation((_id, panels) => Promise.resolve({ panels }))
    render(<MonitorScreen source="automations" navigate={vi.fn()} />)
    await screen.findByRole('article', { name: 'painel Deploy' })
    fireEvent.click(screen.getByRole('button', { name: 'Soltar Deploy da grade' }))
    await waitFor(() => expect(screen.queryByRole('article', { name: 'painel Deploy' })).toBeNull())
    expect(put).toHaveBeenCalledWith('automations', [{ kind: 'chat', ref: { run_id: 'r2' } }])
    expect(screen.getByRole('article', { name: 'painel Revisar' })).toBeTruthy()
  })

  it('"Fixar" with the grid unread writes nothing and says why; after "Tentar de novo" it works', async () => {
    viewport(1440)
    const server = [{ kind: 'chat', ref: { run_id: 'old1' } }]
    vi.spyOn(monitorApi, 'fetchLayout').mockRejectedValueOnce(new Error('down')).mockResolvedValue({ panels: server })
    const put = vi.spyOn(monitorApi, 'putLayout').mockImplementation((_id, panels) => Promise.resolve({ panels }))
    render(<MonitorScreen source="automations" navigate={vi.fn()} />)
    await screen.findByText('Não consegui carregar a grade.')
    fireEvent.click(await screen.findByRole('checkbox', { name: 'Selecionar Deploy' }))
    fireEvent.click(screen.getByRole('button', { name: 'Fixar (1)' }))
    expect(await screen.findByText(/A grade ainda não foi carregada/)).toBeTruthy()
    expect(put).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Tentar de novo' }))
    await waitFor(() => expect(screen.queryByText('Não consegui carregar a grade.')).toBeNull())
    fireEvent.click(screen.getByRole('button', { name: 'Fixar (1)' }))
    await waitFor(() => expect(put).toHaveBeenCalledTimes(1))
    expect(put).toHaveBeenCalledWith('automations', [...server, { kind: 'terminal', ref: { run_id: 'r1' } }])
  })
})
