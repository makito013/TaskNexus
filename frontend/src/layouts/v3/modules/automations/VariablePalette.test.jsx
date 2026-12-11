import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, screen, fireEvent, cleanup } from '@testing-library/react'
import VariablePalette from './VariablePalette.jsx'

afterEach(() => cleanup())

const VARIABLES = [
  { name: 'card.title', label: 'Título do card', env: 'TN_CARD_TITLE', source: 'card' },
  { name: 'trigger.date', label: 'Data do disparo', env: 'TN_TRIGGER_DATE', source: 'trigger' },
]

function setup(extra = {}) {
  const props = {
    variables: VARIABLES,
    kind: 'claude',
    params: [],
    command: '',
    commands: null,
    commandsStatus: 'idle',
    showCommands: true,
    onInsert: vi.fn(),
    onInsertCommand: vi.fn(),
    onAddParam: vi.fn(),
    onRemoveParam: vi.fn(),
    ...extra,
  }
  render(<VariablePalette {...props} />)
  return props
}

describe('VariablePalette', () => {
  it('inserts the {{…}} token of an automatic variable for an inline-data agent', () => {
    const props = setup()
    fireEvent.click(screen.getByRole('button', { name: /Título do card/ }))
    expect(props.onInsert).toHaveBeenCalledWith('{{card.title}}')
  })

  it('shows and inserts the $env:TN_* form for the terminal', () => {
    const props = setup({ kind: 'terminal', showCommands: false })
    const chip = screen.getByRole('button', { name: /Título do card/ })
    expect(chip.textContent).toContain('$env:TN_CARD_TITLE')
    fireEvent.click(chip)
    expect(props.onInsert).toHaveBeenCalledWith('$env:TN_CARD_TITLE')
  })

  it('adds a parameter with an identifier made from its name', () => {
    const props = setup()
    fireEvent.click(screen.getByRole('button', { name: 'Novo parâmetro' }))
    fireEvent.change(screen.getByLabelText(/Nome \(aparece/), { target: { value: 'Coluna de destino' } })
    fireEvent.click(screen.getByRole('button', { name: 'Adicionar parâmetro' }))
    expect(props.onAddParam).toHaveBeenCalledWith({ name: 'coluna_de_destino', type: 'column', label: 'Coluna de destino' })
  })

  it('refuses a duplicate identifier', () => {
    const props = setup({ params: [{ name: 'dest', type: 'text', label: 'Destino' }] })
    fireEvent.click(screen.getByRole('button', { name: 'Novo parâmetro' }))
    fireEvent.change(screen.getByLabelText(/Nome \(aparece/), { target: { value: 'Destino' } })
    fireEvent.change(screen.getByLabelText('Identificador'), { target: { value: 'dest' } })
    fireEvent.click(screen.getByRole('button', { name: 'Adicionar parâmetro' }))
    expect(screen.getByRole('alert').textContent).toMatch(/Já existe/)
    expect(props.onAddParam).not.toHaveBeenCalled()
  })

  it('asks before removing a parameter the command uses', () => {
    const props = setup({ params: [{ name: 'dest', type: 'text', label: 'Destino' }], command: 'move {{param.dest}}' })
    fireEvent.click(screen.getByRole('button', { name: 'Remover o parâmetro Destino' }))
    expect(props.onRemoveParam).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Remover mesmo assim' }))
    expect(props.onRemoveParam).toHaveBeenCalledWith('dest')
  })

  it('offers the ready commands only for the agent that has them', () => {
    const props = setup({ commands: [{ name: 'review', description: 'Revisa' }], commandsStatus: 'ready' })
    fireEvent.click(screen.getByRole('button', { name: /\/review/ }))
    expect(props.onInsertCommand).toHaveBeenCalledWith('/review')
    cleanup()
    setup({ showCommands: false })
    expect(screen.getByText(/Comandos prontos só valem para o Claude/)).toBeTruthy()
  })
})
