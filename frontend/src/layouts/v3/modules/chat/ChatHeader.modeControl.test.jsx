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

describe('ChatHeader: "Conversas"', () => {
  it('is an icon plus a word whose accessible name and title stay "Conversas"', () => {
    const onOpen = vi.fn()
    render(<ChatHeader {...BASE} onOpenConversations={onOpen} />)
    const button = screen.getByRole('button', { name: 'Conversas' })

    expect(button.getAttribute('title')).toBe('Conversas')
    expect(button.querySelector('svg')).toBeTruthy()
    expect(button.querySelector('.v3-chat-conversations-button__label').textContent).toBe('Conversas')
    button.click()
    expect(onOpen).toHaveBeenCalledTimes(1)
  })
})
