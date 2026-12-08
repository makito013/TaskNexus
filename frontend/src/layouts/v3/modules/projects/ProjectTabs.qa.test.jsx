// QA additions for the tablist of Projetos: keyboard wrap-around, the roving tab stop and keys that must
// be left alone.
import { describe, it, expect, vi } from 'vitest'
import { useState } from 'react'
import { act, fireEvent, render, screen } from '@testing-library/react'
import ProjectTabs from './ProjectTabs.jsx'

function Harness({ initial = 'chats', onSelect = () => {} }) {
  const [tab, setTab] = useState(initial)
  return <ProjectTabs tab={tab} onSelect={(id) => { onSelect(id); setTab(id) }} />
}
const tabs = () => screen.getAllByRole('tab')
const names = () => tabs().map((node) => node.textContent)

describe('ProjectTabs QA: keyboard', () => {
  it('offers the two tabs in the documented order (the Board is a module of its own)', () => {
    render(<Harness />)
    expect(names()).toEqual(['Chats', 'Artefatos'])
  })

  it('has no Agentes and no Sessões tab any more', () => {
    render(<Harness />)
    expect(screen.queryByRole('tab', { name: 'Agentes' })).toBeNull()
    expect(screen.queryByRole('tab', { name: 'Sessões' })).toBeNull()
  })

  it('ArrowLeft on the first tab wraps to the last and selects it', () => {
    render(<Harness />)
    act(() => tabs()[0].focus())
    fireEvent.keyDown(tabs()[0], { key: 'ArrowLeft' })
    expect(document.activeElement).toBe(tabs()[1])
    expect(tabs()[1].getAttribute('aria-selected')).toBe('true')
  })

  it('ArrowRight on the last tab wraps to the first and selects it', () => {
    render(<Harness initial="artifacts" />)
    act(() => tabs()[1].focus())
    fireEvent.keyDown(tabs()[1], { key: 'ArrowRight' })
    expect(document.activeElement).toBe(tabs()[0])
    expect(tabs()[0].getAttribute('aria-selected')).toBe('true')
  })

  it('exactly one tab is a tab stop, and it is the selected one while the focus is outside', () => {
    render(<Harness initial="artifacts" />)
    expect(tabs().map((node) => node.tabIndex)).toEqual([-1, 0])
  })

  it('the tab stop goes back to the selected tab when the focus leaves the list', () => {
    render(<Harness initial="artifacts" />)
    act(() => tabs()[0].focus())
    expect(tabs().map((node) => node.tabIndex)).toEqual([0, -1])
    fireEvent.blur(tabs()[0].parentElement, { relatedTarget: document.body })
    expect(tabs().map((node) => node.tabIndex)).toEqual([-1, 0])
  })

  it('only the selected tab points at the panel', () => {
    render(<Harness initial="artifacts" />)
    expect(tabs().map((node) => node.getAttribute('aria-controls'))).toEqual([null, 'projects-tabpanel'])
  })

  it('Enter and Space select the focused tab and stop the default action', () => {
    const onSelect = vi.fn()
    render(<Harness onSelect={onSelect} />)
    const artifacts = tabs()[1]
    act(() => artifacts.focus())
    const enterAllowed = fireEvent.keyDown(artifacts, { key: 'Enter' })
    const spaceAllowed = fireEvent.keyDown(artifacts, { key: ' ' })
    expect(onSelect).toHaveBeenCalledTimes(2)
    expect(onSelect).toHaveBeenCalledWith('artifacts')
    expect(enterAllowed).toBe(false)
    expect(spaceAllowed).toBe(false)
  })

  it('leaves Tab and letters alone: no selection and the default action is not prevented', () => {
    const onSelect = vi.fn()
    render(<Harness onSelect={onSelect} />)
    act(() => tabs()[0].focus())
    expect(fireEvent.keyDown(tabs()[0], { key: 'Tab' })).toBe(true)
    expect(fireEvent.keyDown(tabs()[0], { key: 'a' })).toBe(true)
    expect(onSelect).not.toHaveBeenCalled()
  })

  it('Home and End jump to the first and last tab', () => {
    render(<Harness />)
    act(() => tabs()[0].focus())
    fireEvent.keyDown(tabs()[0], { key: 'End' })
    expect(document.activeElement).toBe(tabs()[1])
    fireEvent.keyDown(tabs()[1], { key: 'Home' })
    expect(document.activeElement).toBe(tabs()[0])
  })
})

describe('ProjectTabs: a focused or activated tab is brought fully into the scrolling strip', () => {
  // jsdom has no layout: give the strip a 100px window (x 116-216) and each tab a fixed 80px slot.
  function layout() {
    const strip = screen.getByRole('tablist')
    strip.getBoundingClientRect = () => ({ left: 116, right: 216, top: 0, bottom: 40, width: 100, height: 40 })
    strip.scrollLeft = 0
    const slot = (index) => ({ left: 116 + index * 82 - strip.scrollLeft, right: 116 + index * 82 + 80 - strip.scrollLeft })
    tabs().forEach((node, index) => { node.getBoundingClientRect = () => slot(index) })
    return strip
  }
  // The second tab spans 198-278 against a window ending at 216.
  const NEEDED = 278 - 216

  it('scrolls the strip when ArrowRight lands on a tab that is only partly visible', () => {
    render(<Harness />)
    const strip = layout()
    act(() => tabs()[0].focus())
    fireEvent.keyDown(tabs()[0], { key: 'ArrowRight' })
    expect(document.activeElement).toBe(tabs()[1])
    expect(strip.scrollLeft).toBe(NEEDED)
  })

  it('scrolls the strip back when ArrowLeft lands on a tab hanging out on the left', () => {
    render(<Harness initial="artifacts" />)
    const strip = layout()
    act(() => tabs()[1].focus())
    strip.scrollLeft = NEEDED
    fireEvent.keyDown(tabs()[1], { key: 'ArrowLeft' })
    expect(document.activeElement).toBe(tabs()[0])
    expect(strip.scrollLeft).toBe(0)
  })

  it('reveals the last tab on End and the first on Home', () => {
    render(<Harness />)
    const strip = layout()
    act(() => tabs()[0].focus())
    fireEvent.keyDown(tabs()[0], { key: 'End' })
    expect(strip.scrollLeft).toBe(NEEDED)
    fireEvent.keyDown(tabs()[1], { key: 'Home' })
    expect(strip.scrollLeft).toBe(0)
  })

  it('reveals a tab that is activated by a click', () => {
    render(<Harness />)
    const strip = layout()
    fireEvent.click(tabs()[1])
    expect(strip.scrollLeft).toBe(NEEDED)
  })

  it('leaves the strip alone when the tab is already inside it', () => {
    render(<Harness />)
    const strip = layout()
    act(() => tabs()[0].focus())
    expect(strip.scrollLeft).toBe(0)
  })
})
