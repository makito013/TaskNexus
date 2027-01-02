// Card 465: the row of a run paused on the questions of its card.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, fireEvent, cleanup, waitFor, within } from '@testing-library/react'
import { api } from '../../../../services/api.js'
import { AutomationsProvider } from './AutomationsContext.jsx'
import RunRow from './RunRow.jsx'
import { automation, run } from './automationsFixtures.js'
import { sortRuns } from './runStates.js'

const pausedRun = (extra = {}) => run({
  id: 'p1', status: 'waiting_answers', card_id: 132, started_at: 1765300100, chat_session_key: 'k',
  pause: { paused_at: 1765300200, resume_at: null, pending_count: 1 }, resumed_at: null, resumes_next: false, ...extra,
})
const question = (id, answer = null) => ({ id, question: `Pergunta ${id}?`, answer })

function setup(item, { otherRuns = [], tabRuns = [], continueRun = vi.fn().mockResolvedValue({}) } = {}) {
  const data = {
    automations: { automations: [automation()] },
    runs: { cancel: vi.fn().mockResolvedValue({}), continueRun, refetch: vi.fn(), ack: vi.fn(), runs: [item, ...otherRuns] },
    go: vi.fn(), openRunNow: vi.fn(), toast: { push: vi.fn() },
  }
  render(<AutomationsProvider value={data}><ul><RunRow run={item} tabRuns={tabRuns} /></ul></AutomationsProvider>)
  return data
}
const held = () => screen.findByRole('list', { name: 'Perguntas que seguram esta execução' })
const continueButton = () => screen.queryByRole('button', { name: /Continuar agora/ })

beforeEach(() => {
  vi.spyOn(api, 'fetchCardQuestions').mockResolvedValue([question(1), question(2, 'sim')])
})
afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

describe('RunRow, paused run', () => {
  it('says why it waits, lists the questions that hold it and offers the card and the cancel', async () => {
    const data = setup(pausedRun())
    expect(screen.getByText('Esperando respostas')).toBeTruthy()
    expect(screen.getByText(/1 pergunta sem resposta\. O card não se moveu/)).toBeTruthy()
    expect(screen.getByText(/^Pausada desde /)).toBeTruthy()
    const list = await held()
    expect(within(list).getAllByRole('listitem').map((item) => item.textContent)).toEqual(['Pergunta 1?'])
    expect(api.fetchCardQuestions).toHaveBeenCalledWith(132)
    expect(continueButton()).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Abrir card' }))
    expect(data.go).toHaveBeenCalledWith('/board?card=132')
    fireEvent.click(screen.getByRole('button', { name: 'Cancelar' }))
    await waitFor(() => expect(data.runs.cancel).toHaveBeenCalledWith('p1'))
  })

  it('names another automation paused on the same card', () => {
    const data = setup(pausedRun(), { otherRuns: [pausedRun({ id: 'p2', automation_name: 'Documentar' })] })
    expect(screen.getByText(/A automação Documentar também está pausada neste card\./)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Ver a execução' }))
    expect(data.go).toHaveBeenCalledWith('/automations/runs?run=p2')
  })

  it('finds another pause that only the list of the tab holds', () => {
    setup(pausedRun(), { tabRuns: [pausedRun({ id: 'old', automation_name: 'Documentar' })] })
    expect(screen.getByText(/A automação Documentar também está pausada neste card\./)).toBeTruthy()
  })

  it.each([
    ['resumed', { status: 'running', resumed_at: 1765300300 }, /Pausada em.*Retomada em/],
    ['cancelled while paused', { status: 'cancelled', ended_at: 1765300400 }, /Pausada em.*Fim/],
  ])('keeps the pause in the timeline of a run %s', (_label, extra, expected) => {
    setup(pausedRun({ pause: null, paused_at: 1765300200, ...extra }))
    fireEvent.click(screen.getByRole('button', { name: 'Detalhes' }))
    expect(screen.getByLabelText('Linha do tempo').textContent).toMatch(expected)
  })

  it('offers "Continuar agora" only with no question left', async () => {
    api.fetchCardQuestions.mockResolvedValue([question(1, 'sim')])
    const data = setup(pausedRun({ resumes_next: true, pause: { paused_at: 1765300200, resume_at: 1765300300, pending_count: 0 } }))
    expect(screen.getByText(/Tudo respondido\. É a próxima da fila\. Retoma às/)).toBeTruthy()
    fireEvent.click(continueButton())
    await waitFor(() => expect(data.runs.continueRun).toHaveBeenCalledWith('p1'))
  })

  it.each([
    ['questions_pending', 'Ainda há pergunta sem resposta no card.'],
    ['run_not_paused', 'Esta execução já não está esperando respostas.'],
  ])('tells the refusal %s', async (code, text) => {
    api.fetchCardQuestions.mockResolvedValue([])
    const continueRun = vi.fn().mockRejectedValue(Object.assign(new Error('x'), { status: 409, code }))
    const data = setup(pausedRun({ pause: { paused_at: 1, resume_at: null, pending_count: 0 } }), { continueRun })
    fireEvent.click(continueButton())
    await waitFor(() => expect(data.toast.push).toHaveBeenCalledWith({ text, kind: 'info' }))
  })

  it('shows the instants of the pause in the detail', () => {
    setup(pausedRun())
    fireEvent.click(screen.getByRole('button', { name: 'Detalhes' }))
    const timeline = screen.getByLabelText('Linha do tempo')
    expect(timeline.textContent).toMatch(/Na fila.*Início.*Pausada desde/)
  })

  it('sorts a paused run before the ended ones', () => {
    const ended = run({ id: 'e', status: 'succeeded', queued_at: 9999999999 })
    expect(sortRuns([ended, pausedRun()]).map((item) => item.id)).toEqual(['p1', 'e'])
  })
})
