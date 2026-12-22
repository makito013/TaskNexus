// Ending chats from Projetos: "Encerrar" in the "⋯" of a line, and "Limpar conversas" in the "⋯" of a folder. Both confirm in a
// dialog first and go through useChatListActions (the one writer of terminateSession).
import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, screen, fireEvent, waitFor, within, cleanup } from '@testing-library/react'
import { api } from '../../../../services/api.js'
import { chatApi } from '../../../../services/chatApi.js'
import { workspacesApi } from '../../../../services/workspacesApi.js'
import { installDialogElementStub } from '../../../../test/dialogElementStub.js'
import { IslandProvider } from '../../IslandContext.jsx'
import { ProjectsViewProvider } from '../../ProjectsViewContext.jsx'
import { INERT_SESSIONS, ProjectsSessionsContext } from '../../sessions/useProjectsSessions.js'
import ProjectsScreen from './ProjectsScreen.jsx'

installDialogElementStub()
afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

const folder = (id, path) => ({ id, path, is_primary: true, position: 0, exists: true })
const project = (id, key, name) => ({ id, key, name, origin: 'seed', archived: false, primary_locked: true, folders: [folder(id, `D:\\p\\${key}`)] })
const REGISTRY = {
  seeded: null,
  workspaces: [
    { id: 1, key: 'Pessoal', name: 'Pessoal', origin: 'seed', archived: false, projects: [project(1, 'Pessoal/alfa', 'alfa'), project(2, 'Pessoal/beta', 'beta')] },
    { id: 2, key: 'Trabalho', name: 'Trabalho', origin: 'seed', archived: false, projects: [project(3, 'Trabalho/gama', 'gama')] },
  ],
}
const PERSISTED = {
  'Pessoal/alfa::claude::k1': { display_name: 'Pix pago' },
  'Pessoal/alfa::claude::k2': { display_name: 'Boleto' },
  'Pessoal/beta::claude::k3': { display_name: 'Extrato' },
  'Trabalho/gama::claude::k4': { display_name: 'Relatório' },
}

function mount(workspaceKey, hiddenKeys = INERT_SESSIONS.hiddenKeys) {
  vi.spyOn(workspacesApi, 'fetchWorkspaces').mockResolvedValue(REGISTRY)
  vi.spyOn(api, 'fetchAgents').mockResolvedValue([{ id: 'claude', nome: 'Claude', ia: 'claude' }])
  vi.spyOn(api, 'fetchCards').mockResolvedValue([])
  vi.spyOn(api, 'fetchBoardColumns').mockResolvedValue([])
  vi.spyOn(api, 'fetchActiveSessions').mockResolvedValue({})
  vi.spyOn(api, 'fetchPersistedSessions').mockResolvedValue(PERSISTED)
  const terminate = vi.spyOn(chatApi, 'terminateSession').mockResolvedValue({ status: 'terminated' })
  const refresh = vi.fn()
  render(
    <IslandProvider value={() => {}}>
      <ProjectsSessionsContext.Provider value={{ ...INERT_SESSIONS, hiddenKeys, openChat: vi.fn(), goTo: vi.fn(), refresh }}>
        <ProjectsViewProvider>
          <ProjectsScreen workspaceKey={workspaceKey} />
        </ProjectsViewProvider>
      </ProjectsSessionsContext.Provider>
    </IslandProvider>,
  )
  return { terminate, refresh }
}

const ready = () => waitFor(() => expect(screen.getByRole('button', { name: 'Ações do chat Pix pago' })).toBeTruthy())

describe('Projetos: ending chats', () => {
  it('"Encerrar" of a line asks first, then ends that chat only and refreshes the list', async () => {
    const { terminate, refresh } = mount('Pessoal')
    await ready()
    fireEvent.click(screen.getByRole('button', { name: 'Ações do chat Pix pago' }))
    fireEvent.click(screen.getByRole('menuitem', { name: 'Encerrar' }))
    const dialog = screen.getByRole('dialog', { name: 'Encerrar esta conversa?' })
    expect(terminate).not.toHaveBeenCalled()
    fireEvent.click(within(dialog).getByRole('button', { name: 'Encerrar' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(terminate).toHaveBeenCalledTimes(1)
    expect(terminate).toHaveBeenCalledWith('Pessoal/alfa::claude::k1')
    expect(refresh).toHaveBeenCalled()
  })

  it('"Limpar conversas" of a folder ends every chat of that folder, even the ones the search hides, and no other', async () => {
    const { terminate } = mount('Pessoal')
    await ready()
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'Pix' } })
    await waitFor(() => expect(screen.queryByText('Boleto')).toBeNull())
    fireEvent.click(screen.getByRole('button', { name: 'Ações da pasta alfa' }))
    fireEvent.click(screen.getByRole('menuitem', { name: 'Limpar conversas' }))
    const dialog = screen.getByRole('dialog', { name: 'Limpar as conversas de alfa?' })
    expect(within(dialog).getByText(/Encerra 2 chats desta pasta/)).toBeTruthy()
    fireEvent.click(within(dialog).getByRole('button', { name: 'Limpar conversas' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(terminate.mock.calls.map(([key]) => key).sort()).toEqual(['Pessoal/alfa::claude::k1', 'Pessoal/alfa::claude::k2'])
  })

  it('"Limpar conversas" leaves the automation chats of the folder alone (card 413)', async () => {
    const { terminate } = mount('Pessoal', new Set(['Pessoal/alfa::claude::k2']))
    await ready()
    fireEvent.click(screen.getByRole('button', { name: 'Ações da pasta alfa' }))
    fireEvent.click(screen.getByRole('menuitem', { name: 'Limpar conversas' }))
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Limpar conversas' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(terminate.mock.calls.map(([key]) => key)).toEqual(['Pessoal/alfa::claude::k1'])
  })

  it('offers it in "Todos" too, naming the project of the folder', async () => {
    const { terminate } = mount('')
    await ready()
    expect(screen.queryByRole('button', { name: 'Limpar conversas' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Ações da pasta gama (Trabalho)' }))
    fireEvent.click(screen.getByRole('menuitem', { name: 'Limpar conversas' }))
    const dialog = screen.getByRole('dialog', { name: 'Limpar as conversas de gama (Trabalho)?' })
    fireEvent.click(within(dialog).getByRole('button', { name: 'Limpar conversas' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(terminate.mock.calls.map(([key]) => key)).toEqual(['Trabalho/gama::claude::k4'])
  })

  it('cancelling ends nothing', async () => {
    const { terminate } = mount('Pessoal')
    await ready()
    fireEvent.click(screen.getByRole('button', { name: 'Ações da pasta alfa' }))
    fireEvent.click(screen.getByRole('menuitem', { name: 'Limpar conversas' }))
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Cancelar' }))
    expect(terminate).not.toHaveBeenCalled()
  })
})
