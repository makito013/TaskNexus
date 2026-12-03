import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { filterSessions, listSessions } from './agentBoard.js'
import { buildChatDirectory } from './chatDirectory.js'
import ChatDirectory from './ChatDirectory.jsx'
import { buildRegistryIndex } from './registryIndex.js'

const folder = [{ id: 1, path: 'D:\\x', is_primary: true, position: 0, exists: true }]
const project = (id, key, name) => ({ id, key, name, origin: 'seed', archived: false, primary_locked: false, folders: folder })
const registry = buildRegistryIndex({
  seeded: null,
  workspaces: [
    { id: 1, key: 'Pessoal', name: 'Pessoal', origin: 'seed', archived: false, projects: [project(1, 'Pessoal/a', 'alfa')] },
    { id: 2, key: 'Estudos', name: 'Estudos', origin: 'user', archived: false, projects: [project(2, 'Estudos/x', 'xis')] },
  ],
})
const agents = [{ id: 'claude', nome: 'Claude', ia: 'claude' }]
const persisted = {
  'Pessoal/a::claude': { display_name: 'Pix pago', needs_attention: true },
  Pessoal: { display_name: 'Raiz', needs_attention: false },
  'Estudos/x::claude': { display_name: 'Estudo', needs_attention: false },
  'NewCo/y::claude': { display_name: 'Fora', needs_attention: false },
}

function directoryOf(filters = {}) {
  const rows = filterSessions(listSessions({ registry, agents, active: {}, persisted }), {})
  return buildChatDirectory({ rows, ...filters })
}

function renderDirectory(props = {}) {
  const handlers = { onToggleCollapsed: vi.fn(), onClearFilters: vi.fn(), openChat: vi.fn() }
  const utils = render(
    <ChatDirectory directory={directoryOf()} collapsed={new Set()} {...handlers} {...props} />,
  )
  return { ...utils, ...handlers }
}

afterEach(cleanup)

describe('ChatDirectory', () => {
  it('renders one section per workspace, with the groups and the chats inside', () => {
    renderDirectory()
    const pessoal = screen.getByRole('region', { name: /Pessoal/ })
    expect(within(pessoal).getByRole('heading', { level: 3, name: /alfa/ })).toBeTruthy()
    expect(within(pessoal).getByRole('link', { name: /Pix pago/ }).getAttribute('href')).toBe('/projects/chat/Pessoal%2Fa%3A%3Aclaude')
  })

  it('has "Sem workspace" as the last section and "Sem projeto" without any "+"', () => {
    renderDirectory()
    const sections = [...document.querySelectorAll('.v3-allchats__workspace')]
    const last = sections[sections.length - 1]
    expect(within(last).getByRole('heading', { level: 2 }).textContent).toContain('Sem workspace')
    expect(screen.getByRole('heading', { level: 3, name: /Sem projeto/ })).toBeTruthy()
    expect(screen.queryByRole('button', { name: /Novo chat/ })).toBeNull()
  })

  it('shows how many wait in the workspace heading', () => {
    renderDirectory()
    expect(within(screen.getByRole('region', { name: /Pessoal/ })).getByText('1 esperando você')).toBeTruthy()
  })

  it('collapses a group through a toggle button, and the state comes from props', () => {
    const { onToggleCollapsed, rerender } = renderDirectory()
    const toggle = screen.getByRole('button', { name: /alfa/ })
    expect(toggle.getAttribute('aria-expanded')).toBe('true')
    fireEvent.click(toggle)
    expect(onToggleCollapsed).toHaveBeenCalledWith('Pessoal/a')

    rerender(<ChatDirectory directory={directoryOf()} collapsed={new Set(['Pessoal/a'])} onToggleCollapsed={onToggleCollapsed} onClearFilters={vi.fn()} openChat={vi.fn()} />)
    expect(screen.getByRole('button', { name: /alfa/ }).getAttribute('aria-expanded')).toBe('false')
    expect(screen.queryByRole('link', { name: /Pix pago/ })).toBeNull()
    expect(screen.getByRole('link', { name: /Estudo/ })).toBeTruthy()
  })

  it('opens a chat with openChat on a plain click', () => {
    const { openChat } = renderDirectory()
    fireEvent.click(screen.getByRole('link', { name: /Estudo/ }), { button: 0 })
    expect(openChat).toHaveBeenCalledWith('Estudos/x::claude')
  })

  it('says there is no chat when the registry has none', () => {
    renderDirectory({ directory: buildChatDirectory({ rows: [] }) })
    expect(screen.getByText('Nenhum chat ainda')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Limpar filtros' })).toBeNull()
  })

  it('says no chat matches the filters and offers to clear them', () => {
    const { onClearFilters } = renderDirectory({ directory: directoryOf({ query: 'nada disso' }) })
    expect(screen.getByText('Nenhum resultado para os filtros')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Limpar filtros' }))
    expect(onClearFilters).toHaveBeenCalled()
  })
})
