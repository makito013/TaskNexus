import { describe, it, expect, afterEach } from 'vitest'
import { render, screen, cleanup } from '@testing-library/react'
import LiveGrid from './LiveGrid.jsx'
import { ProjectNameProvider } from './projectNameContext.js'

afterEach(cleanup)

// Lot 3.5 (CA1.8): the reasons of a run name the card's project by the registry, down to the two blocks that print it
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
const panels = [{ kind: 'chat', ref: { run_id: 'r-failed' } }, { kind: 'chat', ref: { run_id: 'r-wait' } }]
const renderGrid = (projectName) => render(
  <ProjectNameProvider value={projectName}>
    <LiveGrid gridId="g" name="Grade" panels={panels} rowsByKey={new Map([FAILED, WAITING].map((row) => [row.id, row]))} panelsPerRow={2} gate={{ isOpen: () => true }} />
  </ProjectNameProvider>,
)

describe('the project name reaches the reasons of the panels', () => {
  it.each([
    ['the name of the registry', () => 'TaskNexus Core', 'TaskNexus Core'],
    ['the key, without a resolver', null, 'Pessoal/tn-core'],
  ])('%s', (_label, projectName, expected) => {
    renderGrid(projectName)
    expect(screen.getByText((text, node) => node.tagName === 'SPAN' && text.startsWith(`· O codex ainda não confia na pasta “${expected}”`))).toBeTruthy()
    expect(screen.getByText((text) => text.startsWith(`Última falha: O codex ainda não confia na pasta “${expected}”`))).toBeTruthy()
  })
})
