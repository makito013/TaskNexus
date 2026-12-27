import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, screen, cleanup } from '@testing-library/react'
import { installDialogElementStub } from '../../../../test/dialogElementStub.js'
import { AutomationsProvider } from './AutomationsContext.jsx'
import RunRow from './RunRow.jsx'
import { automation, run } from './automationsFixtures.js'

installDialogElementStub()
afterEach(() => cleanup())

function setup(item) {
  const data = {
    automations: { automations: [automation()] },
    runs: { cancel: vi.fn(), refetch: vi.fn(), retryNow: vi.fn(), switchAgent: vi.fn(), ack: vi.fn().mockResolvedValue(null), runs: [] },
    go: vi.fn(),
    openRunNow: vi.fn(),
    toast: { push: vi.fn() },
  }
  render(<AutomationsProvider value={data}><ul><RunRow run={item} /></ul></AutomationsProvider>)
}

const skipped = (failureKind, attempts) => run({
  status: 'skipped', failure_kind: failureKind, attempt_count: attempts, started_at: attempts ? 1765300110 : null, ended_at: 1765300200,
})

describe('RunRow with a skipped run', () => {
  it.each(['card_left_column', 'card_gone', 'due_date_changed', 'due_date_removed'])(
    'never says a retried run did not open (%s)',
    (kind) => {
      setup(skipped(kind, 1))
      const text = document.body.textContent
      expect(text).toContain('antes da nova tentativa, e a execução não foi retomada.')
      expect(text).toContain('O que ela já tinha feito não é desfeito.')
      expect(text).not.toContain('antes de a execução abrir')
      expect(text).not.toContain('Nada foi feito')
    },
  )

  it('keeps the first opening text for a run that never tried', () => {
    setup(skipped('card_left_column', 0))
    expect(screen.getByText(/O card saiu da coluna antes de a execução abrir\./)).toBeTruthy()
    expect(screen.getByText('Nada foi feito.')).toBeTruthy()
  })

  it('says the card was done and offers to run again', () => {
    setup(skipped('card_done', 1))
    expect(screen.getByText(/O card foi concluído antes da nova tentativa/)).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Rodar de novo' })).toBeTruthy()
  })
})
