import { fireEvent, render, screen } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import { NameField } from './GridFields.jsx'

it('submits the name with Enter, but not with the Enter of an input method', () => {
  const onSubmit = vi.fn()
  render(<NameField value="网格" max={40} onChange={() => {}} onSubmit={onSubmit} />)
  const field = screen.getByRole('textbox')
  fireEvent.keyDown(field, { key: 'Enter', isComposing: true })
  fireEvent.keyDown(field, { key: 'Enter', keyCode: 229 })
  expect(onSubmit).not.toHaveBeenCalled()
  fireEvent.keyDown(field, { key: 'Enter' })
  expect(onSubmit).toHaveBeenCalledTimes(1)
})
