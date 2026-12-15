import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import ResultStrip from './ResultStrip.jsx'
import { ProjectNameProvider } from './projectNameContext.js'

afterEach(() => cleanup())

const runRow = (extra = {}) => ({ kind: 'run', id: 'run-1', panel: 'chat', status: 'succeeded_with_warnings', warnings: [], ...extra })

describe('ResultStrip (lot 3.5, F2)', () => {
  it('shows "Ver o que foi negado" only with tools_denied in warnings', () => {
    render(<ResultStrip row={runRow({ warnings: [{ code: 'tools_denied', tools: ['Bash'] }] })} onSeeDenied={vi.fn()} />)
    expect(screen.getByRole('button', { name: 'Ver o que foi negado' })).toBeTruthy()
    cleanup()

    render(<ResultStrip row={runRow({ warnings: [{ code: 'move_skipped' }] })} onSeeDenied={vi.fn()} />)
    expect(screen.queryByRole('button', { name: 'Ver o que foi negado' })).toBeNull()
  })

  it('labels slash_command_unknown without the denied action', () => {
    const row = runRow({ warning: 'slash_command_unknown', warnings: [{ code: 'slash_command_unknown', command: 'nao-existe', step: 'main' }] })
    render(<ResultStrip row={row} onSeeDenied={vi.fn()} />)

    expect(screen.getByText(/O comando \/nao-existe não foi encontrado\. O agente recebeu o texto como está\. Confira no chat se ele entendeu\./)).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Ver o que foi negado' })).toBeNull()
  })

  it('names the project of a failed run by the registry, never by its key (CA1.8)', () => {
    const row = runRow({ status: 'failed', failure_kind: 'codex_project_not_trusted', project_ref: 'cliente/site', panel: 'terminal' })
    render(
      <ProjectNameProvider value={(key) => (key === 'cliente/site' ? 'Site do cliente' : null)}>
        <ResultStrip row={row} />
      </ProjectNameProvider>,
    )

    expect(screen.getByText(/Site do cliente/)).toBeTruthy()
    expect(screen.queryByText(/cliente\/site/)).toBeNull()
  })

  it('falls back to the key without a resolver', () => {
    render(<ResultStrip row={runRow({ status: 'failed', failure_kind: 'codex_project_not_trusted', project_ref: 'cliente/site' })} />)

    expect(screen.getByText(/cliente\/site/)).toBeTruthy()
  })
})
