import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest'
import { render, screen, fireEvent, cleanup, act, renderHook } from '@testing-library/react'
import {
  DEFAULT_PANELS_PER_ROW, PANELS_PER_ROW_KEY, readPanelsPerRow, resetMonitorPrefsMemoryForTests, usePanelsPerRow, writePanelsPerRow,
} from './monitorPrefs.js'
import PanelsPerRowControl from './PanelsPerRowControl.jsx'

beforeEach(() => {
  window.localStorage.clear()
  resetMonitorPrefsMemoryForTests()
})
afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

describe('monitorPrefs (the panels per row of THIS device)', () => {
  it('starts at 3 and keeps a choice in the storage of the device', () => {
    expect(readPanelsPerRow()).toBe(DEFAULT_PANELS_PER_ROW)
    writePanelsPerRow(5)
    expect(window.localStorage.getItem(PANELS_PER_ROW_KEY)).toBe('5')
    expect(readPanelsPerRow()).toBe(5)
  })

  it('ignores a value out of 1..6, stored or written', () => {
    window.localStorage.setItem(PANELS_PER_ROW_KEY, '9')
    expect(readPanelsPerRow()).toBe(3)
    writePanelsPerRow(0)
    writePanelsPerRow(2.5)
    expect(window.localStorage.getItem(PANELS_PER_ROW_KEY)).toBe('9')
  })

  it('a device that refuses the storage still keeps the choice for the session', () => {
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('quota') })
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new Error('denied') })
    writePanelsPerRow(2)
    expect(readPanelsPerRow()).toBe(2)
  })

  it('the hook reads the stored value and writes a choice', () => {
    window.localStorage.setItem(PANELS_PER_ROW_KEY, '4')
    const { result } = renderHook(() => usePanelsPerRow())
    expect(result.current[0]).toBe(4)
    act(() => result.current[1](1))
    expect(result.current[0]).toBe(1)
    expect(window.localStorage.getItem(PANELS_PER_ROW_KEY)).toBe('1')
  })
})

describe('PanelsPerRowControl', () => {
  it('is a radiogroup "Painéis por linha" of 1 to 6 with one checked and one tab stop', () => {
    render(<PanelsPerRowControl value={3} onChange={vi.fn()} />)
    const group = screen.getByRole('radiogroup', { name: 'Painéis por linha' })
    const radios = screen.getAllByRole('radio')
    expect(radios.map((radio) => radio.textContent)).toEqual(['1', '2', '3', '4', '5', '6'])
    expect(radios.filter((radio) => radio.getAttribute('aria-checked') === 'true').map((radio) => radio.textContent)).toEqual(['3'])
    expect(radios.filter((radio) => radio.tabIndex === 0)).toHaveLength(1)
    expect(group).toBeTruthy()
  })

  it('arrows, Home and End move and choose, wrapping around', () => {
    const onChange = vi.fn()
    render(<PanelsPerRowControl value={6} onChange={onChange} />)
    const group = screen.getByRole('radiogroup')
    fireEvent.keyDown(group, { key: 'ArrowRight' })
    fireEvent.keyDown(group, { key: 'ArrowLeft' })
    fireEvent.keyDown(group, { key: 'Home' })
    fireEvent.keyDown(group, { key: 'End' })
    expect(onChange.mock.calls.map((call) => call[0])).toEqual([1, 5, 1, 6])
  })
})
