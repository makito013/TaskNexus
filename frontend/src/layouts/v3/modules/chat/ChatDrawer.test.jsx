import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { useState } from 'react'
import { installDialogElementStub, resetDialogElementStubState } from '../../../../test/dialogElementStub.js'
import ChatDrawer from './ChatDrawer.jsx'

installDialogElementStub()

let mounts = 0
function Probe() {
  mounts += 1
  return <button type="button">Chat A</button>
}

function Harness({ onPick = () => {}, title }) {
  const [open, setOpen] = useState(false)
  return (
    <div>
      <button type="button" id="trigger" onClick={() => setOpen(true)}>Chats</button>
      <ChatDrawer open={open} onClose={() => setOpen(false)} returnFocusTo={() => document.getElementById('trigger')} title={title}>
        <Probe />
        <button type="button" onClick={() => { onPick(); setOpen(false) }}>Escolher</button>
      </ChatDrawer>
    </div>
  )
}

beforeEach(() => {
  resetDialogElementStubState()
  mounts = 0
})
afterEach(() => cleanup())

describe('ChatDrawer', () => {
  it('opens with showModal() (the top layer), as a labelled side sheet', () => {
    const showModal = vi.spyOn(HTMLDialogElement.prototype, 'showModal')
    const { container } = render(<Harness />)
    expect(container.querySelector('dialog').open).toBe(false)
    fireEvent.click(screen.getByRole('button', { name: 'Chats' }))
    expect(showModal).toHaveBeenCalledTimes(1)
    const dialog = screen.getByRole('dialog', { name: 'Chats' })
    expect(dialog.className).toContain('v3-dialog--drawer')
    showModal.mockRestore()
  })

  it('mounts its children only while open (one list in the DOM)', () => {
    render(<Harness />)
    expect(mounts).toBe(0)
    expect(screen.queryByRole('button', { name: 'Chat A' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Chats' }))
    expect(screen.getByRole('button', { name: 'Chat A' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Fechar' }))
    expect(screen.queryByRole('button', { name: 'Chat A' })).toBeNull()
  })

  it('Esc closes it and the focus goes back to the "Chats" button', () => {
    render(<Harness />)
    const trigger = document.getElementById('trigger')
    trigger.focus()
    fireEvent.click(trigger)
    fireEvent.keyDown(screen.getByRole('button', { name: 'Chat A' }), { key: 'Escape' })
    expect(screen.queryByRole('dialog', { name: 'Chats' })).toBeNull()
    expect(document.activeElement).toBe(trigger)
  })

  it('a click on the backdrop (outside the panel) closes it', () => {
    render(<Harness />)
    fireEvent.click(screen.getByRole('button', { name: 'Chats' }))
    const dialog = screen.getByRole('dialog', { name: 'Chats' })
    fireEvent.mouseDown(dialog)
    fireEvent.click(dialog)
    expect(screen.queryByRole('dialog', { name: 'Chats' })).toBeNull()
    expect(document.activeElement).toBe(document.getElementById('trigger'))
  })

  it('a click inside the panel does not close it', () => {
    render(<Harness />)
    fireEvent.click(screen.getByRole('button', { name: 'Chats' }))
    const inside = screen.getByRole('button', { name: 'Chat A' })
    fireEvent.mouseDown(inside)
    fireEvent.click(inside)
    expect(screen.getByRole('dialog', { name: 'Chats' })).toBeTruthy()
  })

  it('a choice made by the caller closes it and the focus goes back to the "Chats" button', () => {
    const onPick = vi.fn()
    render(<Harness onPick={onPick} />)
    fireEvent.click(screen.getByRole('button', { name: 'Chats' }))
    fireEvent.click(screen.getByRole('button', { name: 'Escolher' }))
    expect(onPick).toHaveBeenCalledTimes(1)
    expect(screen.queryByRole('dialog', { name: 'Chats' })).toBeNull()
    expect(document.activeElement).toBe(document.getElementById('trigger'))
  })

  it('moves the focus into the drawer without landing on a field (no soft keyboard on a tablet)', () => {
    render(<Harness />)
    fireEvent.click(screen.getByRole('button', { name: 'Chats' }))
    const dialog = screen.getByRole('dialog', { name: 'Chats' })
    expect(dialog.contains(document.activeElement)).toBe(true)
    expect(document.activeElement.tagName).toBe('DIV')
  })

  it('takes the title from the caller', () => {
    render(<Harness title="Chats do workspace" />)
    fireEvent.click(screen.getByRole('button', { name: 'Chats' }))
    expect(screen.getByRole('dialog', { name: 'Chats do workspace' })).toBeTruthy()
  })
})
