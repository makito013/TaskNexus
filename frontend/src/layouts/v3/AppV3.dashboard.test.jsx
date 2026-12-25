// The Dashboard through the real shell: only the network is a stub.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { installDialogElementStub } from '../../test/dialogElementStub.js'
import { api } from '../../services/api.js'
import { automationsApi } from '../../services/automationsApi.js'
import { chatApi } from '../../services/chatApi.js'
import { monitorApi } from '../../services/monitorApi.js'
import { workspacesApi } from '../../services/workspacesApi.js'
import { createDashboardServer, installServer, noAnswer, waitingWidget, widget } from './modules/dashboard/dashboardFixtures.js'
import AppV3 from './AppV3.jsx'

installDialogElementStub()

const KEY = 'acme/site::claude::a1'
const asking = {
  session_key: KEY, project_ref: 'acme/site', agent_id: 'claude', display_name: 'Deploy', engine: 'chat', origin: 'v3',
  status: 'idle', live_status: 'idle', pending_permissions: 0, needs_attention: true, attention_kind: 'question',
  model: 'haiku', permission_mode: 'default', last_error: null, updated_at: 100, created_at: '2026-01-01T00:00:00Z',
}

let server
let spies

const startAt = (url) => window.history.replaceState({}, '', url)
const settle = async () => {
  for (let step = 0; step < 4; step += 1) await act(() => vi.advanceTimersByTimeAsync(200))
}
const open = async (url) => {
  startAt(url)
  render(<AppV3 initialTheme="light" />)
  await settle()
}
const press = (node) => act(async () => { node.focus(); fireEvent.click(node) })
const inRail = (name) => within(screen.getByRole('navigation', { name: 'Módulos' })).getByRole('button', { name })
const widgets = () => within(screen.getByRole('main')).queryAllByRole('heading', { level: 2 }).map((node) => node.textContent)

beforeEach(() => {
  vi.useFakeTimers()
  window.localStorage.clear()
  server = createDashboardServer(widget('a'), waitingWidget(), widget('b'))
  spies = installServer(vi, monitorApi, server)
  vi.spyOn(api, 'fetchAgents').mockResolvedValue([{ id: 'claude', nome: 'Claude', ia: 'claude' }])
  vi.spyOn(api, 'fetchPersistedSessions').mockResolvedValue({})
  vi.spyOn(api, 'fetchActiveSessions').mockResolvedValue({})
  vi.spyOn(api, 'fetchNotificationSettings').mockResolvedValue({})
  vi.spyOn(api, 'fetchProjects').mockResolvedValue([])
  vi.spyOn(api, 'fetchGlobalTasks').mockResolvedValue([])
  vi.spyOn(api, 'fetchCards').mockResolvedValue([])
  vi.spyOn(api, 'fetchBoardColumns').mockResolvedValue([])
  vi.spyOn(chatApi, 'listSessions').mockResolvedValue([asking])
  vi.spyOn(chatApi, 'listHiddenSessions').mockResolvedValue([])
  vi.spyOn(chatApi, 'listLiveSessions').mockResolvedValue({})
  vi.spyOn(chatApi, 'health').mockResolvedValue({})
  vi.spyOn(workspacesApi, 'fetchWorkspaces').mockResolvedValue({ seeded: null, workspaces: [] })
  vi.spyOn(automationsApi, 'fetchRuns').mockResolvedValue({ runs: [], next_before: null, summary: { attention: 0, active: 0 } })
})

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.useRealTimers()
  window.localStorage.clear()
  startAt('/')
})

describe('the Dashboard in the v3 shell', () => {
  it('/home opens it, with who is waiting; "/" still opens Tarefas and reads no grid', async () => {
    await open('/')
    expect(window.location.pathname).toBe('/tasks')
    expect(spies.fetchGrids).not.toHaveBeenCalled()
    await press(inRail('Dashboard'))
    await settle()
    expect(window.location.pathname).toBe('/home')
    expect(document.activeElement).toBe(screen.getByRole('heading', { level: 1, name: 'Dashboard' }))
    expect(widgets()).toEqual(['Grade a', 'Esperando você', 'Grade b'])
    expect(screen.getByRole('button', { name: 'Ver Deploy' })).toBeTruthy()
  })

  it('takes a widget out, goes to Tarefas, undoes it there and finds it in the same place', async () => {
    await open('/home')
    await press(screen.getByRole('button', { name: 'Opções de Esperando você' }))
    await press(screen.getByRole('menuitem', { name: 'Tirar do Dashboard' }))
    expect(widgets()).toEqual(['Grade a', 'Grade b'])
    await press(inRail('Tarefas'))
    await settle()
    const reads = spies.fetchGrids.mock.calls.length
    await act(() => vi.advanceTimersByTimeAsync(20000))
    expect(spies.fetchGrids).toHaveBeenCalledTimes(reads)
    await press(screen.getByRole('button', { name: 'Desfazer' }))
    expect(document.activeElement).toBe(screen.getByRole('heading', { level: 1, name: 'Tarefas' }))
    expect(server.rows.map((row) => row.name)).toEqual(['Grade a', 'Esperando você', 'Grade b'])
    await press(inRail('Dashboard'))
    expect(widgets()).toEqual(['Grade a', 'Esperando você', 'Grade b'])
  })

  it('a failure to load reaches the assistant too, whose action tries again', async () => {
    chatApi.listSessions.mockResolvedValue([])
    spies.fetchGrids.mockRejectedValueOnce(noAnswer())
    await open('/home')
    expect(within(screen.getByRole('main')).getByRole('button', { name: 'Tentar de novo' })).toBeTruthy()
    const bubble = screen.getByRole('region', { name: 'Aviso do assistente' })
    expect(within(bubble).getByText('Não consegui carregar o Dashboard.')).toBeTruthy()
    await press(within(bubble).getByRole('button', { name: 'Tentar de novo' }))
    await settle()
    expect(widgets()).toHaveLength(3)
    expect(screen.queryByRole('region', { name: 'Aviso do assistente' })).toBeNull()
  })
})
