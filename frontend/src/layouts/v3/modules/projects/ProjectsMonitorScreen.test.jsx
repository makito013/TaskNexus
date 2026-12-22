import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, cleanup, waitFor } from '@testing-library/react'
import { monitorApi } from '../../../../services/monitorApi.js'
import { workspacesApi } from '../../../../services/workspacesApi.js'
import { INERT_SESSIONS, ProjectsSessionsContext } from '../../sessions/useProjectsSessions.js'
import ProjectsMonitorScreen from './ProjectsMonitorScreen.jsx'

vi.mock('../monitor/MonitorScreen.jsx', () => ({
  default: ({ source, workspaceKey, projectName, rowFilter }) => (
    <div data-testid="monitor" data-source={source} data-key={workspaceKey} data-project-name={projectName?.('Pessoal/tn-sandbox') ?? 'none'}>
      {ACTIVITY.filter(rowFilter).map((row) => row.id).join(',')}
    </div>
  ),
}))

// What the monitor reads for the source "project": chats and terminal processes.
const ACTIVITY = vi.hoisted(() => [
  { kind: 'chat', id: 'manual', origin: 'manual', refs: { chat_session_key: 'manual' } },
  { kind: 'chat', id: 'auto', origin: 'automation', refs: { chat_session_key: 'auto' } },
  { kind: 'chat', id: 'returned', origin: 'manual', refs: { chat_session_key: 'returned', run_id: 'run-1' } },
  { kind: 'process', id: 'p-hidden', origin: 'manual', refs: { pty_session_key: 'hidden' } },
])

const REGISTRY = {
  seeded: null,
  workspaces: [{
    id: 1, key: 'Pessoal', name: 'Pessoal', origin: 'seed', archived: false,
    projects: [{
      id: 1, key: 'Pessoal/tn-sandbox', name: 'tn-sandbox', origin: 'seed', archived: false, primary_locked: true,
      folders: [{ id: 1, path: 'D:\\projetos\\Pessoal\\tn-sandbox', is_primary: true, position: 0, exists: true }],
    }],
  }],
}

beforeEach(() => {
  vi.spyOn(workspacesApi, 'fetchWorkspaces').mockResolvedValue(REGISTRY)
  vi.spyOn(monitorApi, 'fetchActivity').mockResolvedValue({ rows: [] })
})
afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

describe('ProjectsMonitorScreen (the "Monitor de chats" of a project, phase F)', () => {
  it('shows the monitor of the project of the address, with the source "project"', async () => {
    render(<ProjectsMonitorScreen workspaceKey="Pessoal" navigate={vi.fn()} />)
    expect(screen.getByRole('heading', { level: 1, name: 'Monitor de chats' })).toBeTruthy()
    const monitor = screen.getByTestId('monitor')
    expect(monitor.dataset.source).toBe('project')
    expect(monitor.dataset.key).toBe('Pessoal')
    expect(await screen.findByText('Pessoal', { selector: 'p' })).toBeTruthy()
    expect(document.title).toBe('Monitor de chats · TaskNexus')
  })

  it('hands the monitor the resolver of project names of the registry (CA1.8, F1 review)', async () => {
    render(<ProjectsMonitorScreen workspaceKey="Pessoal" navigate={vi.fn()} />)

    const monitor = screen.getByTestId('monitor')
    await waitFor(() => expect(monitor.dataset.projectName).toBe('tn-sandbox'))
  })

  it('with no project chosen, asks for one and opens no monitor', () => {
    render(<ProjectsMonitorScreen workspaceKey="" navigate={vi.fn()} />)
    expect(screen.getByRole('heading', { name: 'Escolha um Projeto' })).toBeTruthy()
    expect(screen.queryByTestId('monitor')).toBeNull()
  })

  it('a project that is not in the registry is "não encontrado"', async () => {
    render(<ProjectsMonitorScreen workspaceKey="Sumiu" navigate={vi.fn()} />)
    expect(await screen.findByRole('heading', { name: 'Projeto não encontrado' })).toBeTruthy()
    expect(screen.queryByTestId('monitor')).toBeNull()
  })
})

describe('ProjectsMonitorScreen without automation chats (card 413)', () => {
  it('hands the monitor a filter that keeps only the manual chats and terminals', () => {
    render(
      <ProjectsSessionsContext.Provider value={{ ...INERT_SESSIONS, hiddenKeys: new Set(['hidden']) }}>
        <ProjectsMonitorScreen workspaceKey="Pessoal" navigate={vi.fn()} />
      </ProjectsSessionsContext.Provider>,
    )
    expect(screen.getByTestId('monitor').textContent).toBe('manual')
  })
})
