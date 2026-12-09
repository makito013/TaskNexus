// The search box and the chips shared by "Todos os chats" and the Chats tab of a workspace.
import { describe, it, expect, vi, afterEach } from 'vitest'
import { createRef } from 'react'
import { render, screen, fireEvent, within, cleanup } from '@testing-library/react'
import ChatFilterBar from './ChatFilterBar.jsx'

afterEach(cleanup)

const COUNTS = { all: 9, needs_you: 2, running: 3, stopped: 4 }

function setup(props = {}) {
  const handlers = { onTextChange: vi.fn(), onStateChange: vi.fn(), onRecentChange: vi.fn() }
  render(<ChatFilterBar text="" state="all" recent="all" counts={COUNTS} {...handlers} {...props} />)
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
    ['Esperando você', 'needs_you', 2],
    ['Rodando', 'running', 3],
    ['Parados', 'stopped', 4],
  ])('the "%s" chip shows its count and turns its filter on ("%s")', (label, value, count) => {
    const { onStateChange } = setup()
    fireEvent.click(within(screen.getByRole('group', { name: 'Filtros' })).getByRole('button', { name: `${label} ${count}` }))
    expect(onStateChange).toHaveBeenCalledWith(value)
  })

  it.each(['needs_you', 'running', 'stopped'])('a second press on the chip of "%s" turns it off ("all")', (state) => {
    const { onStateChange } = setup({ state })
    const chips = within(screen.getByRole('group', { name: 'Filtros' })).getAllByRole('button')
    const pressed = chips.filter((chip) => chip.getAttribute('aria-pressed') === 'true')
    expect(pressed).toHaveLength(1)
    fireEvent.click(pressed[0])
    expect(onStateChange).toHaveBeenCalledWith('all')
  })

  it('has no "Todos" chip and no chip pressed when nothing filters', () => {
    setup()
    const chips = within(screen.getByRole('group', { name: 'Filtros' })).getAllByRole('button')
    expect(chips.map((chip) => chip.textContent.replace(/\s*\d+$/, ''))).toEqual(['Esperando você', 'Rodando', 'Parados', 'Recente'])
    expect(chips.some((chip) => chip.getAttribute('aria-pressed') === 'true')).toBe(false)
  })

  it('"Recente" turns the 12-hour window on, and off again', () => {
    const { onRecentChange } = setup()
    const recent = screen.getByRole('button', { name: 'Recente' })
    expect(recent.getAttribute('aria-pressed')).toBe('false')
    fireEvent.click(recent)
    expect(onRecentChange).toHaveBeenCalledWith('24h')
    cleanup()
    const again = setup({ recent: '24h' })
    expect(screen.getByRole('button', { name: 'Recente' }).getAttribute('aria-pressed')).toBe('true')
    fireEvent.click(screen.getByRole('button', { name: 'Recente' }))
    expect(again.onRecentChange).toHaveBeenCalledWith('all')
  })

  it('hands the "Esperando você" chip to waitingChipRef, and only that one', () => {
    const waitingChipRef = createRef()
    setup({ waitingChipRef })
    expect(waitingChipRef.current).toBe(screen.getByRole('button', { name: /^Esperando você/ }))
  })
})
