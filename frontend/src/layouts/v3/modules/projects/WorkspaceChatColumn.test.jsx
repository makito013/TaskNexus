import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { useState } from 'react'
import { filterSessions, listSessions } from './agentBoard.js'
import { buildChatDirectory } from './chatDirectory.js'
import { DEFAULT_COLUMN_STATE, mergeColumnState } from './columnState.js'
import { buildRegistryIndex } from './registryIndex.js'
import WorkspaceChatColumn from './WorkspaceChatColumn.jsx'

const folder = [{ id: 1, path: 'D:\\x', is_primary: true, position: 0, exists: true }]
const project = (id, key, name) => ({ id, key, name, origin: 'seed', archived: false, primary_locked: false, folders: folder })
const registry = buildRegistryIndex({
  seeded: null,
  workspaces: [
    {
      id: 1, key: 'Pessoal', name: 'Pessoal', origin: 'seed', archived: false,
      projects: [project(1, 'Pessoal/a', 'alfa'), project(2, 'Pessoal/b', 'beta')],
    },
    { id: 2, key: 'Estudos', name: 'Estudos', origin: 'user', archived: false, projects: [project(3, 'Estudos/x', 'xis')] },
  ],
})
const agents = [{ id: 'claude', nome: 'Claude', ia: 'claude' }]
const persisted = {
  'Pessoal/a::claude': { display_name: 'Pix pago', needs_attention: true },
  'Pessoal/b::claude': { display_name: 'Beta antigo', needs_attention: false },
  Pessoal: { display_name: 'Raiz', needs_attention: false },
  'Estudos/x::claude': { display_name: 'Estudo', needs_attention: false },
}

const ROWS_OF_ALL = filterSessions(listSessions({ registry, agents, active: {}, persisted }), {})

function Harness({ initial = {}, extra = {}, onState }) {
  const [state, setState] = useState(mergeColumnState(undefined, initial))
  const directory = buildChatDirectory({ rows: ROWS_OF_ALL, query: state.query, state: state.state })
  return (
    <WorkspaceChatColumn
      workspaceKey="Pessoal"
      workspaceName="Pessoal"
      directory={directory}
      activeKey={null}
      openChat={vi.fn()}
      onNewChat={vi.fn()}
      onBackToAll={vi.fn()}
      state={state}
      onStateChange={(patch) => {
        onState?.(patch)
        setState((current) => mergeColumnState(current, patch))
      }}
      {...extra}
    />
  )
}

afterEach(cleanup)

const column = () => screen.getByRole('navigation', { name: 'Chats de Pessoal' })

describe('WorkspaceChatColumn', () => {
  it('is a navigation landmark named after the workspace, with only the chats of that workspace', () => {
    render(<Harness />)
    const nav = column()
    expect(within(nav).getByText('Pix pago')).toBeTruthy()
    expect(within(nav).getByText('Beta antigo')).toBeTruthy()
    expect(within(nav).getByText('Raiz')).toBeTruthy()
    expect(within(nav).queryByText('Estudo')).toBeNull()
  })

  it('groups by project, with "Sem projeto" after the projects', () => {
    render(<Harness />)
    const toggles = within(column()).getAllByRole('button').filter((button) => button.hasAttribute('aria-expanded'))
    expect(toggles.map((toggle) => toggle.textContent.replace(/[▸▾]/g, '').trim())).toEqual(['alfa', 'beta', 'Sem projeto'])
  })

  it('filters by the search text (accent and case insensitive)', () => {
    const states = []
    render(<Harness onState={(patch) => states.push(patch)} />)
    fireEvent.change(within(column()).getByRole('searchbox', { name: 'Buscar chat' }), { target: { value: 'PIX' } })
    expect(states).toEqual([{ query: 'PIX' }])
    expect(within(column()).getByText('Pix pago')).toBeTruthy()
    expect(within(column()).queryByText('Beta antigo')).toBeNull()
  })

  it('filters by the state chips and says which one is pressed', () => {
    render(<Harness />)
    const waiting = within(column()).getByRole('button', { name: /Esperando você/ })
    expect(within(column()).getByRole('button', { name: /^Todos/ }).getAttribute('aria-pressed')).toBe('true')
    fireEvent.click(waiting)
    expect(waiting.getAttribute('aria-pressed')).toBe('true')
    expect(within(column()).getByText('Pix pago')).toBeTruthy()
    expect(within(column()).queryByText('Beta antigo')).toBeNull()
  })

  it('collapses and expands a project group through its toggle', () => {
    render(<Harness />)
    const toggle = within(column()).getByRole('button', { name: 'alfa' })
    expect(toggle.getAttribute('aria-expanded')).toBe('true')
    fireEvent.click(toggle)
    expect(within(column()).getByRole('button', { name: 'alfa' }).getAttribute('aria-expanded')).toBe('false')
    expect(within(column()).queryByText('Pix pago')).toBeNull()
    fireEvent.click(within(column()).getByRole('button', { name: 'alfa' }))
    expect(within(column()).getByText('Pix pago')).toBeTruthy()
  })

  it('takes the collapsed groups from the state it is given', () => {
    render(<Harness initial={{ collapsed: ['Pessoal/b'] }} />)
    expect(within(column()).getByRole('button', { name: 'beta' }).getAttribute('aria-expanded')).toBe('false')
    expect(within(column()).queryByText('Beta antigo')).toBeNull()
  })

  it('highlights the open chat with aria-current and keeps its group open even when collapsed', () => {
    render(<Harness initial={{ collapsed: ['Pessoal/a'] }} extra={{ activeKey: 'Pessoal/a::claude' }} />)
    const open = within(column()).getByRole('link', { name: /Pix pago/ })
    expect(open.getAttribute('aria-current')).toBe('true')
    expect(within(column()).getByRole('link', { name: /Beta antigo/ }).getAttribute('aria-current')).toBeNull()
    expect(within(column()).getByRole('button', { name: 'alfa' }).getAttribute('aria-expanded')).toBe('true')
  })

  it('opens a chat with a plain click on its row', () => {
    const openChat = vi.fn()
    render(<Harness extra={{ openChat }} />)
    fireEvent.click(within(column()).getByRole('link', { name: /Pix pago/ }))
    expect(openChat).toHaveBeenCalledWith('Pessoal/a::claude')
  })

  it('"← Todos os chats" is a real link to the global list and calls onBackToAll on a plain click', () => {
    const onBackToAll = vi.fn()
    render(<Harness extra={{ onBackToAll }} />)
    const back = within(column()).getByRole('link', { name: /Todos os chats/ })
    expect(back.getAttribute('href')).toBe('/projects/chats')
    fireEvent.click(back)
    expect(onBackToAll).toHaveBeenCalledTimes(1)
  })

  it('"+ Novo chat" asks for a new chat in the workspace, and the "+" of a project for that project', () => {
    const onNewChat = vi.fn()
    render(<Harness extra={{ onNewChat }} />)
    fireEvent.click(within(column()).getByRole('button', { name: 'Novo chat' }))
    expect(onNewChat).toHaveBeenLastCalledWith(null, expect.any(HTMLElement))
    fireEvent.click(within(column()).getByRole('button', { name: 'Novo chat em alfa' }))
    expect(onNewChat).toHaveBeenLastCalledWith('Pessoal/a', expect.any(HTMLElement))
    // "Sem projeto" never gets a "+"
    expect(within(column()).queryByRole('button', { name: 'Novo chat em Sem projeto' })).toBeNull()
  })

  it('offers no new-chat button when the workspace cannot start one', () => {
    render(<Harness extra={{ onNewChat: undefined }} />)
    expect(within(column()).queryByRole('button', { name: /Novo chat/ })).toBeNull()
  })

  it('says so when the filters hide everything, and clears them', () => {
    const states = []
    render(<Harness initial={{ query: 'zzz' }} onState={(patch) => states.push(patch)} />)
    expect(within(column()).getByText('Nenhum chat para esses filtros')).toBeTruthy()
    fireEvent.click(within(column()).getByRole('button', { name: 'Limpar filtros' }))
    expect(states).toEqual([{ query: '', state: 'all' }])
  })

  it('says so when the workspace has no chat at all', () => {
    const empty = buildChatDirectory({ rows: [] })
    render(
      <WorkspaceChatColumn
        workspaceKey="Pessoal" workspaceName="Pessoal" directory={empty} activeKey={null} openChat={vi.fn()}
        onBackToAll={vi.fn()} state={DEFAULT_COLUMN_STATE} onStateChange={vi.fn()}
      />,
    )
    expect(within(column()).getByText('Nenhum chat ainda')).toBeTruthy()
  })

  it('shows a load error, not "Nenhum chat ainda", when the chats could not be read, and retries', () => {
    const onRetry = vi.fn()
    render(
      <WorkspaceChatColumn
        workspaceKey="Pessoal" workspaceName="Pessoal" directory={buildChatDirectory({ rows: [] })} activeKey={null}
        openChat={vi.fn()} onBackToAll={vi.fn()} state={DEFAULT_COLUMN_STATE} onStateChange={vi.fn()}
        loadError onRetry={onRetry}
      />,
    )
    expect(within(column()).getByText('Não consegui ler os chats agora.')).toBeTruthy()
    expect(within(column()).queryByText('Nenhum chat ainda')).toBeNull()
    fireEvent.click(within(column()).getByRole('button', { name: 'Tentar de novo' }))
    expect(onRetry).toHaveBeenCalledTimes(1)
  })

  it('keeps showing the chats it already has when a later read fails', () => {
    render(<Harness extra={{ loadError: true, onRetry: vi.fn() }} />)
    expect(within(column()).getByText('Pix pago')).toBeTruthy()
    expect(within(column()).queryByText('Não consegui ler os chats agora.')).toBeNull()
  })

  it('restores the scroll position it was given, and reports the last one when it unmounts (no state per pixel)', () => {
    const onStateChange = vi.fn()
    const { unmount } = render(
      <Harness initial={{ scrollTop: 123 }} extra={{ onStateChange }} />,
    )
    const scroller = document.querySelector('.v3-wscol__scroll')
    expect(scroller.scrollTop).toBe(123)
    scroller.scrollTop = 200
    fireEvent.scroll(scroller)
    scroller.scrollTop = 250
    fireEvent.scroll(scroller)
    expect(onStateChange).not.toHaveBeenCalled()
    unmount()
    expect(onStateChange).toHaveBeenCalledWith({ scrollTop: 250 })
  })
})
