import { fireEvent, render, screen } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import RenameField from './RenameField.jsx'

function setup() {
  const props = { onSave: vi.fn(async () => true), onCancel: vi.fn() }
  const onPanelKeyDown = vi.fn()
  render(<div onKeyDown={onPanelKeyDown}><RenameField initial="Chat" label="Nome" {...props} /></div>)
  return { ...props, onPanelKeyDown, field: screen.getByRole('textbox', { name: 'Nome' }) }
}

it('saves with Enter', async () => {
  const { field, onSave, onCancel } = setup()
  fireEvent.keyDown(field, { key: 'Enter' })
  expect(onSave).toHaveBeenCalledWith('Chat')
  await vi.waitFor(() => expect(onCancel).toHaveBeenCalled())
})

it.each([{ isComposing: true }, { keyCode: 229 }])('leaves the keys to an input method that is composing (%j)', (composing) => {
  const { field, onSave, onCancel, onPanelKeyDown } = setup()
  fireEvent.keyDown(field, { key: 'Enter', ...composing })
  fireEvent.keyDown(field, { key: 'Escape', ...composing })
  expect(onSave).not.toHaveBeenCalled()
  expect(onCancel).not.toHaveBeenCalled()
  // The chat interrupts the turn with an Escape that reaches it.
  expect(onPanelKeyDown).not.toHaveBeenCalled()
})
