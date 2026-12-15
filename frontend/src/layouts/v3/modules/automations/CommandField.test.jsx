import { describe, it, expect, afterEach } from 'vitest'
import { useState } from 'react'
import { render, screen, cleanup, fireEvent } from '@testing-library/react'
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

describe('CommandField, the "/" menu (lot 3.5, F2)', () => {
  const items = [
    { name: 'review', description: 'Revisa', argument_hint: '<pr>', source: 'project', handling: 'dispatch' },
    { name: 'model', description: '', argument_hint: '', source: 'builtin', handling: 'ui' },
  ]
  const slash = {
    enabled: true, mode: 'fixed', caps: CAPABILITIES.capabilities.claude,
    commands: { status: 'ready', dispatch: items.filter((item) => item.handling === 'dispatch'), all: items },
  }

  function Harness({ kind = 'claude', withSlash = true }) {
    const [value, setValue] = useState('')
    return (
      <CommandField
        value={value} onChange={setValue} kind={kind} variables={variables} params={[]}
        preview={{ status: 'idle', preview: null }} slash={withSlash ? slash : null}
      />
    )
  }

  const field = () => screen.getByRole('combobox')

  it('opens the menu of the command with its own ids and inserts "/name " on Enter', () => {
    render(<Harness />)
    fireEvent.change(field(), { target: { value: '/', selectionStart: 1, selectionEnd: 1 } })

    expect(screen.getByRole('listbox').id).toBe('v3-auto-slash-cmd-list')
    expect(field().getAttribute('aria-activedescendant')).toBe('v3-auto-slash-cmd-opt-0')
    expect(screen.queryByRole('option', { name: /\/model/ })).toBeNull()
    fireEvent.keyDown(field(), { key: 'Enter' })
    expect(field().value).toBe('/review ')
  })

  it('has no menu without slash (codex, terminal)', () => {
    render(<Harness kind="codex" withSlash={false} />)
    const textarea = screen.getAllByRole('textbox')[0]
    fireEvent.change(textarea, { target: { value: '/', selectionStart: 1, selectionEnd: 1 } })
    expect(screen.queryByRole('listbox')).toBeNull()
    expect(screen.queryByRole('combobox')).toBeNull()
  })
})
