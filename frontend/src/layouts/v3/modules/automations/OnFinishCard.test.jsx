import { describe, it, expect, vi, afterEach } from 'vitest'
import { useState } from 'react'
import { render, screen, fireEvent, cleanup } from '@testing-library/react'
import OnFinishCard from './OnFinishCard.jsx'
import { BOARD_COLUMNS, CAPABILITIES } from './automationsFixtures.js'
import { emptyForm } from './editorModel.js'

afterEach(() => cleanup())

const capabilities = CAPABILITIES

function setup({ kind = 'claude', form = {}, problem = () => undefined, slash = null } = {}) {
  const base = emptyForm(capabilities)
  const merged = { ...base, ...form, onFinish: { ...base.onFinish, ...(form.onFinish ?? {}) } }
  const props = {
    form: merged,
    capabilities,
    kind,
    agentCaps: capabilities.capabilities[kind],
    columns: { status: 'ready', columns: BOARD_COLUMNS },
    problem,
    onChange: vi.fn(),
    slash,
  }
  render(<OnFinishCard {...props} />)
  return props
}

describe('OnFinishCard', () => {
  it('steps come from agent capabilities', () => {
    setup({ kind: 'claude' })
    expect(screen.getByRole('checkbox', { name: /Me avisar/ })).toBeTruthy()
    expect(screen.getByRole('checkbox', { name: /Mover o card para/ })).toBeTruthy()
    expect(screen.getByRole('checkbox', { name: /comando personalizado/ })).toBeTruthy()
    cleanup()
    setup({ kind: 'terminal' })
    expect(screen.getByRole('checkbox', { name: /Me avisar/ })).toBeTruthy()
    expect(screen.queryByRole('checkbox', { name: /comando personalizado/ })).toBeNull()
    expect(screen.getByText('O terminal roda um comando só e não tem segundo passo.')).toBeTruthy()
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

  it('names the characters the codex loses and warns about line breaks', () => {
    setup({ kind: 'codex', form: { onFinish: { customEnabled: true, custom: 'Resumo — “ok” …' } } })
    expect(screen.getByText(/perde estes caracteres.*— “ ” …/)).toBeTruthy()
    expect(screen.getByText(/quebras de linha viram espaço/)).toBeTruthy()
  })

  it('shows no lossy warning for Latin-1 accents and none for Claude', () => {
    setup({ kind: 'codex', form: { onFinish: { customEnabled: true, custom: 'Responda só FEITO, ação concluída' } } })
    expect(screen.queryByText(/perde estes caracteres/)).toBeNull()
    cleanup()
    setup({ kind: 'claude', form: { onFinish: { customEnabled: true, custom: 'Resumo — ok' } } })
    expect(screen.queryByText(/perde estes caracteres/)).toBeNull()
    expect(screen.queryByText(/quebras de linha/)).toBeNull()
  })

  it('counts the characters near the limit of the kind', () => {
    setup({ kind: 'codex', form: { onFinish: { customEnabled: true, custom: 'a'.repeat(3700) } } })
    expect(screen.getByText(/3\.700 de 4\.000 caracteres/)).toBeTruthy()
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
      capabilities,
      kind: 'claude',
      agentCaps: capabilities.capabilities.claude,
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
    expect(screen.getByRole('checkbox', { name: /comando personalizado/ })).toBeTruthy()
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

describe('OnFinishCard, the "/" menu of the custom step (lot 3.5, F2)', () => {
  const items = [
    { name: 'review', description: 'Revisa', argument_hint: '', source: 'project', handling: 'dispatch' },
    { name: 'model', description: '', argument_hint: '', source: 'builtin', handling: 'ui' },
  ]
  const slash = {
    enabled: true, mode: 'fixed', caps: CAPABILITIES.capabilities.claude,
    commands: { status: 'ready', dispatch: items.filter((item) => item.handling === 'dispatch'), all: items },
  }

  // The card with its form kept in state, as the editor does (the field is controlled).
  function Harness() {
    const base = emptyForm(capabilities)
    const [form, setForm] = useState({ ...base, onFinish: { ...base.onFinish, customEnabled: true, custom: '' } })
    return (
      <OnFinishCard
        form={form} capabilities={capabilities} kind="claude" agentCaps={capabilities.capabilities.claude}
        columns={{ status: 'ready', columns: BOARD_COLUMNS }} problem={() => undefined}
        onChange={(patch) => setForm((current) => ({ ...current, ...patch }))} slash={slash}
      />
    )
  }

  it('offers the dispatch commands in the custom step, with its own ids', () => {
    render(<Harness />)
    const field = screen.getByLabelText('Comando personalizado')
    fireEvent.change(field, { target: { value: '/', selectionStart: 1, selectionEnd: 1 } })

    const list = screen.getByRole('listbox')
    expect(list.id).toMatch(/^v3-auto-slash-custom/)
    expect(screen.getByRole('option', { name: /\/review/ })).toBeTruthy()
    expect(screen.queryByRole('option', { name: /\/model/ })).toBeNull()
  })

  it('is a plain field without the menu', () => {
    setup({ form: { onFinish: { customEnabled: true, custom: '' } } })
    fireEvent.change(screen.getByLabelText('Comando personalizado'), { target: { value: '/' } })
    expect(screen.queryByRole('listbox')).toBeNull()
  })
})
