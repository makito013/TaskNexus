import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, screen, fireEvent, cleanup } from '@testing-library/react'
import RetryField from './RetryField.jsx'
import { CAPABILITIES } from './automationsFixtures.js'

afterEach(() => cleanup())

const SKIP_NOTE = 'Enquanto uma execução espera para tentar de novo, o próximo disparo é pulado (execução anterior ainda ativa).'

function setup(extra = {}) {
  const props = { value: '3', kind: 'claude', capabilities: CAPABILITIES, error: undefined, onChange: vi.fn(), ...extra }
  render(<RetryField {...props} />)
  return props
}

describe('RetryField', () => {
  it('tells that the next fire is skipped while a run waits when the trigger has no card', () => {
    setup({ hasCard: false })
    expect(screen.getByText(`Enquanto uma execução espera, o próximo disparo é pulado (execução anterior ainda ativa). A espera pelo limite pode durar dias.`)).toBeTruthy()
    cleanup()
    setup({ hasCard: false, kind: 'codex' })
    expect(screen.getByText(SKIP_NOTE)).toBeTruthy()
  })

  it('does not tell it when the trigger has a card, nor by default', () => {
    setup({ hasCard: true })
    expect(screen.queryByText(/o próximo disparo é pulado/)).toBeNull()
    cleanup()
    setup()
    expect(screen.queryByText(/o próximo disparo é pulado/)).toBeNull()
  })

  it('summarizes the attempts and trims what is typed', () => {
    const props = setup({ value: '2' })
    expect(screen.getByText(/Até 3 tentativas no total\./)).toBeTruthy()
    fireEvent.change(screen.getByLabelText('Tentativas extras'), { target: { value: ' 4 ' } })
    expect(props.onChange).toHaveBeenCalledWith('4')
  })

  it('shows the error instead of the summary and marks the input invalid', () => {
    setup({ value: '99', error: 'Use de 0 a 20.' })
    expect(screen.getByText('Use de 0 a 20.')).toBeTruthy()
    expect(screen.getByLabelText('Tentativas extras').getAttribute('aria-invalid')).toBe('true')
  })
})

describe('RetryField and the resumed chat (card 443)', () => {
  const card = () => screen.getByRole('region', { name: 'Tentar de novo se falhar' }).textContent

  it('never tells a claude automation it starts over', () => {
    setup()
    expect(card()).toContain('Até 4 tentativas no total. Use 0 para não repetir depois de erro.')
    expect(card()).toContain('sem gastar tentativa, mesmo com 0.')
    expect(card()).toContain('tentam de novo no mesmo chat, quando dá para retomar.')
    expect(card()).toContain('Continuar o chat mantém o contexto')
    expect(card()).not.toMatch(/num chat novo|do zero/)
  })

  it('tells a claude automation with no extra attempts that it still waits for the limit', () => {
    setup({ value: '0' })
    expect(screen.getByText('Não tenta de novo depois de um erro. Se o limite de uso acabar, espera e continua.')).toBeTruthy()
    expect(card()).not.toContain('Use 0')
  })

  it.each(['codex', 'gemini', undefined])('keeps telling %s that each attempt starts over', (kind) => {
    setup({ kind: kind ?? null, value: '0' })
    expect(card()).toContain('Não tenta de novo. Use 0 para desligar.')
    expect(card()).toContain('num chat novo, com o mesmo comando.')
    expect(card()).toContain('Cada tentativa recomeça do zero.')
  })

  it('keeps the texts of a terminal', () => {
    setup({ kind: 'terminal' })
    expect(card()).toContain('Até 4 tentativas no total. Use 0 para desligar.')
    expect(card()).toContain('O terminal roda o comando inteiro de novo')
    expect(card()).not.toContain('recomeça do zero')
  })
})
