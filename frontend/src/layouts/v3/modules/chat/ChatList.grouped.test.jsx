import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, screen, fireEvent, cleanup, within } from '@testing-library/react'
import ChatList from './ChatList.jsx'

afterEach(() => cleanup())

const NOW = Date.now() / 1000
const row = (project, suffix, extra = {}) => ({
  session_key: `${project}::claude::${suffix}`,
  project_ref: project,
  agent_id: 'claude',
  display_name: `Chat ${suffix}`,
  engine: 'chat',
  origin: 'v3',
  status: 'idle',
  live_status: null,
  pending_permissions: 0,
  needs_attention: false,
  last_error: null,
  updated_at: NOW - 300,
  ...extra,
})

const A1 = row('Pessoal/a', 'a1')
const A2 = row('Pessoal/a', 'a2', { updated_at: NOW - 900, live_status: 'running' })
const B1 = row('Pessoal/b', 'b1')
const GROUPS = [
  { id: 'Pessoal/a', title: 'alfa', kind: 'project', workspaceLabel: null, chats: [A1, A2] },
  { id: 'Pessoal/b', title: 'beta', kind: 'project', workspaceLabel: null, chats: [B1] },
]

function makeActions(overrides = {}) {
  return {
    busyKey: null,
    renameError: null,
    endError: null,
    renameChat: vi.fn(async () => true),
    endChat: vi.fn(async () => true),
    clearRenameError: vi.fn(),
    ...overrides,
  }
}

function setup(props = {}) {
  const handlers = {
    onOpen: vi.fn(), onNewChat: vi.fn(), onEnd: vi.fn(), onRetry: vi.fn(), onToggleGroup: vi.fn(), onClearFilters: vi.fn(),
    onOpenTerminal: vi.fn(), onOpenChat: vi.fn(),
  }
  const actions = props.actions ?? makeActions()
  const view = render(
    <ChatList chats={[A1, A2, B1]} groups={GROUPS} collapsed={[]} loaded available {...handlers} {...props} actions={actions} />,
  )
  return { ...handlers, actions, ...view }
}

describe('ChatList with groups', () => {
  it('draws one folding header per project and the rows of each under it', () => {
    setup()
    const alfa = screen.getByRole('button', { name: /alfa/ })
    expect(alfa.getAttribute('aria-expanded')).toBe('true')
    expect(screen.getByRole('button', { name: /beta/ })).toBeTruthy()
    expect(screen.getAllByRole('link').map((link) => link.textContent)).toEqual([
      expect.stringContaining('Chat a2'), expect.stringContaining('Chat a1'), expect.stringContaining('Chat b1'),
    ])
  })

  it('orders the rows inside a group like the flat list does (running before saved)', () => {
    setup()
    const links = within(screen.getByRole('button', { name: /alfa/ }).closest('li')).getAllByRole('link')
    expect(links[0].textContent).toContain('Chat a2')
  })

  it('opens another chat in one click (CA20)', () => {
    const { onOpen } = setup()
    fireEvent.click(screen.getByRole('link', { name: /Chat b1/ }))
    expect(onOpen).toHaveBeenCalledWith(B1.session_key)
  })

  it('marks the open chat with aria-current and keeps its group open even when it is folded', () => {
    setup({ activeKey: A1.session_key, collapsed: ['Pessoal/a', 'Pessoal/b'] })
    expect(screen.getByRole('link', { name: /Chat a1/ }).getAttribute('aria-current')).toBe('true')
    expect(screen.getByRole('button', { name: /alfa/ }).getAttribute('aria-expanded')).toBe('true')
    expect(screen.getByRole('button', { name: /beta/ }).getAttribute('aria-expanded')).toBe('false')
    expect(screen.queryByRole('link', { name: /Chat b1/ })).toBeNull()
  })

  it('folds and unfolds a group through the callback with its id (the state is the screen\'s)', () => {
    const { onToggleGroup } = setup({ collapsed: ['Pessoal/b'] })
    fireEvent.click(screen.getByRole('button', { name: /beta/ }))
    expect(onToggleGroup).toHaveBeenCalledWith('Pessoal/b')
  })

  it('names the list after what it holds', () => {
    setup({ listLabel: 'Chats do workspace' })
    expect(screen.getByRole('navigation', { name: 'Chats do workspace' })).toBeTruthy()
  })

  it('shows the workspace name once above its first group, only when the groups carry one', () => {
    const groups = [
      { ...GROUPS[0], workspaceLabel: 'Pessoal' },
      { ...GROUPS[1], workspaceLabel: 'Pessoal' },
      { id: 'Estudos/x', title: 'xis', kind: 'project', workspaceLabel: 'Estudos', chats: [row('Estudos/x', 'x1')] },
    ]
    setup({ groups, chats: groups.flatMap((group) => group.chats) })
    expect(screen.getAllByText('Pessoal')).toHaveLength(1)
    expect(screen.getAllByText('Estudos')).toHaveLength(1)
  })

  it('renders the toolbar slot between the head and the rows', () => {
    setup({ toolbar: <div data-testid="bar" /> })
    expect(screen.getByTestId('bar')).toBeTruthy()
  })

  it('keeps the row actions: rename inline, end, and the engine switch', () => {
    const { actions, onEnd, onOpenTerminal } = setup()
    fireEvent.click(screen.getByRole('button', { name: 'Ações do chat Chat b1' }))
    fireEvent.click(screen.getByRole('menuitem', { name: 'Abrir no terminal' }))
    expect(onOpenTerminal).toHaveBeenCalledWith(B1)

    fireEvent.click(screen.getByRole('button', { name: 'Ações do chat Chat b1' }))
    fireEvent.click(screen.getByRole('menuitem', { name: 'Renomear' }))
    const field = screen.getByRole('textbox', { name: 'Novo nome do chat Chat b1' })
    fireEvent.change(field, { target: { value: 'Novo nome' } })
    fireEvent.keyDown(field, { key: 'Enter' })
    expect(actions.renameChat).toHaveBeenCalledWith(B1.session_key, 'Novo nome')

    fireEvent.click(screen.getByRole('button', { name: 'Ações do chat Chat a1' }))
    fireEvent.click(screen.getByRole('menuitem', { name: 'Encerrar' }))
    expect(onEnd).toHaveBeenCalledWith(A1)
  })

  it('says "no chat for these filters" with a way out when a filter hides everything', () => {
    const { onClearFilters } = setup({ groups: [], chats: [], filtering: true })
    expect(screen.getByText('Nenhum chat para esses filtros.')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Limpar filtros' }))
    expect(onClearFilters).toHaveBeenCalled()
  })

  it('with nothing to list and no filter, offers the new chat', () => {
    const { onNewChat } = setup({ groups: [], chats: [], emptyText: 'Nenhum chat neste workspace ainda.' })
    expect(screen.getByText('Nenhum chat neste workspace ainda.')).toBeTruthy()
    fireEvent.click(screen.getAllByRole('button', { name: /Novo chat/ }).at(-1))
    expect(onNewChat).toHaveBeenCalled()
  })

  it('with the live state unavailable, a filter that empties the list says "no chat for these filters", not a total failure', () => {
    const { onClearFilters, onRetry } = setup({ chats: [], groups: [], available: false, filtering: true })
    expect(screen.getByText('Nenhum chat para esses filtros.')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Tentar de novo' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Limpar filtros' }))
    expect(onClearFilters).toHaveBeenCalled()
    expect(onRetry).not.toHaveBeenCalled()
  })

  it('a click on the header of the open chat\'s group asks for no fold (it would have no visible effect)', () => {
    const { onToggleGroup } = setup({ activeKey: A1.session_key })
    fireEvent.click(screen.getByRole('button', { name: /alfa/ }))
    expect(onToggleGroup).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: /beta/ }))
    expect(onToggleGroup).toHaveBeenCalledWith('Pessoal/b')
  })

  it('says there is no other chat for the filters when only the open chat is left', () => {
    const { onClearFilters } = setup({ groups: [GROUPS[0]], chats: [A1], activeKey: A1.session_key, filtering: true, othersEmpty: true })
    expect(screen.getByRole('link', { name: /Chat a1/ }).getAttribute('aria-current')).toBe('true')
    expect(screen.getByText('Nenhum outro chat para esses filtros.')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Limpar filtros' }))
    expect(onClearFilters).toHaveBeenCalled()
  })

  it('keeps the loading skeleton and the total failure of the flat list', () => {
    setup({ loaded: false })
    expect(screen.getByRole('status').textContent).toBe('Carregando chats…')
    cleanup()
    const { onRetry } = setup({ chats: [], groups: [], available: false })
    fireEvent.click(screen.getByRole('button', { name: 'Tentar de novo' }))
    expect(onRetry).toHaveBeenCalled()
  })
})

describe('ChatList without groups', () => {
  it('is the flat list of before: no group header, "Chats do projeto"', () => {
    render(<ChatList chats={[A1, B1]} loaded available actions={makeActions()} onOpen={vi.fn()} onNewChat={vi.fn()} onEnd={vi.fn()} onRetry={vi.fn()} />)
    expect(screen.getByRole('navigation', { name: 'Chats do projeto' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: /alfa/ })).toBeNull()
    expect(screen.getAllByRole('link')).toHaveLength(2)
  })
})
