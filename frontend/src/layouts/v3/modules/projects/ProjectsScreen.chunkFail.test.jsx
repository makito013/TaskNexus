// A lazy chunk that fails to load (offline, a deploy replaced the files) affects only its own tab:
// the Chats tab still works. The same case for the Board lives in modules/board/BoardScreen.test.jsx.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { fireEvent, render, screen } from '@testing-library/react'
import { api } from '../../../../services/api.js'
import { workspacesApi } from '../../../../services/workspacesApi.js'
import { IslandProvider } from '../../IslandContext.jsx'
import ProjectsScreen from './ProjectsScreen.jsx'

vi.mock('../artifacts/ArtifactsTab.jsx', () => {
  throw new Error('Failed to fetch dynamically imported module')
})

const REGISTRY = {
  seeded: null,
  workspaces: [{ id: 1, key: 'Pessoal', name: 'Pessoal', origin: 'seed', archived: false, projects: [] }],
}

beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation(() => {})
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  vi.spyOn(workspacesApi, 'fetchWorkspaces').mockResolvedValue(REGISTRY)
  vi.spyOn(api, 'fetchAgents').mockResolvedValue([])
  vi.spyOn(api, 'fetchActiveSessions').mockResolvedValue({})
  vi.spyOn(api, 'fetchPersistedSessions').mockResolvedValue({})
})
afterEach(() => vi.restoreAllMocks())

describe('Projetos: a failed chunk is per tab', () => {
  it('Artefatos failing says "Não carregou." and the Chats tab does not', async () => {
    render(<IslandProvider value={() => {}}><ProjectsScreen /></IslandProvider>)
    fireEvent.click(await screen.findByRole('tab', { name: 'Artefatos' }))
    expect((await screen.findByRole('alert')).textContent).toContain('Não carregou.')
    fireEvent.click(screen.getByRole('tab', { name: 'Chats' }))
    expect(screen.queryByText('Não carregou.')).toBeNull()
  })
})
