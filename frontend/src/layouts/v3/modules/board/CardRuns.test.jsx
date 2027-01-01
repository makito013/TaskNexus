import { describe, it, expect, vi, afterEach } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import CardRuns from './CardRuns.jsx'
import { reasonText, rowWarningText } from '../automations/runReasons.js'

const run = (id, extra = {}) => ({
  id, automation_id: 7, automation_name: `Automação ${id}`, trigger_source: 'card_event', status: 'succeeded',
  main_outcome: null, on_finish_state: null, failure_kind: null, failure_detail: null, warnings: [], attempt_count: 1,
  queued_at: 1765300000, started_at: 1765300010, ended_at: 1765300070, ...extra,
})
const deferred = () => {
  let resolve
  let reject
  const promise = new Promise((ok, no) => { resolve = ok; reject = no })
  return { promise, resolve, reject }
}
const section = () => screen.getByRole('region', { name: 'Runs' })

afterEach(() => cleanup())

describe('CardRuns: loading', () => {
  it('says it is loading, then lists the runs it got', async () => {
    const answer = deferred()
    render(<CardRuns onLoad={() => answer.promise} />)
    expect(within(section()).getByRole('status').textContent).toBe('Carregando as execuções…')

    answer.resolve({ runs: [run('a'), run('b')], total: 2 })

    await waitFor(() => expect(within(section()).getAllByRole('listitem')).toHaveLength(2))
    expect(within(section()).queryByRole('status')).toBeNull()
  })

  it('tells an empty history', async () => {
    render(<CardRuns onLoad={() => Promise.resolve({ runs: [], total: 0 })} />)
    await waitFor(() => expect(within(section()).getByText('Nenhuma automação rodou neste card.')).toBeTruthy())
  })

  it('tells a failure and tries again on request', async () => {
    const onLoad = vi.fn()
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValueOnce({ runs: [run('a')], total: 1 })
    render(<CardRuns onLoad={onLoad} />)

    await waitFor(() => expect(within(section()).getByRole('alert').textContent).toBe('Não consegui carregar as execuções.'))
    fireEvent.click(within(section()).getByRole('button', { name: 'Tentar de novo' }))

    await waitFor(() => expect(within(section()).getAllByRole('listitem')).toHaveLength(1))
    expect(onLoad).toHaveBeenCalledTimes(2)
  })
})

describe('CardRuns: a run', () => {
  it('shows the state, the trigger, the error and the warnings with the texts of the automations', async () => {
    render(<CardRuns onLoad={() => Promise.resolve({
      runs: [
        run('failed', { status: 'failed', failure_kind: 'timeout', trigger_source: 'schedule', attempt_count: 3 }),
        run('warned', { status: 'succeeded_with_warnings', warnings: ['tools_denied', 'tools_denied'], trigger_source: 'manual' }),
      ],
      total: 2,
    })} />)
    await waitFor(() => expect(within(section()).getAllByRole('listitem')).toHaveLength(2))
    const [failed, warned] = within(section()).getAllByRole('listitem')

    expect(failed.textContent).toContain('Falhou')
    expect(failed.textContent).toContain('Horário')
    expect(failed.textContent).toContain('3 tentativas')
    expect(failed.textContent).toContain(`Erro: ${reasonText('timeout')}`)
    expect(warned.textContent).toContain('Concluída com avisos')
    expect(warned.textContent).toContain('Rodar agora')
    expect(warned.textContent).toContain(`Avisos: ${rowWarningText('tools_denied').short}`)
    expect(warned.textContent.match(/ações negadas/g)).toHaveLength(1)
  })

  it('counts the tries the server says were spent, not the waits for the usage limit', async () => {
    render(<CardRuns onLoad={() => Promise.resolve({
      runs: [run('one', { attempt_count: 3, tries_used: 1 }), run('two', { attempt_count: 3, tries_used: 2 })],
      total: 2,
    })} />)
    await waitFor(() => expect(within(section()).getAllByRole('listitem')).toHaveLength(2))
    const [one, two] = within(section()).getAllByRole('listitem')

    expect(one.textContent).not.toContain('tentativas')
    expect(two.textContent).toContain('2 tentativas')
  })

  it('tells the outcome of the final step and of the main work when they differ from the state', async () => {
    render(<CardRuns onLoad={() => Promise.resolve({
      runs: [run('a', { status: 'failed', main_outcome: 'succeeded', on_finish_state: 'failed' })], total: 1,
    })} />)
    const item = await waitFor(() => within(section()).getByRole('listitem'))
    expect(item.textContent).toContain('Trabalho principal: concluída')
    expect(item.textContent).toContain('Ao finalizar: falhou')
  })

  it('offers no way to reopen the chat of a run', async () => {
    render(<CardRuns onLoad={() => Promise.resolve({ runs: [run('a')], total: 1 })} />)
    await waitFor(() => expect(within(section()).getAllByRole('listitem')).toHaveLength(1))
    expect(within(section()).queryByRole('link')).toBeNull()
    expect(within(section()).queryByRole('button')).toBeNull()
  })
})

describe('CardRuns: the footer', () => {
  it('says how many there are when only the most recent ones came', async () => {
    const runs = Array.from({ length: 20 }, (_, index) => run(`r${index}`))
    render(<CardRuns onLoad={() => Promise.resolve({ runs, total: 34 })} />)
    await waitFor(() => expect(within(section()).getByText('Mostrando as 20 mais recentes de 34.')).toBeTruthy())
  })

  it('says nothing when every run is listed', async () => {
    render(<CardRuns onLoad={() => Promise.resolve({ runs: [run('a')], total: 1 })} />)
    await waitFor(() => expect(within(section()).getAllByRole('listitem')).toHaveLength(1))
    expect(within(section()).queryByText(/mais recentes de/)).toBeNull()
  })
})

describe('CardRuns: a skipped run', () => {
  const only = async (extra) => {
    render(<CardRuns onLoad={() => Promise.resolve({ runs: [run('a', { status: 'skipped', ...extra })], total: 1 })} />)
    return waitFor(() => within(section()).getByRole('listitem'))
  }

  it('shows the state and why, without calling it an error', async () => {
    const item = await only({ failure_kind: 'card_left_column', attempt_count: 1 })

    expect(item.textContent).toContain('Pulada')
    expect(item.textContent).toContain(`Motivo: ${reasonText('card_left_column', { attemptCount: 1 })}`)
    expect(item.textContent).not.toContain('Erro:')
    expect(item.textContent).not.toContain('antes de a execução abrir')
    expect(item.textContent).not.toContain('vezes')
  })

  it('tells how many times a grouped skip happened', async () => {
    const item = await only({ failure_kind: 'chain_rate_limited', attempt_count: 0, started_at: null, repeat_count: 2 })

    expect(item.textContent).toContain('3 vezes')
  })
})
