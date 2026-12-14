import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest'
import { render, screen, fireEvent, cleanup, within, act, waitFor } from '@testing-library/react'
import { AutomationsProvider } from './AutomationsContext.jsx'
import RunsTab from './RunsTab.jsx'
import { automation, eventAutomation, run, waitingRun } from './automationsFixtures.js'
import { automationsApi } from '../../../../services/automationsApi.js'

vi.mock('../../../../services/automationsApi.js', () => ({ automationsApi: { fetchRuns: vi.fn() } }))
vi.mock('../../../../services/api.js', () => ({ api: { fetchBoardColumns: vi.fn().mockResolvedValue([{ slug: 'review', label: 'Review' }]) } }))

afterEach(() => cleanup())
beforeEach(() => {
  vi.clearAllMocks()
  automationsApi.fetchRuns.mockResolvedValue({ runs: [], next_before: null })
})

function setup(runList, { search = '', automations = [automation(), eventAutomation()] } = {}) {
  const data = {
    automations: { automations },
    runs: {
      status: 'ready', runs: runList, error: null, hasMore: false, loadingMore: false, refetch: vi.fn(), loadMore: vi.fn(),
      cancel: vi.fn(), retryNow: vi.fn(), switchAgent: vi.fn(), ack: vi.fn(),
    },
    go: vi.fn(), openRunNow: vi.fn(), toast: { push: vi.fn() },
  }
  const view = render(<AutomationsProvider value={data}><RunsTab search={search} /></AutomationsProvider>)
  const again = (next, nextSearch = search) => view.rerender(
    <AutomationsProvider value={{ ...data, runs: { ...data.runs, runs: next } }}><RunsTab search={nextSearch} /></AutomationsProvider>,
  )
  return { data, again }
}

const names = () => screen.getAllByRole('listitem').filter((item) => item.classList.contains('v3-auto-run')).map((item) => item.getAttribute('data-run-id'))

describe('RunsTab (phase 2)', () => {
  it('filters the waiting and the skipped ones by asking the server, with their own empty text', async () => {
    automationsApi.fetchRuns.mockImplementation(async ({ status }) => ({
      runs: status === 'waiting_retry' ? [waitingRun({ id: 'w' })] : [run({ id: 's', status: 'skipped', failure_kind: 'queue_full' })],
      next_before: null,
    }))
    setup([run({ id: 'a', status: 'running' })])
    fireEvent.change(screen.getByLabelText('Mostrar'), { target: { value: 'waiting' } })
    await waitFor(() => expect(names()).toEqual(['w']))
    expect(automationsApi.fetchRuns).toHaveBeenCalledWith(expect.objectContaining({ status: 'waiting_retry' }))
    fireEvent.change(screen.getByLabelText('Mostrar'), { target: { value: 'skipped' } })
    await waitFor(() => expect(names()).toEqual(['s']))
    expect(automationsApi.fetchRuns).toHaveBeenCalledWith(expect.objectContaining({ status: 'skipped' }))
    cleanup()
    automationsApi.fetchRuns.mockResolvedValue({ runs: [], next_before: null })
    setup([run({ id: 'a', status: 'running' })])
    fireEvent.change(screen.getByLabelText('Mostrar'), { target: { value: 'waiting' } })
    expect(await screen.findByText('Nenhuma execução em espera.')).toBeTruthy()
    fireEvent.change(screen.getByLabelText('Mostrar'), { target: { value: 'skipped' } })
    expect(await screen.findByText('Nenhuma execução pulada.')).toBeTruthy()
  })

  it('filters by automation', () => {
    setup([run({ id: 'a', automation_id: 7 }), run({ id: 'b', automation_id: 9, automation_name: 'Outra' })])
    fireEvent.change(screen.getByLabelText('Automação'), { target: { value: '9' } })
    expect(names()).toEqual(['b'])
  })

  it('opens already filtered by the address of the chip "N em espera"', async () => {
    automationsApi.fetchRuns.mockResolvedValue({ runs: [waitingRun({ id: 'w', automation_id: 9 })], next_before: null })
    setup([run({ id: 'a', automation_id: 7 }), waitingRun({ id: 'w', automation_id: 9 })], { search: '?automation=9&status=waiting_retry' })
    expect(screen.getByLabelText('Mostrar').value).toBe('waiting')
    expect(screen.getByLabelText('Automação').value).toBe('9')
    await waitFor(() => expect(names()).toEqual(['w']))
  })

  it('summarises the fires of each automation of an event with numbers only', () => {
    setup(
      [run({ id: 's1', automation_id: 9, status: 'skipped', failure_kind: 'chain_rate_limited', repeat_count: 2 })],
      { automations: [automation(), eventAutomation({ fire_count: 12, dedup_discarded_count: 7, last_fired_at: Date.now() / 1000 - 7200 })] },
    )
    const summary = screen.getByText('Disparos automáticos').closest('details')
    const line = within(summary).getByRole('listitem')
    expect(line.textContent).toMatch(/Revisar ao entrar em Review · 12 disparos · último há 2 h · 7 eventos descartados · 3 puladas/)
    expect(summary.open).toBe(false)
  })

  it('says no automation fires by itself yet', () => {
    setup([run()], { automations: [automation()] })
    expect(screen.getByText('Nenhuma automação dispara sozinha ainda.')).toBeTruthy()
  })

  it('keeps the two fixed notes at the foot', () => {
    setup([run()])
    expect(screen.getByText('Mudanças de card feitas com o servidor desligado não disparam depois.')).toBeTruthy()
    expect(screen.getByText(/Execuções em espera usam o comando como estava quando dispararam/)).toBeTruthy()
  })

  it('row keeps place while focused', () => {
    const { again } = setup([run({ id: 'a', status: 'queued', queued_at: 5 }), waitingRun({ id: 'w', queued_at: 1 })])
    expect(names()).toEqual(['a', 'w'])
    const details = within(document.querySelector('[data-run-id="a"]')).getByRole('button', { name: 'Detalhes' })
    details.focus()
    // the waiting run becomes queued with a later date: by the rule it would jump above 'a', but not under the focus
    again([run({ id: 'a', status: 'queued', queued_at: 5 }), run({ id: 'w', status: 'queued', queued_at: 9 })])
    expect(names()).toEqual(['a', 'w'])
    fireEvent.blur(details, { relatedTarget: document.body })
    expect(names()).toEqual(['w', 'a'])
  })

  it('lets the order go as soon as the control that held the focus is gone', () => {
    const { again } = setup([run({ id: 'a', status: 'queued', queued_at: 5 }), waitingRun({ id: 'w', queued_at: 1 })])
    screen.getByRole('button', { name: /Retentar agora/ }).focus()
    // "Retentar agora" is only there while the run waits: the row changes group and the focus is lost with the button
    again([run({ id: 'a', status: 'queued', queued_at: 5 }), run({ id: 'w', status: 'queued', queued_at: 9 })])
    expect(names()).toEqual(['w', 'a'])
  })

  it('announces a run entering the wait once, in the one status region, and not the ones already waiting', () => {
    vi.useFakeTimers({ now: new Date(1765302400 * 1000) })
    const { again } = setup([run({ id: 'r', status: 'running' }), waitingRun({ id: 'already' })])
    const region = () => screen.getAllByRole('status').find((node) => node.classList.contains('v3-auto-sr-only'))
    expect(region().textContent).toBe('')
    again([waitingRun({ id: 'r' }), waitingRun({ id: 'already' })])
    act(() => { vi.advanceTimersByTime(10) })
    expect(region().textContent).toMatch(/A execução de Revisar card \(card #132\) entrou em espera\. Nova tentativa às \d{2}:\d{2}\./)
    vi.useRealTimers()
  })

  it('announces a run that is born skipped (a new id between two polls), and not an old one that just appeared', () => {
    vi.useFakeTimers({ now: new Date(1765302400 * 1000) })
    const { again } = setup([run({ id: 'r', status: 'running' })])
    const region = () => screen.getAllByRole('status').find((node) => node.classList.contains('v3-auto-sr-only'))
    again([run({ id: 'r', status: 'running' }), run({ id: 'old', status: 'skipped', failure_kind: 'queue_full', queued_at: 1765000000 })])
    act(() => { vi.advanceTimersByTime(10) })
    expect(region().textContent).toBe('')
    again([run({ id: 'r', status: 'running' }), run({ id: 'new', status: 'skipped', failure_kind: 'queue_full', queued_at: 1765302390 })])
    act(() => { vi.advanceTimersByTime(10) })
    expect(region().textContent).toMatch(/foi pulada:/)
    vi.useRealTimers()
  })

  it('announces a skipped run with its reason', () => {
    vi.useFakeTimers({ now: new Date(1765302400 * 1000) })
    const { again } = setup([run({ id: 'r', status: 'queued' })])
    again([run({ id: 'r', status: 'skipped', failure_kind: 'chain_rate_limited' })])
    act(() => { vi.advanceTimersByTime(10) })
    const region = screen.getAllByRole('status').find((node) => node.classList.contains('v3-auto-sr-only'))
    expect(region.textContent).toMatch(/foi pulada: limite de 3 disparos por hora/)
    vi.useRealTimers()
  })
})
