// The search box and the chips shared by "Todos os chats" and the Chats tab of a workspace.
import { describe, it, expect, vi, afterEach } from 'vitest'
import { createRef } from 'react'
import { render, screen, fireEvent, within, cleanup } from '@testing-library/react'
import ChatFilterBar from './ChatFilterBar.jsx'

afterEach(cleanup)

const COUNTS = { all: 9, needs_you: 2, running: 3, stopped: 4 }

function setup(props = {}) {
  const handlers = { onTextChange: vi.fn(), onStateChange: vi.fn(), onRecentChange: vi.fn() }
  render(<ChatFilterBar text="" state="all" recent="all"counts={COUNTS} {...handlers} {...props} />)
  return handlers
}

describe('ChatFilterBar', () => {
  it('shows the search text it was given and reports every change', () => {
    const { onTextChange } = setup({ text: 'zsh' })
    const box = screen.getByRole('searchbox', { name: 'Buscar chat' })
    expect(box.value).toBe('zsh')
    fireEvent.change(box, { target: { value: 'zsh 2' } })
    expect(onTextChange).toHaveBeenCalledWith('zsh 2')
  })

  it.each([
    ['Todos', 'all', 9],
    ['Esperando você', 'needs_you', 2],
    ['Rodando', 'running', 3],
    ['Parados', 'stopped', 4],
  ])('the "%s" state chip shows its count and reports "%s"', (label, value, count) => {
    const { onStateChange } = setup()
    const chip = within(screen.getByRole('group', { name: 'Estado' })).getByRole('button', { name: `${label} ${count}` })
    fireEvent.click(chip)
    expect(onStateChange).toHaveBeenCalledWith(value)
  })

  it.each(['all', 'needs_you', 'running', 'stopped'])('presses only the state chip of "%s"', (state) => {
    setup({ state })
    const chips = within(screen.getByRole('group', { name: 'Estado' })).getAllByRole('button')
    const pressed = chips.filter((chip) => chip.getAttribute('aria-pressed') === 'true')
    expect(pressed).toHaveLength(1)
    expect(chips.indexOf(pressed[0])).toBe(['all', 'needs_you', 'running', 'stopped'].indexOf(state))
  })

  it.each([
    ['Qualquer hora', 'all'],
    ['12 h', '12h'],
    ['24 h', '24h'],
  ])('the "%s" chip reports "%s"', (label, value) => {
    const { onRecentChange } = setup()
    fireEvent.click(within(screen.getByRole('group', { name: 'Atividade recente' })).getByRole('button', { name: label }))
    expect(onRecentChange).toHaveBeenCalledWith(value)
  })

  it.each(['all', '12h', '24h'])('presses only the recency chip of "%s"', (recent) => {
    setup({ recent })
    const chips = within(screen.getByRole('group', { name: 'Atividade recente' })).getAllByRole('button')
    const pressed = chips.filter((chip) => chip.getAttribute('aria-pressed') === 'true')
    expect(pressed).toHaveLength(1)
    expect(chips.indexOf(pressed[0])).toBe(['all', '12h', '24h'].indexOf(recent))
  })

  it('hands the "Esperando você" chip to waitingChipRef, and only that one', () => {
    const waitingChipRef = createRef()
    setup({ waitingChipRef })
    expect(waitingChipRef.current).toBe(screen.getByRole('button', { name: /^Esperando você/ }))
  })
})
