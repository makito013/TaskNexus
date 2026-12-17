import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, screen, cleanup } from '@testing-library/react'
import { monitorApi } from '../../../../services/monitorApi.js'
import { gridListOf, gridOf } from '../../../../test/monitorGridFixtures.js'
import { AutomationsProvider } from './AutomationsContext.jsx'
import ActivityTab from './ActivityTab.jsx'
import { waitingRun } from './automationsFixtures.js'

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('ActivityTab joins the runs to the rows of the activity by run id', () => {
  it('shows "tentativa n de m" taken from the run, because the activity row does not carry it', async () => {
    vi.stubGlobal('matchMedia', (query) => ({ matches: query.includes('1280'), addEventListener() {}, removeEventListener() {} }))
    const row = {
      kind: 'run', id: 'run-wait', title: 'Revisar card', status: 'waiting_retry', origin: 'automation', agent_kind: 'claude',
      panel: 'chat', refs: { run_id: 'run-wait', chat_session_key: 'old' }, started_at: 100,
    }
    vi.spyOn(monitorApi, 'fetchActivity').mockResolvedValue({ rows: [row, { ...row, id: 'other', title: 'Outra', status: 'running' }] })
    vi.spyOn(monitorApi, 'fetchGrids').mockResolvedValue(gridListOf(gridOf([])))
    const data = {
      automations: { automations: [] },
      runs: { runs: [waitingRun()], status: 'ready', ack: vi.fn(), retryNow: vi.fn(), switchAgent: vi.fn(), cancel: vi.fn() },
      go: vi.fn(), toast: { push: vi.fn() },
    }
    render(<AutomationsProvider value={data}><ActivityTab /></AutomationsProvider>)
    expect(await screen.findByText(/tentativa 2 de 3/)).toBeTruthy()
    expect(screen.getAllByText(/tentativa \d de \d/)).toHaveLength(1)
  })
})
