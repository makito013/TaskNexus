import { describe, it, expect, afterEach } from 'vitest'
import { render, screen, cleanup } from '@testing-library/react'
import CommandField, { previewEnvEntries } from './CommandField.jsx'
import { CAPABILITIES } from './automationsFixtures.js'

afterEach(() => cleanup())

const variables = CAPABILITIES.variables
const serverEnv = { TN_CARD_ID: '0', TN_CARD_TITLE: 'Example card title', TN_TRIGGER_DATE: '2026-12-12' }
const moveVariables = ['card.title', 'card.id', 'card.previous_column', 'trigger.date']
const createdVariables = ['card.title', 'card.id', 'trigger.date']

function renderTerminal(triggerVariables) {
  render(
    <CommandField
      value="exit 0" onChange={() => {}} kind="terminal" variables={variables} params={[]}
      preview={{ status: 'ready', preview: { mode: 'env', text: null, env: serverEnv, problems: [] } }}
      triggerVariables={triggerVariables}
    />,
  )
  return screen.getByRole('list', { name: 'Variáveis de ambiente' }).textContent
}

describe('CommandField terminal preview', () => {
  it('shows TN_CARD_PREVIOUS_COLUMN in the example for a move trigger', () => {
    const text = renderTerminal(moveVariables)
    expect(text).toContain('TN_CARD_PREVIOUS_COLUMN=example-previous-column')
    expect(text).toContain('TN_CARD_TITLE=Example card title')
  })

  it('leaves TN_CARD_PREVIOUS_COLUMN out for a trigger without a previous column', () => {
    expect(renderTerminal(createdVariables)).not.toContain('TN_CARD_PREVIOUS_COLUMN')
  })

  it('leaves it out for a manual automation (no trigger filter)', () => {
    expect(renderTerminal(null)).not.toContain('TN_CARD_PREVIOUS_COLUMN')
  })

  it('keeps a value the server already rendered and never lists the variable twice', () => {
    const entries = previewEnvEntries({ ...serverEnv, TN_CARD_PREVIOUS_COLUMN: 'em_andamento' }, variables, moveVariables)
    expect(entries.filter(([name]) => name === 'TN_CARD_PREVIOUS_COLUMN')).toEqual([['TN_CARD_PREVIOUS_COLUMN', 'em_andamento']])
  })
})
