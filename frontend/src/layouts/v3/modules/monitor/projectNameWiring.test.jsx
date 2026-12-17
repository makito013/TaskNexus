import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest'
import { render, screen, cleanup } from '@testing-library/react'
import { monitorApi } from '../../../../services/monitorApi.js'
import { gridListOf, gridOf } from '../../../../test/monitorGridFixtures.js'
import { AutomationsProvider } from '../automations/AutomationsContext.jsx'
import ActivityTab from '../automations/ActivityTab.jsx'
import { automation } from '../automations/automationsFixtures.js'
import MonitorScreen from './MonitorScreen.jsx'
import { resetMonitorPrefsMemoryForTests } from './monitorPrefs.js'

// Lot 3.5 (CA1.8, F1 review): the reasons of a run name the card's project by the registry, never by a path or the raw key.
// The hosts hand `projectName` to the monitor; these tests follow it from each host down to the two blocks that print it
// (`ResultStrip` of an ended run and `WaitingBlock` of a run that waits).

const FAILED = {
  kind: 'run', id: 'r-failed', title: 'Sem pasta', status: 'failed', origin: 'automation', agent_kind: 'claude', panel: 'chat',
  refs: { run_id: 'r-failed' }, started_at: 10, ended_at: 20, project_ref: 'Pessoal/tn-core', failure_kind: 'codex_project_not_trusted',
}
const WAITING = {
  kind: 'run', id: 'r-wait', title: 'Esperando', status: 'waiting_retry', origin: 'automation', agent_kind: 'claude', panel: 'chat',
  refs: { run_id: 'r-wait', chat_session_key: 'old' }, started_at: 5, ended_at: null, attempt_count: 1, retry_max: 2, next_attempt_at: 1765303000,
  project_ref: 'Pessoal/tn-core', failure_kind: 'codex_project_not_trusted',
}
const NAMES = { 'Pessoal/tn-core': 'TaskNexus Core' }
const projectName = (key) => NAMES[key] ?? null

beforeEach(() => {
  window.localStorage.clear()
  resetMonitorPrefsMemoryForTests()
  vi.stubGlobal('matchMedia', (query) => ({ matches: query.includes('1280'), addEventListener() {}, removeEventListener() {} }))
  vi.spyOn(monitorApi, 'fetchActivity').mockResolvedValue({ rows: [FAILED, WAITING] })
  vi.spyOn(monitorApi, 'fetchGrids').mockResolvedValue(gridListOf(gridOf([
    { kind: 'chat', ref: { run_id: 'r-failed' } }, { kind: 'chat', ref: { run_id: 'r-wait' } },
  ])))
})
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

async function expectNamedProject() {
  // ResultStrip: the reason of the failed run; WaitingBlock: "Última falha" of the waiting run.
  expect(await screen.findByText(/^· O codex ainda não confia na pasta do projeto “TaskNexus Core”/, { selector: 'span' })).toBeTruthy()
  expect(await screen.findByText(/Última falha: O codex ainda não confia na pasta do projeto “TaskNexus Core”/)).toBeTruthy()
  expect(screen.queryByText(/Pessoal\/tn-core/)).toBeNull()
}

describe('the project name reaches the reasons of the monitor', () => {
  it('MonitorScreen hands projectName to the result strip and to the waiting block', async () => {
    render(<MonitorScreen source="automations" navigate={vi.fn()} projectName={projectName} />)

    await expectNamedProject()
  })

  it('MonitorScreen without a resolver falls back to the key of the project', async () => {
    render(<MonitorScreen source="project" workspaceKey="Pessoal" navigate={vi.fn()} />)

    expect(await screen.findByText(/^· O codex ainda não confia na pasta do projeto “Pessoal\/tn-core”/, { selector: 'span' })).toBeTruthy()
    expect(await screen.findByText(/Última falha: O codex ainda não confia na pasta do projeto “Pessoal\/tn-core”/)).toBeTruthy()
  })

  it('ActivityTab takes projectName from the automations data and gives it to the monitor', async () => {
    const data = {
      automations: { automations: [automation()] },
      runs: { runs: [], status: 'ready', ack: vi.fn(), retryNow: vi.fn(), switchAgent: vi.fn(), cancel: vi.fn() },
      go: vi.fn(), toast: { push: vi.fn() }, projectName,
    }
    render(<AutomationsProvider value={data}><ActivityTab /></AutomationsProvider>)

    await expectNamedProject()
  })
})
