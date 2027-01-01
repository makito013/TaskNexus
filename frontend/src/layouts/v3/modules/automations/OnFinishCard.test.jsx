import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, screen, fireEvent, cleanup } from '@testing-library/react'
import OnFinishCard from './OnFinishCard.jsx'
import { BOARD_COLUMNS, CAPABILITIES } from './automationsFixtures.js'
import { emptyForm } from './editorModel.js'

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
  it('offers only the notice and the move, whatever the agent', () => {
    for (const kind of ['claude', 'codex', 'terminal', 'gemini']) {
      setup({ kind })
      expect(screen.getAllByRole('checkbox').map((box) => box.closest('label').textContent.slice(0, 13))).toEqual(['Me avisarAvis', 'Mover o card '])
      expect(screen.queryByText(/comando personalizado|segundo passo/)).toBeNull()
      expect(screen.queryByRole('textbox')).toBeNull()
      cleanup()
    }
  })

  it('move requires a column', () => {
    const props = setup({ form: { onFinish: { moveEnabled: true, moveColumn: '' } }, problem: (field) => (field === 'on_finish.move_to_column' ? 'Escolha a coluna para onde o card vai.' : undefined) })
    expect(screen.getByLabelText('Coluna de destino').getAttribute('aria-invalid')).toBe('true')
    expect(screen.getByText('Escolha a coluna para onde o card vai.')).toBeTruthy()
    fireEvent.change(screen.getByLabelText('Coluna de destino'), { target: { value: 'teste' } })
    expect(props.onChange).toHaveBeenCalledWith({ onFinish: expect.objectContaining({ moveColumn: 'teste' }) })
  })

  it('when-each-step-runs list is always visible', () => {
    setup()
    const list = screen.getByRole('list', { name: 'Quando cada passo roda' })
    expect(list.textContent).toMatch(/Falhou.*só avisa/)
    expect(list.textContent).toMatch(/Cancelada por você: nada acontece/)
  })

  it('warns when the card is moved to the column that fires the automation', () => {
    setup({ form: { triggerEvent: 'entered_column', triggerColumn: 'review', onFinish: { moveEnabled: true, moveColumn: 'review' } } })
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

  it('does not offer the move step and says there is no card to move', () => {
    setupNoCard()
    expect(screen.queryByRole('checkbox', { name: /Mover o card para/ })).toBeNull()
    expect(screen.queryByLabelText('Coluna de destino')).toBeNull()
    expect(screen.getByText('Este gatilho não tem card, então não há card para mover.')).toBeTruthy()
    expect(screen.getByRole('checkbox', { name: /Me avisar/ })).toBeTruthy()
  })

  it('warns that a marked move step with a column was unmarked, naming the column label', () => {
    setupNoCard({ form: { onFinish: { moveEnabled: true, moveColumn: 'review' } } })
    expect(screen.getByText('O passo “Mover o card para Review” foi desmarcado porque este gatilho não tem card.')).toBeTruthy()
  })

  it('shows no unmarked-step warning when the move step was not marked', () => {
    setupNoCard({ form: { onFinish: { moveEnabled: false, moveColumn: '' } } })
    expect(screen.queryByText(/foi desmarcado porque este gatilho não tem card/)).toBeNull()
  })

  it('offers the move step, and no note, when the trigger has a card', () => {
    setupNoCard({ hasCard: true })
    expect(screen.getByRole('checkbox', { name: /Mover o card para/ })).toBeTruthy()
    expect(screen.queryByText('Este gatilho não tem card, então não há card para mover.')).toBeNull()
  })
})
