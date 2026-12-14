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
  it('tells that the next fire is skipped while a run waits to retry when the trigger has no card', () => {
    setup({ hasCard: false })
    expect(screen.getByText(SKIP_NOTE)).toBeTruthy()
  })

  it('does not tell it when the trigger has a card, nor by default', () => {
    setup({ hasCard: true })
    expect(screen.queryByText(SKIP_NOTE)).toBeNull()
    cleanup()
    setup()
    expect(screen.queryByText(SKIP_NOTE)).toBeNull()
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
