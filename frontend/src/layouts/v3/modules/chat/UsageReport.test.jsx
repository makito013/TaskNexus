import { describe, it, expect, afterEach, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { installDialogElementStub } from '../../../../test/dialogElementStub.js'
import { parseUsageReport } from '../../../../utils/usageText.js'
import UsageRow, { UsageAutoOpenContext } from './UsageReport.jsx'
import SystemRow from './bubbles/SystemRow.jsx'

installDialogElementStub()
afterEach(cleanup)

const TEXT = [
  'You are currently using your subscription to power your Claude Code usage',
  '',
  'Current session: 100% used · resets Dec 4, 2:10am (America/Sao_Paulo)',
  'Current week (all models): 38% used · resets Dec 7, 3am (America/Sao_Paulo)',
  '',
  "What's contributing to your usage?",
  'Approximate · sessions on this machine only · shares overlap',
  '',
  'Last 24h · 1897 requests · 44 sessions',
  '  66%  Start fresh when you switch tasks · run /clear',
  '  Top plugins: superpowers 9%',
  '',
  'breakdown · opus: 100% · haiku: 0% · cache hit: 95%',
].join('\n')
const item = (seq = 10) => ({
  id: `n:${seq}`, kind: 'usage', seq, ts: Date.UTC(2026, 11, 4, 1, 0), report: parseUsageReport(TEXT), text: TEXT,
})

describe('UsageRow', () => {
  it('sums the limits up in the thread, translated', () => {
    render(<SystemRow item={item()} />)

    const row = screen.getByRole('group', { name: 'Uso do plano' })
    expect(row.textContent).toContain('Sessão atual 100% · Semana (todos os modelos) 38%')
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('opens the details in a dialog: a bar per limit, the periods and the breakdown', () => {
    render(<UsageRow item={item()} />)
    fireEvent.click(screen.getByRole('button', { name: 'Ver detalhes' }))

    const dialog = screen.getByRole('dialog', { name: 'Uso do plano' })
    const session = within(dialog).getByRole('progressbar', { name: 'Sessão atual' })
    expect(session.getAttribute('aria-valuenow')).toBe('100')
    expect(session.className).toContain('v3-usage-bar--danger')
    expect(within(dialog).getByRole('progressbar', { name: 'Semana (todos os modelos)' }).getAttribute('aria-valuenow')).toBe('38')
    expect(dialog.textContent).toMatch(/Reinici(a|ou) /)
    expect(within(dialog).getByRole('heading', { name: /Últimas 24h/ })).toBeTruthy()
    expect(dialog.textContent).toContain('Start fresh when you switch tasks')
    expect(dialog.textContent).toContain('opus: 100% · haiku: 0% · cache hit: 95%')

    fireEvent.click(within(dialog).getAllByRole('button', { name: 'Fechar' }).at(-1))
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('says "Reinicia" for a reset still ahead and "Reiniciou" for one that already happened', () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    try {
      // 2026-12-04 12:00 UTC: the session reset (02:10 in São Paulo = 05:10 UTC) passed, the week's (Dec 7) did not.
      vi.setSystemTime(Date.UTC(2026, 11, 4, 12, 0))
      render(<UsageRow item={item()} />)
      fireEvent.click(screen.getByRole('button', { name: 'Ver detalhes' }))

      const limits = within(screen.getByRole('dialog', { name: 'Uso do plano' })).getAllByRole('listitem')
      expect(limits[0].textContent).toContain('Reiniciou')
      expect(limits[1].textContent).toContain('Reinicia ')
    } finally {
      vi.useRealTimers()
    }
  })

  it('opens by itself for an answer that arrives after /usage was sent here, once', () => {
    const consume = vi.fn()
    render(
      <UsageAutoOpenContext.Provider value={{ afterSeq: 9, consume }}>
        <UsageRow item={item(10)} />
      </UsageAutoOpenContext.Provider>,
    )

    expect(screen.getByRole('dialog', { name: 'Uso do plano' })).toBeTruthy()
    expect(consume).toHaveBeenCalledTimes(1)
  })

  it('stays closed for an answer of the history (before the send, or with no /usage sent)', () => {
    render(
      <UsageAutoOpenContext.Provider value={{ afterSeq: 12, consume: vi.fn() }}>
        <UsageRow item={item(10)} />
      </UsageAutoOpenContext.Provider>,
    )
    expect(screen.queryByRole('dialog')).toBeNull()
    cleanup()

    render(
      <UsageAutoOpenContext.Provider value={{ afterSeq: null, consume: vi.fn() }}>
        <UsageRow item={item(10)} />
      </UsageAutoOpenContext.Provider>,
    )
    expect(screen.queryByRole('dialog')).toBeNull()
  })
})

describe('SystemRow: usage limit divider', () => {
  it('reads "Limite de uso atingido."', () => {
    render(<SystemRow item={{ id: 'd:1', kind: 'divider', variant: 'usage_limit' }} />)

    expect(screen.getByRole('separator', { name: 'Limite de uso atingido.' })).toBeTruthy()
  })
})
