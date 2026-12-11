import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, screen, fireEvent, cleanup, waitFor } from '@testing-library/react'
import { installDialogElementStub } from '../../../../test/dialogElementStub.js'
import { AutomationsProvider } from './AutomationsContext.jsx'
import RunRow from './RunRow.jsx'
import { automation, run } from './automationsFixtures.js'

installDialogElementStub()
afterEach(() => cleanup())

function setup(item, { cancel = vi.fn().mockResolvedValue({}) } = {}) {
  const data = {
    automations: { automations: [automation()] },
    runs: { cancel, refetch: vi.fn() },
    go: vi.fn(),
    openRunNow: vi.fn(),
    toast: { push: vi.fn() },
  }
  render(<AutomationsProvider value={data}><ul><RunRow run={item} /></ul></AutomationsProvider>)
  return data
}

describe('RunRow', () => {
  it('cancels a queued run directly', async () => {
    const data = setup(run({ status: 'queued' }))
    fireEvent.click(screen.getByRole('button', { name: 'Cancelar' }))
    await waitFor(() => expect(data.runs.cancel).toHaveBeenCalledWith('run-1'))
    expect(document.querySelector('dialog')).toBeNull()
  })

  it('asks for confirmation before it cancels a running run', async () => {
    const data = setup(run({ status: 'running', started_at: 1765300110 }))
    fireEvent.click(screen.getByRole('button', { name: 'Cancelar' }))
    expect(data.runs.cancel).not.toHaveBeenCalled()
    expect(screen.getByText('Cancelar esta execução?')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Cancelar execução' }))
    await waitFor(() => expect(data.runs.cancel).toHaveBeenCalledWith('run-1'))
  })

  it('offers no cancel for an ended run', () => {
    setup(run({ status: 'succeeded', ended_at: 1765300200 }))
    expect(screen.queryByRole('button', { name: 'Cancelar' })).toBeNull()
  })

  it('opens the list of what was denied for a run that ended with warnings', () => {
    setup(run({ status: 'succeeded_with_warnings', attempts: [{ permission_denials: ['Bash'] }] }))
    expect(screen.getByRole('list', { name: 'O que foi negado' }).textContent).toContain('Bash')
  })

  it('writes the reason of a failed run and links to edit the automation', () => {
    const data = setup(run({ status: 'failed', failure_kind: 'command_not_found', automation_snapshot: { command: '/missing 1' } }))
    expect(screen.getByText(/O comando \/missing não existe/)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Editar a automação' }))
    expect(data.go).toHaveBeenCalledWith('/automations/7')
  })

  it('opens the monitor with the run marked in the activity queue (phase F)', () => {
    const data = setup(run())
    fireEvent.click(screen.getByRole('button', { name: 'Abrir no monitor' }))
    expect(data.go).toHaveBeenCalledWith('/automations/activity?run=run-1')
  })

  it('runs a failed card run again with its card', () => {
    const data = setup(run({ status: 'failed', failure_kind: 'timeout' }))
    fireEvent.click(screen.getByRole('button', { name: 'Rodar de novo' }))
    expect(data.openRunNow).toHaveBeenCalledWith(expect.objectContaining({ id: 7 }), { cardId: 132, card: { id: 132, title: 'Corrigir login' } })
  })
})
