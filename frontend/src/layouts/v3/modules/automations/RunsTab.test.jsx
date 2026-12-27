import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest'
import { render, screen, fireEvent, cleanup, within, act, waitFor } from '@testing-library/react'
import { AutomationsProvider } from './AutomationsContext.jsx'
import RunsTab from './RunsTab.jsx'
import { automation, eventAutomation, run, waitingRun } from './automationsFixtures.js'
import { viewOf } from './runStates.js'
import { automationsApi } from '../../../../services/automationsApi.js'

vi.mock('../../../../services/automationsApi.js', () => ({ automationsApi: { fetchRuns: vi.fn(), fetchRun: vi.fn() } }))
vi.mock('../../../../services/api.js', () => ({ api: { fetchBoardColumns: vi.fn().mockResolvedValue([{ slug: 'review', label: 'Review' }]) } }))

// The server of these tests: the runs it has, and the tab and the automation each read asks for.
let stored = []
const PAGE_CURSOR = { next_before: null, next_before_id: null }
const listOf = ({ view, automationId }) => stored.filter((item) => viewOf(item) === view && (!automationId || String(item.automation_id) === String(automationId)))
const countsOf = () => ({ attention: stored.filter((item) => viewOf(item) === 'attention').length, attention_capped: false, active: stored.filter((item) => viewOf(item) === 'active').length })
const change = (id, fields) => {
  stored = stored.map((item) => (item.id === id ? { ...item, ...fields } : item))
  return stored.find((item) => item.id === id)
}

afterEach(() => {
  cleanup()
  vi.useRealTimers()
})
beforeEach(() => {
  vi.clearAllMocks()
  stored = []
  automationsApi.fetchRuns.mockImplementation(async (query) => ({ runs: listOf(query), ...PAGE_CURSOR }))
  automationsApi.fetchRun.mockImplementation(async (id) => {
    const found = stored.find((item) => item.id === id)
    if (!found) throw Object.assign(new Error('gone'), { status: 404 })
    return found
  })
})

function setup(runList, { search = '', automations = [automation(), eventAutomation()], summary, ...props } = {}) {
  stored = runList
  const data = {
    automations: { automations },
    runs: {
      status: 'ready', runs: runList, summary: summary ?? countsOf(), error: null, refetch: vi.fn(),
      cancel: vi.fn(async () => ({})), retryNow: vi.fn(async () => ({})), switchAgent: vi.fn(async () => ({})), ack: vi.fn(async () => null),
      triage: vi.fn(async (id, outcome) => ({ run: change(id, { triage: outcome, triaged_at: 1765300900 }), summary: Promise.resolve(countsOf()) })),
      untriage: vi.fn(async (id) => ({ run: change(id, { triage: null, triaged_at: null }), summary: Promise.resolve(countsOf()) })),
    },
    go: vi.fn(), openRunNow: vi.fn(), toast: { push: vi.fn() },
  }
  const tree = (runs, nextSearch) => (
    <AutomationsProvider value={{ ...data, runs: { ...data.runs, runs } }}><RunsTab search={nextSearch} {...props} /></AutomationsProvider>
  )
  const view = render(tree(runList, search))
  const again = (next, nextSearch = search) => view.rerender(tree(next, nextSearch))
  return { data, again }
}

const names = () => screen.queryAllByRole('listitem').filter((item) => item.classList.contains('v3-auto-run')).map((item) => item.getAttribute('data-run-id'))
const rowOf = (id) => document.querySelector(`[data-run-id="${id}"]`)
const checked = () => screen.getAllByRole('radio').find((radio) => radio.getAttribute('aria-checked') === 'true')?.textContent.replace(/\d+\+?$/, '')
const choose = (name) => fireEvent.click(screen.getByRole('radio', { name }))
const listShows = (...expected) => waitFor(() => expect(names()).toEqual(expected))
const spoken = () => screen.getAllByRole('status').find((node) => node.classList.contains('v3-auto-sr-only') && node.tagName === 'P').textContent
const button = (id, name) => within(rowOf(id)).getByRole('button', { name })

const warned = (id, extra = {}) => run({ id, status: 'succeeded_with_warnings', ended_at: 1765300500, ...extra })
const failed = (id, extra = {}) => run({ id, status: 'failed', failure_kind: 'timeout', ended_at: 1765300500, ...extra })
const oneOfEach = () => [
  run({ id: 'now', status: 'running' }), warned('warn'), failed('fail'), run({ id: 'ok', status: 'succeeded', ended_at: 1765300500 }),
  run({ id: 'notice', status: 'failed', failure_kind: 'timeout', ended_at: 1765300500, attention_at: 1765300600 }),
]

describe('RunsTab: the four tabs', () => {
  it('opens on what runs now, and each tab shows only its own', async () => {
    setup(oneOfEach())
    expect(checked()).toBe('Em andamento')
    expect(screen.queryByLabelText('Mostrar')).toBeNull()
    await listShows('now')
    choose(/^Pedem atenção/)
    await listShows('warn', 'notice')
    choose(/^Erros/)
    await listShows('fail')
    choose(/^Concluídas/)
    await listShows('ok')
  })

  it.each([
    ['?view=attention', 'Pedem atenção'], ['?view=errors', 'Erros'], ['?view=done', 'Concluídas'], ['?view=bogus', 'Em andamento'],
    ['?status=waiting_retry', 'Em andamento'], ['?status=skipped', 'Concluídas'], ['?status=failed', 'Erros'], ['?status=interrupted', 'Erros'],
    ['?status=succeeded_with_warnings', 'Pedem atenção'], ['?view=done&status=failed', 'Concluídas'],
  ])('the address %s opens %s', async (search, label) => {
    setup(oneOfEach(), { search })
    expect(checked()).toBe(label)
    await waitFor(() => expect(names().length).toBeGreaterThan(0))
  })

  it('opens already filtered by the address of the chip "N em espera"', async () => {
    setup([run({ id: 'a', status: 'running', automation_id: 7 }), waitingRun({ id: 'w', automation_id: 9 })], { search: '?automation=9&status=waiting_retry' })
    expect(checked()).toBe('Em andamento')
    expect(screen.getByLabelText('Automação').value).toBe('9')
    await listShows('w')
    expect(automationsApi.fetchRuns).toHaveBeenCalledWith({ view: 'active', automationId: '9', limit: 200 })
  })

  it('keeps the filter by automation from tab to tab, and takes "status" and "run" out of the address', async () => {
    const replace = vi.fn()
    setup(oneOfEach(), { search: '?automation=7&status=waiting_retry&run=now', replace })
    choose(/^Erros/)
    expect(replace).toHaveBeenCalledWith('/automations/runs?automation=7&view=errors')
    fireEvent.change(screen.getByLabelText('Automação'), { target: { value: '' } })
    expect(replace).toHaveBeenLastCalledWith('/automations/runs?view=active')
    await waitFor(() => expect(automationsApi.fetchRuns).toHaveBeenCalled())
  })

  it('filters by automation on the server and by text on what is loaded', async () => {
    setup([run({ id: 'a', status: 'running' }), run({ id: 'b', status: 'running', automation_id: 9, automation_name: 'Outra' })])
    await listShows('a', 'b')
    fireEvent.change(screen.getByLabelText('Buscar'), { target: { value: 'outra' } })
    expect(names()).toEqual(['b'])
    fireEvent.change(screen.getByLabelText('Buscar'), { target: { value: '' } })
    fireEvent.change(screen.getByLabelText('Automação'), { target: { value: '9' } })
    await listShows('b')
    expect(automationsApi.fetchRuns).toHaveBeenLastCalledWith({ view: 'active', automationId: '9', limit: 200 })
  })

  it('choosing a tab leaves the focus on the radio', async () => {
    setup(oneOfEach())
    const radio = screen.getByRole('radio', { name: /^Erros/ })
    radio.focus()
    fireEvent.click(radio)
    await listShows('fail')
    expect(document.activeElement).toBe(radio)
  })

  it('a run that ends leaves "Em andamento" by itself', async () => {
    vi.useFakeTimers()
    setup(oneOfEach())
    await act(async () => {})
    expect(names()).toEqual(['now'])
    change('now', { status: 'succeeded' })
    await act(async () => { await vi.advanceTimersByTimeAsync(3000) })
    expect(names()).toEqual([])
    expect(screen.getByText('Nada rodando agora.')).toBeTruthy()
  })

  it('an action of a row reads the list again at once', async () => {
    const { data } = setup([run({ id: 'q', status: 'queued' })])
    await listShows('q')
    data.runs.cancel.mockImplementation(async (id) => { change(id, { status: 'cancelled' }) })
    fireEvent.click(button('q', 'Cancelar'))
    await listShows()
  })

  it('names the parent of a chained run that only the tab has loaded', async () => {
    const child = run({ id: 'child', status: 'succeeded', trigger_source: 'card_event', chain_depth: 1, parent_run_id: 'parent' })
    const { again } = setup([child, run({ id: 'parent', status: 'succeeded', automation_name: 'Triagem' })], { search: '?view=done' })
    await listShows('child', 'parent')
    again([run({ id: 'newer', status: 'running' })])
    expect(within(rowOf('child')).getByText(/Disparada pela execução de Triagem/)).toBeTruthy()
  })

  it('tells the screen which failures were shown, only with the whole list on screen', async () => {
    const onErrorsSeen = vi.fn()
    setup([failed('a', { ended_at: 50 }), failed('b', { ended_at: 90, triage: 'error', triaged_at: 95 })], { search: '?view=errors&automation=7', onErrorsSeen })
    await listShows('a', 'b')
    expect(onErrorsSeen).not.toHaveBeenCalled()
    fireEvent.change(screen.getByLabelText('Automação'), { target: { value: '' } })
    await waitFor(() => expect(onErrorsSeen).toHaveBeenCalledWith(50))
  })
})

describe('RunsTab: nothing to show, and failures', () => {
  it('says there was never a run only when there is none at all', async () => {
    setup([])
    expect(await screen.findByText('Nenhuma execução ainda.')).toBeTruthy()
    expect(screen.queryByRole('radiogroup')).toBeNull()
  })

  it.each([
    ['active', 'Nada rodando agora.'], ['attention', 'Nada pedindo sua atenção.'], ['errors', 'Nenhuma execução com erro.'], ['done', 'Nenhuma execução concluída ainda.'],
  ])('the empty text of %s', async (view, text) => {
    setup([view === 'done' ? run({ status: 'running' }) : run({ status: 'succeeded' })], { search: `?view=${view}` })
    expect(await screen.findByText(text)).toBeTruthy()
  })

  it('an empty "Em andamento" leads to the ended ones and to what waits for a decision', async () => {
    setup([warned('a'), warned('b')])
    fireEvent.click(await screen.findByRole('button', { name: 'Ver 2 que pedem atenção' }))
    await listShows('a', 'b')
  })

  it('"Ver concluídas" keeps the filter of the automation, "Limpar filtro" drops it', async () => {
    setup([run({ id: 'a', status: 'succeeded' })], { search: '?automation=9' })
    expect(await screen.findByText('Nenhuma execução neste filtro.')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Ver concluídas' }))
    expect(await screen.findByText('Nenhuma execução neste filtro.')).toBeTruthy()
    expect(checked()).toBe('Concluídas')
    expect(screen.getByLabelText('Automação').value).toBe('9')
    fireEvent.click(screen.getByRole('button', { name: 'Limpar filtro' }))
    await listShows('a')
  })

  it.each(['Ver concluídas', 'Ver 1 que pede atenção'])('"%s" leaves the screen and hands the focus to the title', async (name) => {
    setup([warned('a'), run({ id: 'ok', status: 'succeeded' })])
    const target = await screen.findByRole('button', { name })
    target.focus()
    fireEvent.click(target)
    await waitFor(() => expect(names()).toHaveLength(1))
    expect(document.activeElement.textContent).toBe('1 execução')
  })

  it('a tab that cannot be read says so and keeps the tabs usable', async () => {
    automationsApi.fetchRuns.mockRejectedValueOnce(new Error('down'))
    setup(oneOfEach())
    expect((await screen.findByRole('alert')).textContent).toMatch(/Não consegui buscar as execuções\./)
    fireEvent.click(screen.getByRole('button', { name: 'Tentar de novo' }))
    await listShows('now')
    choose(/^Erros/)
    await listShows('fail')
  })
})

describe('RunsTab: older pages', () => {
  const twoPages = () => {
    automationsApi.fetchRuns.mockImplementation(async ({ view, before }) => {
      if (view !== 'errors') return { runs: listOf({ view }), ...PAGE_CURSOR }
      return before === undefined
        ? { runs: [failed('b', { sort_at: 20 })], next_before: 20, next_before_id: 'b' }
        : { runs: [failed('a', { sort_at: 10, card: { id: 5, title: 'Antigo' } })], ...PAGE_CURSOR }
    })
  }
  const MORE = 'Mostrar execuções mais antigas'

  it('loads them, says so, puts the focus on the first new row and tells the end', async () => {
    twoPages()
    setup(oneOfEach(), { search: '?view=errors' })
    await listShows('b')
    fireEvent.click(screen.getByRole('button', { name: MORE }))
    await listShows('b', 'a')
    expect(automationsApi.fetchRuns).toHaveBeenCalledWith({ view: 'errors', automationId: undefined, limit: 50, before: 20, beforeId: 'b' })
    await waitFor(() => expect(rowOf('a').contains(document.activeElement)).toBe(true))
    expect(spoken()).toBe('Mais 1 execução carregada.')
    expect(screen.queryByRole('button', { name: MORE })).toBeNull()
    expect(screen.getByText('Não há execuções mais antigas.')).toBeTruthy()
  })

  it('a search that finds nothing says it does not see the older ones, and still offers them', async () => {
    twoPages()
    setup(oneOfEach(), { search: '?view=errors' })
    await listShows('b')
    fireEvent.change(screen.getByLabelText('Buscar'), { target: { value: 'antigo' } })
    expect(screen.getByText('Nada entre as execuções já carregadas. A busca não vê as mais antigas.')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: MORE }))
    await listShows('a')
  })

  it('says the failure to load more and tries again', async () => {
    twoPages()
    setup(oneOfEach(), { search: '?view=errors' })
    await listShows('b')
    automationsApi.fetchRuns.mockRejectedValueOnce(new Error('down'))
    fireEvent.click(screen.getByRole('button', { name: MORE }))
    expect((await screen.findByRole('alert')).textContent).toBe('Não consegui carregar mais.')
    fireEvent.click(screen.getByRole('button', { name: 'Tentar de novo' }))
    await listShows('b', 'a')
  })

  it.each(['active', 'attention'])('%s never offers them; it says when the server has more', async (view) => {
    automationsApi.fetchRuns.mockImplementation(async (query) => ({ runs: listOf(query), next_before: 5, next_before_id: 'x' }))
    setup(oneOfEach(), { search: `?view=${view}` })
    await waitFor(() => expect(names().length).toBeGreaterThan(0))
    expect(screen.queryByRole('button', { name: MORE })).toBeNull()
    expect(screen.getByText('Mostrando as 200 mais recentes.')).toBeTruthy()
  })
})

describe('RunsTab: the run of the address', () => {
  it.each([
    ['now', 'Em andamento'], ['warn', 'Pedem atenção'], ['notice', 'Pedem atenção'], ['fail', 'Erros'], ['ok', 'Concluídas'],
  ])('?run=%s opens %s with the run marked', async (id, label) => {
    setup(oneOfEach(), { search: `?run=${id}` })
    expect(checked()).toBeUndefined()
    expect(screen.getByText('Procurando a execução…')).toBeTruthy()
    expect(automationsApi.fetchRuns).not.toHaveBeenCalled()
    await waitFor(() => expect(rowOf(id)?.getAttribute('aria-current')).toBe('true'))
    expect(checked()).toBe(label)
    expect(within(rowOf(id)).getByRole('button', { name: 'Ocultar detalhes' })).toBeTruthy()
  })

  it('a triaged run opens the tab it was sent to', async () => {
    setup([warned('t', { triage: 'error', triaged_at: 5 })], { search: '?run=t' })
    await listShows('t')
    expect(checked()).toBe('Erros')
  })

  it('writes the tab in the address once it is known', async () => {
    const replace = vi.fn()
    setup(oneOfEach(), { search: '?run=fail', replace })
    await waitFor(() => expect(replace).toHaveBeenCalledWith('/automations/runs?run=fail&view=errors'))
    expect(replace).toHaveBeenCalledTimes(1)
  })

  it('shows it above the list when no loaded page has it', async () => {
    automationsApi.fetchRuns.mockImplementation(async () => ({ runs: [failed('other')], next_before: 5, next_before_id: 'other' }))
    setup([failed('other'), failed('old')], { search: '?run=old' })
    const section = await screen.findByRole('region', { name: 'Execução marcada' })
    expect(within(section).getByRole('listitem').getAttribute('data-run-id')).toBe('old')
    expect(names()).toEqual(['old', 'other'])
  })

  it('says when there is no such run, and shows what runs now', async () => {
    setup(oneOfEach(), { search: '?run=nope' })
    expect(await screen.findByText('Não encontrei essa execução.')).toBeTruthy()
    await listShows('now')
  })

  it('triaging the marked run does not make the screen jump to another tab', async () => {
    setup([warned('a'), warned('b')], { search: '?run=a' })
    await listShows('a', 'b')
    fireEvent.click(button('a', /^Marcar como erro/))
    await listShows('b')
    expect(checked()).toBe('Pedem atenção')
  })

  it('triaging it while it stands above the list takes it out for good', async () => {
    automationsApi.fetchRuns.mockImplementation(async () => ({ runs: [warned('other')], next_before: 5, next_before_id: 'other' }))
    setup([warned('other'), warned('old')], { search: '?run=old' })
    await screen.findByRole('region', { name: 'Execução marcada' })
    fireEvent.click(button('old', /^Marcar como concluída/))
    await listShows('other')
    await waitFor(() => expect(spoken()).toMatch(/marcada como concluída/))
    expect(names()).toEqual(['other'])
  })
})

describe('RunsTab: the triage', () => {
  const open = async (runs = [warned('a'), warned('b')], options = {}) => {
    const { data } = setup(runs, { search: '?view=attention', ...options })
    await waitFor(() => expect(names().length).toBe(runs.length))
    return data
  }

  it('one click sends one decision: the row leaves, the toast offers "Desfazer", the rest is announced', async () => {
    const data = await open()
    fireEvent.click(button('a', /^Marcar como concluída/))
    expect(names()).toEqual(['b'])
    await waitFor(() => expect(data.toast.push).toHaveBeenCalledTimes(1))
    expect(data.runs.triage).toHaveBeenCalledTimes(1)
    expect(data.runs.triage).toHaveBeenCalledWith('a', 'done')
    expect(data.toast.push.mock.calls[0][0]).toMatchObject({ text: 'Marcada como concluída.', durationMs: 10000, action: { label: 'Desfazer' } })
    await waitFor(() => expect(spoken()).toBe('Execução de Revisar card marcada como concluída. Resta 1 em Pedem atenção.'))
    expect(data.runs.ack).not.toHaveBeenCalled()
  })

  it('leaves the number out when the count reached the ceiling', async () => {
    const data = await open()
    data.runs.triage.mockResolvedValue({ run: { id: 'a' }, summary: Promise.resolve({ attention: 200, attention_capped: true, active: 0 }) })
    fireEvent.click(button('a', /^Marcar como erro/))
    await waitFor(() => expect(spoken()).toBe('Execução de Revisar card marcada como erro.'))
  })

  it('the focus goes to the next row, and to the title after the last one', async () => {
    await open()
    fireEvent.click(button('a', /^Marcar como concluída/))
    await waitFor(() => expect(document.activeElement).toBe(rowOf('b')))
    expect(rowOf('b').getAttribute('aria-label')).toMatch(/^Revisar card, \d{2}:\d{2}$/)
    fireEvent.click(button('b', /^Marcar como erro/))
    await waitFor(() => expect(document.activeElement.textContent).toBe('0 execuções'))
    expect(screen.getByText('Nada pedindo sua atenção.')).toBeTruthy()
  })

  it('"Desfazer" brings the row back, with the focus, and says so', async () => {
    const data = await open()
    fireEvent.click(button('a', /^Marcar como concluída/))
    await waitFor(() => expect(data.toast.push).toHaveBeenCalled())
    act(() => { data.toast.push.mock.calls[0][0].action.onSelect() })
    await listShows('a', 'b')
    expect(data.runs.untriage).toHaveBeenCalledWith('a')
    await waitFor(() => expect(document.activeElement).toBe(rowOf('a')))
    expect(spoken()).toBe('Execução devolvida a Pedem atenção.')
  })

  it('a failure puts the row back with the reason in it and the focus on the button; it can be tried again', async () => {
    const data = await open()
    data.runs.triage.mockRejectedValueOnce(new TypeError('Failed to fetch'))
    fireEvent.click(button('a', /^Marcar como erro/))
    await waitFor(() => expect(within(rowOf('a')).getByRole('alert').textContent).toBe('Não consegui marcar. Tente de novo.'))
    await waitFor(() => expect(document.activeElement).toBe(button('a', /^Marcar como erro/)))
    expect(data.toast.push).not.toHaveBeenCalled()
    fireEvent.click(button('a', /^Marcar como erro/))
    await listShows('b')
  })

  it('opening the detail, the chat or the Dashboard does not take the notice away here', async () => {
    const notice = run({ id: 'n', status: 'succeeded', ended_at: 5, attention_at: 6, attempts: [{ attempt_no: 1, chat_session_key: 'p::c1' }] })
    const data = await open([notice])
    expect(within(rowOf('n')).queryByRole('button', { name: 'Marcar como vista' })).toBeNull()
    for (const name of ['Detalhes', 'Abrir chat', 'Ver no Dashboard']) fireEvent.click(button('n', name))
    expect(data.go).toHaveBeenCalledTimes(2)
    expect(data.runs.ack).not.toHaveBeenCalled()
  })

  it('explains the tab without speaking of failures, and offers no instruction to the agent yet', async () => {
    await open()
    expect(screen.getByText('Execuções com avisos ou com Me avisar aparecem aqui até você decidir. Marcar não executa nada de novo.')).toBeTruthy()
    expect(screen.queryByRole('button', { name: /instrução/ })).toBeNull()
  })

  it('in the tab of destination the row says who marked it and goes back', async () => {
    const { data } = setup([warned('a', { triage: 'done', triaged_at: 9 }), warned('old', { triage: 'done', triaged_at: null })], { search: '?view=done' })
    await listShows('a', 'old')
    expect(within(rowOf('a')).getByText('Marcada por você como concluída')).toBeTruthy()
    expect(within(rowOf('old')).queryByText(/Marcada por você/)).toBeNull()
    fireEvent.click(button('a', /^Voltar para Pedem atenção/))
    await listShows('old')
    expect(data.runs.untriage).toHaveBeenCalledWith('a')
    await waitFor(() => expect(spoken()).toBe('Execução devolvida a Pedem atenção.'))
  })

  it('a failure to go back stays in the row', async () => {
    const { data } = setup([warned('a', { triage: 'done', triaged_at: 9 })], { search: '?view=done' })
    await listShows('a')
    data.runs.untriage.mockRejectedValueOnce(new TypeError('Failed to fetch'))
    fireEvent.click(button('a', /^Voltar para/))
    await waitFor(() => expect(within(rowOf('a')).getByRole('alert').textContent).toBe('Não consegui desfazer. Tente de novo.'))
  })

  it('a focused row triaged in another window hands the focus to the title', async () => {
    vi.useFakeTimers()
    setup([warned('a'), warned('b')], { search: '?view=attention' })
    await act(async () => {})
    act(() => { button('a', /^Marcar como erro/).focus() })
    change('a', { triage: 'done' })
    await act(async () => { await vi.advanceTimersByTimeAsync(3000) })
    expect(names()).toEqual(['b'])
    expect(document.activeElement.textContent).toBe('1 execução')
  })
})

describe('RunsTab (phase 2)', () => {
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

  it('row keeps place while focused', async () => {
    vi.useFakeTimers()
    setup([run({ id: 'a', status: 'queued', queued_at: 5 }), waitingRun({ id: 'w', queued_at: 1 })])
    await act(async () => {})
    expect(names()).toEqual(['a', 'w'])
    const details = button('a', 'Detalhes')
    act(() => { details.focus() })
    // the waiting run becomes queued with a later date: by the rule it would jump above 'a', but not under the focus
    change('w', { status: 'queued', queued_at: 9 })
    await act(async () => { await vi.advanceTimersByTimeAsync(3000) })
    expect(names()).toEqual(['a', 'w'])
    fireEvent.blur(details, { relatedTarget: document.body })
    expect(names()).toEqual(['w', 'a'])
  })

  it('lets the order go as soon as the control that held the focus is gone', async () => {
    vi.useFakeTimers()
    setup([run({ id: 'a', status: 'queued', queued_at: 5 }), waitingRun({ id: 'w', queued_at: 1 })])
    await act(async () => {})
    act(() => { screen.getByRole('button', { name: /Retentar agora/ }).focus() })
    // "Retentar agora" is only there while the run waits: the row changes group and the focus is lost with the button
    change('w', { status: 'queued', queued_at: 9 })
    await act(async () => { await vi.advanceTimersByTimeAsync(3000) })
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
