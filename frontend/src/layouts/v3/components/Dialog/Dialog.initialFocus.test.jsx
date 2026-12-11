import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { render, cleanup } from '@testing-library/react'
import { installDialogElementStub, resetDialogElementStubState } from '../../../../test/dialogElementStub.js'
import Dialog from './Dialog.jsx'

installDialogElementStub()

function Sample({ footer, role, children }) {
  return (
    <Dialog open title="Sample" titleId="sample-title" onClose={() => {}} footer={footer} role={role}>
      {children}
    </Dialog>
  )
}

describe('Dialog initial focus (shared component regression)', () => {
  beforeEach(() => resetDialogElementStubState())
  afterEach(() => cleanup())

  it('an explicit data-autofocus in the footer wins over an earlier body field', () => {
    render(
      <Sample footer={<button id="cancel" data-autofocus>Cancelar</button>}>
        <input id="field" />
      </Sample>,
    )
    expect(document.activeElement).toBe(document.getElementById('cancel'))
  })

  it('without data-autofocus the first body field still gets the focus', () => {
    render(
      <Sample footer={<button id="ok">Ok</button>}>
        <input id="first" />
        <input id="second" />
      </Sample>,
    )
    expect(document.activeElement).toBe(document.getElementById('first'))
  })

  it('a disabled first field is skipped for the next enabled one', () => {
    render(
      <Sample>
        <input id="off" disabled />
        <select id="sel"><option>a</option></select>
      </Sample>,
    )
    expect(document.activeElement).toBe(document.getElementById('sel'))
  })

  it('a data-autofocus inside the body is honored too', () => {
    render(
      <Sample>
        <input id="plain" />
        <button id="marked" data-autofocus>Marked</button>
      </Sample>,
    )
    expect(document.activeElement).toBe(document.getElementById('marked'))
  })

  it('passes role through only when given', () => {
    const { container, rerender } = render(<Sample>x</Sample>)
    expect(container.querySelector('dialog').hasAttribute('role')).toBe(false)
    rerender(<Sample role="alertdialog">x</Sample>)
    expect(container.querySelector('dialog').getAttribute('role')).toBe('alertdialog')
  })
})
