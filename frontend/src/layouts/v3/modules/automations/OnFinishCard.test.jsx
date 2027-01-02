import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, fireEvent, cleanup } from '@testing-library/react'
import OnFinishCard from './OnFinishCard.jsx'
import { BOARD_COLUMNS, CAPABILITIES } from './automationsFixtures.js'
import { FEATURES, emptyForm } from './editorModel.js'

afterEach(() => cleanup())

const capabilities = CAPABILITIES

function setup({ kind = 'claude', form = {}, problem = () => undefined } = {}) {
  const base = emptyForm(capabilities)
  const merged = { ...base, ...form, onFinish: { ...base.onFinish, ...(form.onFinish ?? {}) } }
  const props = {
    form: merged,
    kind,
    columns: { status: 'ready', columns: BOARD_COLUMNS },
    problem,
    onChange: vi.fn(),
  }
  render(<OnFinishCard {...props} />)
  return props
}

describe('OnFinishCard', () => {
  it('offers only the notice and the card moves, whatever the agent', () => {
    for (const kind of ['claude', 'codex', 'terminal', 'gemini']) {
      setup({ kind })
      expect(screen.getAllByRole('checkbox').map((box) => box.closest('label').textContent.slice(0, 13))).toEqual(['Me avisarAvis'])
      expect(screen.getAllByRole('combobox').map((box) => box.getAttribute('aria-label'))).toEqual(['Ao iniciar', 'Ao terminar', 'Se falhar'])
      expect(screen.queryByText(/comando personalizado|segundo passo/)).toBeNull()
      expect(screen.queryByRole('textbox')).toBeNull()
      cleanup()
    }
  })

  it('shows the problem of a destination on its own control and writes the choice', () => {
    const props = setup({ problem: (field) => (field === 'on_finish.move_to_column' ? 'A coluna de destino não existe mais.' : undefined) })
    const select = screen.getByLabelText('Ao terminar')
    expect(select.getAttribute('aria-invalid')).toBe('true')
    expect(screen.getByText('A coluna de destino não existe mais.').id).toBe(select.getAttribute('aria-describedby'))
    fireEvent.change(select, { target: { value: 'teste' } })
    expect(props.onChange).toHaveBeenCalledWith({ onFinish: expect.objectContaining({ alwaysColumn: 'teste' }) })
  })

  it('shows the fixed lines of the condition and never fills the question destination', () => {
    setup({ form: { onFinish: { finishMode: 'by_questions' } } })
    expect(screen.getByLabelText('Se há pergunta sem resposta').value).toBe('?')
    expect(screen.getByLabelText('Se não há pergunta sem resposta').value).toBe('')
    expect(screen.getByText('Se sim')).toBeTruthy()
    expect(screen.getByText('Se não')).toBeTruthy()
    expect(screen.getByText('Se falhar')).toBeTruthy()
    expect(screen.getByText(/Escolha o destino para quando houver pergunta/)).toBeTruthy()
    expect(screen.getByText(/não tem permissão para perguntar no card/)).toBeTruthy()
    expect(screen.queryByText(/paus|retom/i)).toBeNull()
  })

  it('switches the mode with a pressed button, keeping the columns', () => {
    const props = setup({ form: { onFinish: { alwaysColumn: 'teste' } } })
    expect(screen.getByRole('button', { name: 'é sempre o mesmo' }).getAttribute('aria-pressed')).toBe('true')
    fireEvent.click(screen.getByRole('button', { name: 'depende das perguntas' }))
    expect(props.onChange).toHaveBeenCalledWith({ onFinish: expect.objectContaining({ finishMode: 'by_questions', alwaysColumn: 'teste' }) })
  })

  it('does not offer the done column at the start', () => {
    const base = emptyForm(capabilities)
    render(<OnFinishCard form={base} kind="claude" columns={{ status: 'ready', columns: [...BOARD_COLUMNS, { slug: 'feito', label: 'Feito', isDone: true }] }} problem={() => undefined} onChange={vi.fn()} />)
    expect([...screen.getByLabelText('Ao iniciar').options].map((option) => option.value)).not.toContain('feito')
    expect([...screen.getByLabelText('Ao terminar').options].map((option) => option.value)).toContain('feito')
  })

  it('warns about other automations and the command when a card moves', () => {
    setup({ form: { startColumn: 'teste' } })
    expect(screen.getByText('Mover também pode disparar outras automações dessa coluna, e uma automação que espera o card na coluna de onde ele saiu pode ser pulada.')).toBeTruthy()
    expect(screen.getByText(/O comando não precisa mais pedir/)).toBeTruthy()
    expect(screen.getByText('O card fica parado em Teste até você mover.')).toBeTruthy()
  })

  it('when-each-step-runs list is always visible', () => {
    setup()
    const list = screen.getByRole('list', { name: 'Quando cada passo roda' })
    expect(list.textContent).toMatch(/Falhou.*só move o card se houver destino em “Se falhar”/)
    expect(list.textContent).toMatch(/Cancelada por você: nada acontece/)
  })

  it('warns when the card is moved to the column that fires the automation', () => {
    setup({ form: { triggerEvent: 'entered_column', triggerColumn: 'review', onFinish: { alwaysColumn: 'review' } } })
    expect(screen.getByText(/disparada pela coluna que você escolheu/)).toBeTruthy()
  })
})

describe('OnFinishCard without a card (time trigger)', () => {
  function setupNoCard({ form = {}, hasCard = false } = {}) {
    const base = emptyForm(capabilities)
    const props = {
      form: { ...base, ...form, onFinish: { ...base.onFinish, ...(form.onFinish ?? {}) } },
      kind: 'claude',
      columns: { status: 'ready', columns: BOARD_COLUMNS },
      problem: () => undefined,
      onChange: vi.fn(),
      hasCard,
    }
    render(<OnFinishCard {...props} />)
    return props
  }

  it('does not offer the moves and says there is no card to move', () => {
    setupNoCard()
    expect(screen.queryByRole('combobox')).toBeNull()
    expect(screen.getByText('Este gatilho não tem card, então não há card para mover.')).toBeTruthy()
    expect(screen.getByRole('checkbox', { name: /Me avisar/ })).toBeTruthy()
  })

  it('warns that the chosen moves are dropped', () => {
    setupNoCard({ form: { triggerEvent: 'daily', onFinish: { alwaysColumn: 'review' } } })
    expect(screen.getByText('Os movimentos de card escolhidos não vão ser salvos porque este gatilho não tem card.')).toBeTruthy()
  })

  it('shows no warning when no move was chosen', () => {
    setupNoCard({ form: { triggerEvent: 'daily' } })
    expect(screen.queryByRole('note')).toBeNull()
  })

  it('offers the moves, and no note, when the trigger has a card', () => {
    setupNoCard({ hasCard: true })
    expect(screen.getByLabelText('Ao terminar')).toBeTruthy()
    expect(screen.queryByText('Este gatilho não tem card, então não há card para mover.')).toBeNull()
  })
})

describe('OnFinishCard, the pause on questions (card 465)', () => {
  const SWITCH = { name: /Pausar enquanto houver pergunta sem resposta/ }
  const draw = ({ pause = false, agentCaps = CAPABILITIES.capabilities.claude } = {}) => {
    const base = emptyForm(capabilities)
    const form = { ...base, onFinish: { ...base.onFinish, pause, finishMode: 'by_questions', openColumn: 'teste' } }
    const onChange = vi.fn()
    render(<OnFinishCard form={form} kind="claude" agentCaps={agentCaps} columns={{ status: 'ready', columns: BOARD_COLUMNS }} problem={() => undefined} onChange={onChange} />)
    return onChange
  }

  const shipped = FEATURES.pauseOnQuestions
  beforeEach(() => {
    FEATURES.pauseOnQuestions = true
  })
  afterEach(() => {
    FEATURES.pauseOnQuestions = shipped
  })

  it('keeps the question destination while off and turns the pause on', () => {
    const onChange = draw()
    expect(screen.getByLabelText('Se há pergunta sem resposta').value).toBe('teste')
    fireEvent.click(screen.getByRole('checkbox', SWITCH))
    expect(onChange).toHaveBeenCalledWith({ onFinish: expect.objectContaining({ pause: true, openColumn: 'teste' }) })
  })

  it('replaces the question destination with a fixed text while on', () => {
    draw({ pause: true })
    expect(screen.queryByLabelText('Se há pergunta sem resposta')).toBeNull()
    expect(screen.getByText('o card fica onde está e a execução espera você responder')).toBeTruthy()
    expect(screen.getByText('Sem prazo. A vaga é liberada, e ao responder ela vira a próxima da fila.')).toBeTruthy()
    expect(screen.getByText('Para rodar um card por vez, use Execuções simultâneas = 1.')).toBeTruthy()
  })

  it('shows the switch disabled for an agent that cannot go on with the answers', () => {
    draw({ pause: true, agentCaps: CAPABILITIES.capabilities.codex })
    const box = screen.getByRole('checkbox', SWITCH)
    expect([box.disabled, box.checked]).toEqual([true, false])
    expect(screen.getByText('Indisponível para este agente.')).toBeTruthy()
    expect(screen.getByLabelText('Se há pergunta sem resposta')).toBeTruthy()
  })

  it('shows nothing about the pause while the feature is off', () => {
    FEATURES.pauseOnQuestions = false
    draw({ pause: true })
    expect(screen.queryByRole('checkbox', SWITCH)).toBeNull()
    expect(screen.queryByText(/pausa|espera você/i)).toBeNull()
    expect(screen.getByLabelText('Se há pergunta sem resposta')).toBeTruthy()
  })
})
