// QA edge cases for "Todos os chats": typing quirks, Back after a chip, clearing filters, 120-char cap.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { api } from '../../../../services/api.js'
import { workspacesApi } from '../../../../services/workspacesApi.js'
import { useRoute } from '../../../../hooks/useRoute.js'
import { IslandProvider } from '../../IslandContext.jsx'
import { ProjectsViewProvider } from '../../ProjectsViewContext.jsx'
import { INERT_SESSIONS, ProjectsSessionsContext } from '../../sessions/useProjectsSessions.js'
import AllChatsScreen from './AllChatsScreen.jsx'

const folder = [{ id: 1, path: 'D:\\x', is_primary: true, position: 0, exists: true }]
const REGISTRY = {
  seeded: null,
  workspaces: [
    { id: 1, key: 'Pessoal', name: 'Pessoal', origin: 'seed', archived: false, projects: [
      { id: 1, key: 'Pessoal/a', name: 'alfa', origin: 'seed', archived: false, primary_locked: false, folders: folder },
    ] },
  ],
}
const PERSISTED = {
  'Pessoal/a::claude': { display_name: 'Pix pago', needs_attention: true },
  'Pessoal/a::claude::2': { display_name: 'Rotina', needs_attention: false },
}

function Harness() {
  const [, navigate, replace, search] = useRoute()
  return <AllChatsScreen search={search} navigate={navigate} replace={replace} />
}

async function renderScreen(url = '/projects/chats') {
  window.history.replaceState({}, '', url)
  vi.spyOn(workspacesApi, 'fetchWorkspaces').mockResolvedValue(REGISTRY)
  vi.spyOn(api, 'fetchAgents').mockResolvedValue([{ id: 'claude', nome: 'Claude', ia: 'claude' }])
  vi.spyOn(api, 'fetchCards').mockResolvedValue([])
  vi.spyOn(api, 'fetchBoardColumns').mockResolvedValue([])
  vi.spyOn(api, 'fetchActiveSessions').mockResolvedValue({})
  vi.spyOn(api, 'fetchPersistedSessions').mockResolvedValue(PERSISTED)
  render(
    <IslandProvider value={() => {}}>
      <ProjectsSessionsContext.Provider value={{ ...INERT_SESSIONS, goTo: vi.fn(), openChat: vi.fn() }}>
        <ProjectsViewProvider>
          <Harness />
        </ProjectsViewProvider>
      </ProjectsSessionsContext.Provider>
    </IslandProvider>,
  )
  await waitFor(() => expect(screen.queryByText('Carregando projetos…')).toBeNull())
}

const rowTitles = () => [...document.querySelectorAll('.v3-ws-chat__title b')].map((node) => node.textContent)
const searchbox = () => screen.getByRole('searchbox', { name: 'Buscar chat' })
const address = () => window.location.pathname + window.location.search

beforeEach(() => { window.localStorage.clear() })
afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  window.history.replaceState({}, '', '/')
})

describe('AllChatsScreen edge cases (QA)', () => {
  it('keeps a trailing space in the box while the address holds the trimmed text', async () => {
    await renderScreen()
    fireEvent.change(searchbox(), { target: { value: 'pix ' } })
    expect(searchbox().value).toBe('pix ')
    expect(address()).toBe('/projects/chats?q=pix')
  })

  it('round-trips reserved characters typed in the box through the address', async () => {
    await renderScreen()
    fireEvent.change(searchbox(), { target: { value: 'a&b=c%' } })
    expect(new URLSearchParams(window.location.search).get('q')).toBe('a&b=c%')
    expect(searchbox().value).toBe('a&b=c%')
  })

  it('caps the address at 120 characters for a longer search', async () => {
    await renderScreen()
    fireEvent.change(searchbox(), { target: { value: 'x'.repeat(150) } })
    expect(new URLSearchParams(window.location.search).get('q')).toHaveLength(120)
  })

  it('does not add a history entry while typing', async () => {
    await renderScreen()
    const before = window.history.length
    for (const value of ['p', 'pi', 'pix']) fireEvent.change(searchbox(), { target: { value } })
    expect(window.history.length).toBe(before)
  })

  it('restores the previous chip with the browser Back button (history.back, no reload)', async () => {
    await renderScreen()
    fireEvent.click(screen.getByRole('button', { name: /Esperando você/ }))
    expect(address()).toBe('/projects/chats?state=needs_you')
    expect(rowTitles()).toEqual(['Pix pago'])
    await act(async () => {
      window.history.back()
      await new Promise((resolve) => setTimeout(resolve, 50))
    })
    expect(address()).toBe('/projects/chats')
    expect(rowTitles()).toHaveLength(2)
    expect(screen.getByRole('button', { name: /Todos/ }).getAttribute('aria-pressed')).toBe('true')
  })

  it('syncs the box when Back changes only the search text', async () => {
    await renderScreen('/projects/chats?q=pix')
    fireEvent.click(screen.getByRole('button', { name: 'Salvas' }))
    await act(async () => {
      window.history.back()
      await new Promise((resolve) => setTimeout(resolve, 50))
    })
    expect(searchbox().value).toBe('pix')
  })

  it('clears every filter from the empty state and shows the list again', async () => {
    await renderScreen('/projects/chats?q=zzzz&state=running')
    expect(rowTitles()).toEqual([])
    fireEvent.click(screen.getByRole('button', { name: /Limpar filtros/ }))
    expect(address()).toBe('/projects/chats')
    expect(rowTitles()).toHaveLength(2)
    expect(searchbox().value).toBe('')
  })

  it('keeps the pressed chip in sync with the address for each Ativas / Salvas choice', async () => {
    await renderScreen()
    fireEvent.click(screen.getByRole('button', { name: 'Ativas' }))
    expect(address()).toBe('/projects/chats?live=active')
    expect(screen.getByRole('button', { name: 'Ativas' }).getAttribute('aria-pressed')).toBe('true')
    expect(rowTitles()).toEqual([])
    fireEvent.click(screen.getByRole('button', { name: 'Salvas' }))
    expect(address()).toBe('/projects/chats?live=saved')
    expect(rowTitles()).toHaveLength(2)
  })

  it('keeps the search text when a chip is chosen', async () => {
    await renderScreen('/projects/chats?q=pix')
    fireEvent.click(screen.getByRole('button', { name: 'Salvas' }))
    expect(address()).toBe('/projects/chats?q=pix&live=saved')
  })
})
