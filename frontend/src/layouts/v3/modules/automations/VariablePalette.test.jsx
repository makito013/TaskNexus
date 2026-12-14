import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, screen, fireEvent, cleanup } from '@testing-library/react'
import VariablePalette from './VariablePalette.jsx'

afterEach(() => cleanup())

const VARIABLES = [
  { name: 'card.title', label: 'Título do card', env: 'TN_CARD_TITLE', source: 'card' },
  { name: 'trigger.date', label: 'Data do disparo', env: 'TN_TRIGGER_DATE', source: 'trigger' },
  { name: 'card.previous_column', label: 'Coluna anterior do card', env: 'TN_CARD_PREVIOUS_COLUMN', source: 'card' },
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
    onParamValue: vi.fn(),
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

  it('chips filtered by trigger', () => {
    setup({ triggerVariables: ['card.title', 'trigger.date'] })
    expect(screen.queryByRole('button', { name: /Coluna anterior/ })).toBeNull()
    expect(screen.getByText(/só existe quando o gatilho é um movimento/)).toBeTruthy()
    cleanup()
    setup({ triggerVariables: ['card.title', 'card.previous_column'] })
    expect(screen.getByRole('button', { name: /Coluna anterior/ })).toBeTruthy()
    expect(screen.queryByRole('button', { name: /Data do disparo/ })).toBeNull()
  })

  it('param value required for event automation', () => {
    const param = { name: 'target', type: 'text', label: 'Destino', value: '' }
    const props = setup({ params: [param], eventTrigger: true, usedParams: ['target'], problemOf: (field) => (field === 'params.target' ? 'O parâmetro “Destino” precisa de um valor.' : undefined) })
    expect(screen.getByLabelText('Valor de Destino (obrigatório)').getAttribute('aria-invalid')).toBe('true')
    expect(screen.getByText('O parâmetro “Destino” precisa de um valor.')).toBeTruthy()
    fireEvent.change(screen.getByLabelText('Valor de Destino (obrigatório)'), { target: { value: 'teste' } })
    expect(props.onParamValue).toHaveBeenCalledWith('target', 'teste')
  })

  it('does not call the value of a manual automation required, and stores a column by slug', () => {
    const param = { name: 'target', type: 'column', label: 'Destino', value: 'review' }
    const props = setup({ params: [param], columns: { status: 'ready', columns: [{ slug: 'review', label: 'Review' }, { slug: 'teste', label: 'Teste' }] }, usedParams: ['target'] })
    expect(screen.getByLabelText('Valor de Destino')).toBeTruthy()
    expect(screen.getByLabelText('Valor de Destino').value).toBe('review')
    fireEvent.change(screen.getByLabelText('Valor de Destino'), { target: { value: 'teste' } })
    expect(props.onParamValue).toHaveBeenCalledWith('target', 'teste')
  })

  it('marks a stored column that does not exist any more', () => {
    setup({ params: [{ name: 'target', type: 'column', label: 'Destino', value: 'sumiu' }], columns: { status: 'ready', columns: [{ slug: 'review', label: 'Review' }] } })
    expect(screen.getByRole('option', { name: 'sumiu (não existe mais)' })).toBeTruthy()
  })
})

describe('VariablePalette on a narrow screen', () => {
  it('lets a long terminal token break inside its chip instead of passing the card', () => {
    setup({ kind: 'terminal', triggerVariables: ['card.title', 'card.previous_column'], eventTrigger: true })
    const chip = screen.getByText('$env:TN_CARD_PREVIOUS_COLUMN').closest('.v3-auto-varchip')
    expect(chip).toBeTruthy()
    const css = readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), 'Automations.css'), 'utf8')
    expect(css).toMatch(/\.v3-auto-chips > li\s*\{[^}]*min-width:\s*0[^}]*max-width:\s*100%/)
    expect(css).toMatch(/\.v3-auto-varchip\s*\{\s*max-width:\s*100%/)
    expect(css).toMatch(/\.v3-auto-varchip > span\s*\{[^}]*overflow-wrap:\s*anywhere/)
  })
})

describe('VariablePalette without a card (time trigger)', () => {
  const NO_CARD_NOTE = 'Este gatilho não tem card. Só estão disponíveis a data do disparo e o número da execução.'
  const RUN_VARIABLE = { name: 'run.id', label: 'Id da execução', env: 'TN_RUN_ID', source: 'run' }

  it('drops the card variables and explains why when the trigger has no card', () => {
    setup({ variables: [...VARIABLES, RUN_VARIABLE], triggerVariables: ['trigger.date', 'run.id'], hasCard: false, eventTrigger: true })
    expect(screen.queryByRole('button', { name: /Título do card/ })).toBeNull()
    expect(screen.queryByRole('button', { name: /Coluna anterior do card/ })).toBeNull()
    expect(screen.getByRole('button', { name: /Data do disparo/ })).toBeTruthy()
    expect(screen.getByRole('button', { name: /Id da execução/ })).toBeTruthy()
    expect(screen.getByText(NO_CARD_NOTE)).toBeTruthy()
  })

  it('does not show the previous-column hint when there is no card', () => {
    setup({ triggerVariables: ['trigger.date'], hasCard: false })
    expect(screen.queryByText(/só existe quando o gatilho é um movimento de card/)).toBeNull()
  })

  it('keeps the card variables and shows no note when the trigger has a card', () => {
    setup({ triggerVariables: ['card.title', 'trigger.date'], hasCard: true })
    expect(screen.getByRole('button', { name: /Título do card/ })).toBeTruthy()
    expect(screen.queryByText(NO_CARD_NOTE)).toBeNull()
  })

  it('has a card by default', () => {
    setup()
    expect(screen.getByRole('button', { name: /Título do card/ })).toBeTruthy()
    expect(screen.queryByText(NO_CARD_NOTE)).toBeNull()
  })
})
