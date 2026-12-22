import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest'
import { render, screen, fireEvent, cleanup, waitFor, within, act } from '@testing-library/react'
import { monitorApi } from '../../../../services/monitorApi.js'
import { installDialogElementStub } from '../../../../test/dialogElementStub.js'
import MonitorScreen, { DESKTOP_QUERY, PHONE_QUERY } from './MonitorScreen.jsx'
import { gridListOf, gridOf, gridWritten } from '../../../../test/monitorGridFixtures.js'
import { resetMonitorPrefsMemoryForTests } from './monitorPrefs.js'

installDialogElementStub()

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
    vi.spyOn(monitorApi, 'fetchGrids').mockResolvedValue(gridListOf(gridOf([])))
    const pin = vi.spyOn(monitorApi, 'pinGrid').mockResolvedValue(gridWritten(gridOf([{ kind: 'terminal', ref: { run_id: 'r1' } }], { revision: 2 })))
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
    expect(pin).toHaveBeenCalledWith('automations', [{ kind: 'terminal', ref: { run_id: 'r1' } }])
    expect(screen.getAllByRole('status')).toHaveLength(1)
    expect(screen.getByRole('status').textContent).toContain('“Deploy” fixado na grade “Grade 1”.')
  })

  it('a project reads its own source and its own grid', async () => {
    viewport(1440)
    vi.spyOn(monitorApi, 'fetchGrids').mockResolvedValue(gridListOf(gridOf([], { id: 'project:Pessoal', source: 'project', workspaceKey: 'Pessoal' })))
    render(<MonitorScreen source="project" workspaceKey="Pessoal" navigate={vi.fn()} />)
    await screen.findByText('Deploy')
    expect(monitorApi.fetchActivity).toHaveBeenCalledWith({ source: 'project', workspaceKey: 'Pessoal' })
    expect(monitorApi.fetchGrids).toHaveBeenCalledWith({ source: 'project', workspaceKey: 'Pessoal' })
  })

  it('a manual terminal opens on its own screen', async () => {
    viewport(1440)
    vi.spyOn(monitorApi, 'fetchGrids').mockResolvedValue(gridListOf(gridOf([])))
    const navigate = vi.fn()
    render(<MonitorScreen source="project" workspaceKey="P" navigate={navigate} />)
    const row = (await screen.findByText('bash')).closest('li')
    fireEvent.click(within(row).getByRole('button', { name: 'Abrir' }))
    expect(navigate).toHaveBeenCalledWith(`/projects/chat/${encodeURIComponent('P::terminal::x')}`)
  })

  it('tablet: the queue folds above the grid, folded once something is pinned', async () => {
    viewport(1000)
    vi.spyOn(monitorApi, 'fetchGrids').mockResolvedValue(gridListOf(gridOf([{ kind: 'chat', ref: { run_id: 'r2' } }])))
    render(<MonitorScreen source="automations" navigate={vi.fn()} />)
    await screen.findByRole('article', { name: 'painel Revisar' })
    const fold = screen.getByRole('button', { name: 'Fila de atividade · 3' })
    expect(fold.getAttribute('aria-expanded')).toBe('false')
    fireEvent.click(fold)
    expect(fold.getAttribute('aria-expanded')).toBe('true')
  })

  it('tablet: a row the address marks opens the queue even with panels pinned (Abrir no monitor)', async () => {
    viewport(1000)
    vi.spyOn(monitorApi, 'fetchGrids').mockResolvedValue(gridListOf(gridOf([{ kind: 'chat', ref: { run_id: 'r2' } }])))
    render(<MonitorScreen source="automations" markedKey="r1" navigate={vi.fn()} />)
    await screen.findByRole('article', { name: 'painel Revisar' })
    expect(screen.getByRole('button', { name: 'Fila de atividade · 3' }).getAttribute('aria-expanded')).toBe('true')
    expect(screen.getByRole('checkbox', { name: 'Selecionar Deploy' }).checked).toBe(true)
  })

  it('a grid that fails to load says so and keeps the queue', async () => {
    viewport(1440)
    vi.spyOn(monitorApi, 'fetchGrids').mockRejectedValue(new Error('down'))
    render(<MonitorScreen source="automations" navigate={vi.fn()} />)
    expect(await screen.findByText('Não consegui carregar a grade.')).toBeTruthy()
    expect(screen.getByText('Deploy')).toBeTruthy()
  })

  it('phone: one item at a time with Anterior / Próximo, the grid mounted but hidden, no checkbox', async () => {
    viewport(390)
    vi.spyOn(monitorApi, 'fetchGrids').mockResolvedValue(gridListOf(gridOf([])))
    const navigate = vi.fn()
    const { container } = render(<MonitorScreen source="automations" navigate={navigate} />)
    // The "Fila" view: the grid stays mounted (ADR-AUT-41) inside a hidden slot, so no role query can mask it (C141).
    const gridSlot = container.querySelector('#v3-mon-grid-slot')
    expect(gridSlot.hidden).toBe(true)
    expect(gridSlot.querySelector('.v3-mon-grid')).toBeTruthy()
    fireEvent.click((await screen.findByText('Revisar')).closest('button'))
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
    vi.spyOn(monitorApi, 'fetchGrids').mockResolvedValue(gridListOf(gridOf([])))
    render(<MonitorScreen source="automations" markedKey="r1" navigate={vi.fn()} />)
    await waitFor(() => expect(screen.getByRole('article', { name: 'painel Deploy' })).toBeTruthy())
  })

  it('crossing 1280 px folds the queue but never remounts a terminal panel (it would let go of its terminal)', async () => {
    viewport(1440)
    vi.spyOn(monitorApi, 'fetchGrids').mockResolvedValue(gridListOf(gridOf([{ kind: 'terminal', ref: { run_id: 'r1' } }])))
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
    vi.spyOn(monitorApi, 'fetchGrids').mockResolvedValue(gridListOf(gridOf([{ kind: 'terminal', ref: { run_id: 'r1' } }, { kind: 'chat', ref: { run_id: 'r2' } }])))
    const unpin = vi.spyOn(monitorApi, 'unpinGrid').mockResolvedValue(gridWritten(gridOf([{ kind: 'chat', ref: { run_id: 'r2' } }], { revision: 2 })))
    render(<MonitorScreen source="automations" navigate={vi.fn()} />)
    await screen.findByRole('article', { name: 'painel Deploy' })
    fireEvent.click(screen.getByRole('button', { name: 'Soltar Deploy da grade' }))
    await waitFor(() => expect(screen.queryByRole('article', { name: 'painel Deploy' })).toBeNull())
    expect(unpin).toHaveBeenCalledWith('automations', ['r1'])
    expect(screen.getByRole('article', { name: 'painel Revisar' })).toBeTruthy()
  })

  it('"Fixar" with the grid unread writes nothing and says why; after "Tentar de novo" it works', async () => {
    viewport(1440)
    const server = [{ kind: 'chat', ref: { run_id: 'old1' } }]
    vi.spyOn(monitorApi, 'fetchGrids').mockRejectedValueOnce(new Error('down')).mockResolvedValue(gridListOf(gridOf(server)))
    const put = vi.spyOn(monitorApi, 'pinGrid').mockResolvedValue(gridWritten(gridOf([...server, { kind: 'terminal', ref: { run_id: 'r1' } }], { revision: 2 })))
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
    expect(put).toHaveBeenCalledWith('automations', [{ kind: 'terminal', ref: { run_id: 'r1' } }])
  })

  describe('saved grids', () => {
    const chatPanel = { kind: 'chat', ref: { run_id: 'r2' } }
    const terminalPanel = { kind: 'terminal', ref: { run_id: 'r1' } }
    const two = () => gridListOf(
      gridOf([terminalPanel], { id: 'automations', name: 'Grade 1', position: 0 }),
      gridOf([chatPanel], { id: 'g_two', name: 'Grade 2', position: 1 }),
    )

    it('opens the grid of the device, shows only its panels and tells where "Fixar" goes', async () => {
      viewport(1440)
      vi.spyOn(monitorApi, 'fetchGrids').mockResolvedValue(two())
      render(<MonitorScreen source="automations" navigate={vi.fn()} />)
      await screen.findByRole('article', { name: 'painel Deploy' })
      expect(screen.queryByRole('article', { name: 'painel Revisar' })).toBeNull()
      fireEvent.click(screen.getByRole('tab', { name: /^Grade 2/ }))
      await screen.findByRole('article', { name: 'painel Revisar' })
      expect(screen.queryByRole('article', { name: 'painel Deploy' })).toBeNull()
      expect(screen.getByRole('status').textContent).toContain('Grade “Grade 2” aberta. 1 painel.')
      fireEvent.click(screen.getByRole('checkbox', { name: 'Selecionar Deploy' }))
      expect(screen.getByText('Fixar vai para a grade “Grade 2”.')).toBeTruthy()
    })

    it('switching grades does not remount the queue, and there is one status region', async () => {
      viewport(1440)
      vi.spyOn(monitorApi, 'fetchGrids').mockResolvedValue(two())
      render(<MonitorScreen source="automations" navigate={vi.fn()} />)
      await screen.findByRole('article', { name: 'painel Deploy' })
      const queueBefore = screen.getByRole('list', { name: 'Itens da fila' })
      fireEvent.click(screen.getByRole('tab', { name: /^Grade 2/ }))
      await screen.findByRole('article', { name: 'painel Revisar' })
      expect(screen.getByRole('list', { name: 'Itens da fila' })).toBe(queueBefore)
      expect(screen.getAllByRole('status')).toHaveLength(1)
    })

    it('"Nova grade" creates the next one, makes it active, puts the focus on its tab and says it', async () => {
      viewport(1440)
      vi.spyOn(monitorApi, 'fetchGrids').mockResolvedValue(two())
      const created = gridOf([], { id: 'g_new', name: 'Grade 3', position: 2 })
      const create = vi.spyOn(monitorApi, 'createGrid').mockResolvedValue(gridWritten(created, ...two().layouts))
      render(<MonitorScreen source="automations" navigate={vi.fn()} />)
      await screen.findByRole('article', { name: 'painel Deploy' })
      fireEvent.click(screen.getByRole('button', { name: 'Nova grade' }))
      await waitFor(() => expect(screen.getByRole('tab', { name: /^Grade 3/ }).getAttribute('aria-selected')).toBe('true'))
      expect(create).toHaveBeenCalledWith(expect.objectContaining({ source: 'automations', name: 'Grade 3' }))
      expect(document.activeElement).toBe(screen.getByRole('tab', { name: /^Grade 3/ }))
      expect(screen.getByRole('status').textContent).toContain('Grade “Grade 3” criada.')
    })

    it('renames to a name that looks like HTML and shows it as text (CA01)', async () => {
      viewport(1440)
      vi.spyOn(monitorApi, 'fetchGrids').mockResolvedValue(gridListOf(gridOf([terminalPanel])))
      const renamed = gridOf([terminalPanel], { name: '<img src=x onerror=1>', revision: 2 })
      const rename = vi.spyOn(monitorApi, 'renameGrid').mockResolvedValue(gridWritten(renamed))
      const { container } = render(<MonitorScreen source="automations" navigate={vi.fn()} />)
      await screen.findByRole('article', { name: 'painel Deploy' })
      fireEvent.click(screen.getByRole('button', { name: 'Renomear a grade “Grade 1”' }))
      fireEvent.change(screen.getByLabelText('Nome da grade'), { target: { value: '<img src=x onerror=1>' } })
      fireEvent.click(screen.getByRole('button', { name: 'Salvar' }))
      await waitFor(() => expect(screen.getByRole('tab').title).toBe('<img src=x onerror=1>'))
      expect(rename).toHaveBeenCalledWith('automations', '<img src=x onerror=1>')
      expect(container.querySelector('img')).toBeNull()
      expect(document.activeElement).toBe(screen.getByRole('button', { name: /^Renomear a grade/ }))
    })

    it('deleting shows the undo strip, falls to the neighbour and "Desfazer" brings the grade back', async () => {
      viewport(1440)
      vi.spyOn(monitorApi, 'fetchGrids').mockResolvedValue(two())
      const left = gridOf([chatPanel], { id: 'g_two', name: 'Grade 2', position: 0 })
      vi.spyOn(monitorApi, 'deleteGrid').mockResolvedValue({ layout: gridOf([terminalPanel], { id: 'automations', name: 'Grade 1', position: 0 }), layouts: [left] })
      const restored = gridOf([terminalPanel], { id: 'g_back', name: 'Grade 1', position: 0 })
      const create = vi.spyOn(monitorApi, 'createGrid').mockResolvedValue(gridWritten(restored, { ...left, position: 1 }))
      render(<MonitorScreen source="automations" navigate={vi.fn()} />)
      await screen.findByRole('article', { name: 'painel Deploy' })
      fireEvent.click(screen.getByRole('button', { name: 'Excluir a grade “Grade 1”' }))
      await screen.findByText('Grade “Grade 1” excluída.')
      expect(screen.getByRole('article', { name: 'painel Revisar' })).toBeTruthy()
      expect(document.activeElement).toBe(screen.getByRole('tab', { name: /^Grade 2/ }))
      fireEvent.click(screen.getByRole('button', { name: 'Desfazer' }))
      await waitFor(() => expect(screen.getByRole('article', { name: 'painel Deploy' })).toBeTruthy())
      expect(create).toHaveBeenCalledWith(expect.objectContaining({ name: 'Grade 1', panels: [terminalPanel], index: 0 }))
      expect(screen.queryByText('Grade “Grade 1” excluída.')).toBeNull()
    })

    it('a pinned item that left the queue is "Fora da fila", never connected, and "Soltar" clears it', async () => {
      viewport(1440)
      vi.spyOn(monitorApi, 'fetchGrids').mockResolvedValue(gridListOf(gridOf([{ kind: 'terminal', ref: { run_id: 'gone' } }])))
      const unpin = vi.spyOn(monitorApi, 'unpinGrid').mockResolvedValue(gridWritten(gridOf([], { revision: 2 })))
      render(<MonitorScreen source="automations" navigate={vi.fn()} />)
      expect(await screen.findByText(/1 fora da fila/)).toBeTruthy()
      expect(terminalMounts).toEqual([])
      fireEvent.click(screen.getByRole('button', { name: 'Soltar Item fora da fila da grade' }))
      await waitFor(() => expect(unpin).toHaveBeenCalledWith('automations', ['gone']))
    })
  })
})

describe('MonitorScreen, older chats of a project', () => {
  const chat = (id, title, recent) => ({ kind: 'chat', id, title, status: recent ? 'idle' : 'closed', origin: 'manual', agent_kind: 'claude', panel: 'chat', refs: { chat_session_key: id }, started_at: 1, recent })
  const projectGrid = (panels) => gridListOf(gridOf(panels, { id: 'project:P', source: 'project', workspaceKey: 'P' }))
  const open = (width, panels = [], rows = [chat('k1', 'Atual', true), chat('k2', 'Antigo', false)]) => {
    viewport(width)
    monitorApi.fetchActivity.mockResolvedValue({ rows })
    vi.spyOn(monitorApi, 'fetchGrids').mockResolvedValue(projectGrid(panels))
    render(<MonitorScreen source="project" workspaceKey="P" navigate={vi.fn()} />)
  }
  const toggle = () => screen.getByRole('checkbox', { name: 'Mostrar todos os chats' })
  const listed = () => within(screen.getByRole('list', { name: 'Itens da fila' })).getAllByRole('listitem').map((item) => item.dataset.key)

  it.each([['desktop', 1440], ['phone', 390]])('%s: lists them only when asked', async (_name, width) => {
    open(width)
    await screen.findByText('Atual')
    expect(listed()).toEqual(['k1'])
    fireEvent.click(toggle())
    expect(listed().sort()).toEqual(['k1', 'k2'])
    fireEvent.click(toggle())
    expect(listed()).toEqual(['k1'])
  })

  it.each([['desktop', 1440], ['phone', 390]])('%s: a project with only older chats offers to show them', async (_name, width) => {
    open(width, [], [chat('k2', 'Antigo', false)])
    fireEvent.click(await screen.findByRole('button', { name: 'Mostrar todos os chats' }))
    expect(listed()).toEqual(['k2'])
  })

  it('a pinned older chat stays in the queue and in the grid', async () => {
    open(1440, [{ kind: 'chat', ref: { chat_session_key: 'k2' } }])
    await screen.findByRole('article', { name: 'painel Antigo' })
    expect(toggle().checked).toBe(false)
    expect(listed().sort()).toEqual(['k1', 'k2'])
    expect(screen.queryByText('Item fora da fila')).toBeNull()
  })

  it('the automations have no such switch', async () => {
    viewport(1440)
    vi.spyOn(monitorApi, 'fetchGrids').mockResolvedValue(gridListOf(gridOf([])))
    render(<MonitorScreen source="automations" navigate={vi.fn()} />)
    await screen.findByText('Deploy')
    expect(screen.queryByRole('checkbox', { name: 'Mostrar todos os chats' })).toBeNull()
  })
})

describe('MonitorScreen rowFilter (card 413)', () => {
  const rows = [
    { kind: 'chat', id: 'k1', title: 'Manual', status: 'idle', origin: 'manual', refs: { chat_session_key: 'k1' }, started_at: 10 },
    { kind: 'chat', id: 'k2', title: 'Rotina', status: 'idle', origin: 'automation', refs: { chat_session_key: 'k2' }, started_at: 5 },
  ]

  it('drops the rows the filter refuses; without it every row is listed', async () => {
    viewport(1440)
    monitorApi.fetchActivity.mockResolvedValue({ rows })
    vi.spyOn(monitorApi, 'fetchGrids').mockResolvedValue(gridListOf(gridOf([], { id: 'project:Pessoal', source: 'project', workspaceKey: 'Pessoal' })))
    const onlyManual = (row) => row.origin !== 'automation'
    render(<MonitorScreen source="project" workspaceKey="Pessoal" navigate={vi.fn()} rowFilter={onlyManual} />)
    await screen.findByText('Manual')
    expect(screen.queryByText('Rotina')).toBeNull()
    cleanup()
    render(<MonitorScreen source="project" workspaceKey="Pessoal" navigate={vi.fn()} />)
    await screen.findByText('Rotina')
  })

  it('a refused item already pinned to the grid is out of the queue, with no panel of it', async () => {
    viewport(1440)
    monitorApi.fetchActivity.mockResolvedValue({ rows })
    vi.spyOn(monitorApi, 'fetchGrids').mockResolvedValue(gridListOf(gridOf(
      [{ kind: 'chat', ref: { chat_session_key: 'k2' } }], { id: 'project:Pessoal', source: 'project', workspaceKey: 'Pessoal' },
    )))
    const onlyManual = (row) => row.origin !== 'automation'
    render(<MonitorScreen source="project" workspaceKey="Pessoal" navigate={vi.fn()} rowFilter={onlyManual} />)
    expect(await screen.findByRole('button', { name: 'Soltar Item fora da fila da grade' })).toBeTruthy()
    expect(screen.queryByRole('article', { name: 'painel Rotina' })).toBeNull()
    expect(screen.queryByText('Rotina')).toBeNull()
  })
})

describe('MonitorScreen "Automações" filter (card 413)', () => {
  const filters = () => within(screen.getByRole('group', { name: 'Filtrar a fila' }))
    .getAllByRole('button').map((button) => button.textContent)

  it.each([['desktop', 1440], ['phone', 390]])('%s: only the monitor of a project lacks it', async (_name, width) => {
    viewport(width)
    vi.spyOn(monitorApi, 'fetchGrids').mockResolvedValue(gridListOf(gridOf([], { id: 'project:Pessoal', source: 'project', workspaceKey: 'Pessoal' })))
    render(<MonitorScreen source="project" workspaceKey="Pessoal" navigate={vi.fn()} />)
    await screen.findByText('Deploy')
    expect(filters()).toEqual(['Tudo', 'Chats', 'Terminais'])
    cleanup()
    vi.mocked(monitorApi.fetchGrids).mockResolvedValue(gridListOf(gridOf([])))
    render(<MonitorScreen source="automations" navigate={vi.fn()} />)
    await screen.findByText('Deploy')
    expect(filters()).toEqual(['Tudo', 'Automações', 'Chats', 'Terminais'])
  })
})
