import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen, within } from '@testing-library/react'
import ChatHeader from './ChatHeader.jsx'

afterEach(cleanup)

const BASE = {
  title: 'Revisar o deploy',
  agentName: 'Claude',
  projectName: 'tn-sandbox',
  model: 'haiku',
  mode: 'acceptEdits',
  stateInfo: { label: 'Parado', className: 'v3-projects-state--stopped' },
  onEnd: () => {},
}
const CONTROL = <button type="button" data-testid="mode-control">Modo</button>
const zone = () => document.querySelector('.v3-chat-header__controls')

describe('ChatHeader: the permission mode control', () => {
  it('puts the control in the zone of controls and drops the plain mode chip', () => {
    render(<ChatHeader {...BASE} modeControl={CONTROL} />)

    expect(within(zone()).getByTestId('mode-control')).toBeTruthy()
    expect(screen.queryByText('Aceita edições')).toBeNull()
  })

  it('keeps the plain chip and an empty zone when the screen gives no control', () => {
    render(<ChatHeader {...BASE} />)

    expect(screen.getByText('Aceita edições')).toBeTruthy()
    expect(zone().childElementCount).toBe(0)
  })

  it('a terminal view shows neither the chip nor the control', () => {
    render(<ChatHeader {...BASE} terminal modeControl={CONTROL} />)

    expect(screen.queryByTestId('mode-control')).toBeNull()
    expect(screen.queryByText('Aceita edições')).toBeNull()
  })

  it('the zone sits between the chips and the state chip', () => {
    render(<ChatHeader {...BASE} modeControl={CONTROL} />)
    const children = [...document.querySelector('.v3-chat-header__meta').children]

    expect(children.indexOf(zone())).toBeGreaterThan(children.findIndex((node) => node.className.includes('v3-chat-chip-agent')))
    expect(children.indexOf(zone())).toBeLessThan(children.findIndex((node) => node.className.includes('v3-chat-chip-state')))
  })
})

describe('ChatHeader: "Chats"', () => {
  it('is an icon plus a word whose accessible name and title stay "Chats"', () => {
    const onToggle = vi.fn()
    render(<ChatHeader {...BASE} chatsPanel={{ mode: 'drawer', expanded: false, controls: null, onToggle }} />)
    const button = screen.getByRole('button', { name: 'Chats' })

    expect(button.getAttribute('title')).toBe('Chats')
    expect(button.querySelector('svg')).toBeTruthy()
    expect(button.querySelector('.v3-chat-conversations-button__label').textContent).toBe('Chats')
    button.click()
    expect(onToggle).toHaveBeenCalledTimes(1)
  })

  it('in drawer mode it opens a dialog and says nothing about being expanded', () => {
    render(<ChatHeader {...BASE} chatsPanel={{ mode: 'drawer', expanded: false, controls: null, onToggle: () => {} }} />)
    const button = screen.getByRole('button', { name: 'Chats' })

    expect(button.getAttribute('aria-haspopup')).toBe('dialog')
    expect(button.hasAttribute('aria-expanded')).toBe(false)
    expect(button.hasAttribute('aria-controls')).toBe(false)
  })

  it('in inline mode it has aria-expanded, and aria-controls only while the panel is shown (C40)', () => {
    const { rerender } = render(<ChatHeader {...BASE} chatsPanel={{ mode: 'inline', expanded: true, controls: 'v3-chat-panel-list', onToggle: () => {} }} />)
    let button = screen.getByRole('button', { name: 'Chats' })
    expect(button.getAttribute('aria-expanded')).toBe('true')
    expect(button.getAttribute('aria-controls')).toBe('v3-chat-panel-list')
    expect(button.hasAttribute('aria-haspopup')).toBe(false)

    rerender(<ChatHeader {...BASE} chatsPanel={{ mode: 'inline', expanded: false, controls: null, onToggle: () => {} }} />)
    button = screen.getByRole('button', { name: 'Chats' })
    expect(button.getAttribute('aria-expanded')).toBe('false')
    expect(button.hasAttribute('aria-controls')).toBe(false)
  })

  it('has no "Chats" button without a chatsPanel (the phone)', () => {
    render(<ChatHeader {...BASE} />)
    expect(screen.queryByRole('button', { name: 'Chats' })).toBeNull()
  })
})
