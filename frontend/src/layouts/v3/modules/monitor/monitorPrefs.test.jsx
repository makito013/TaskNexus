import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest'
import { render, screen, fireEvent, cleanup, act, renderHook } from '@testing-library/react'
import {
  ACTIVE_GRIDS_KEY, DEFAULT_PANELS_PER_ROW, MAX_ACTIVE_GRIDS, PANELS_PER_ROW_KEY, readActiveGrid, readPanelsPerRow,
  resetMonitorPrefsMemoryForTests, useActiveGrid, usePanelsPerRow, writeActiveGrid, writePanelsPerRow,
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

describe('monitorPrefs (the active grid of each source on THIS device, C26.2)', () => {
  const stored = () => JSON.parse(window.localStorage.getItem(ACTIVE_GRIDS_KEY))

  it('keeps one key with the active grid of each scope', () => {
    expect(readActiveGrid('automations')).toBeNull()
    writeActiveGrid('automations', 'g_1')
    writeActiveGrid('project:.w3', 'project:.w3')
    expect(stored()).toEqual({ automations: 'g_1', 'project:.w3': 'project:.w3' })
    expect(readActiveGrid('automations')).toBe('g_1')
    expect(readActiveGrid('project:.w3')).toBe('project:.w3')
    expect(readActiveGrid('project:other')).toBeNull()
  })

  it('writing a scope again moves it to the end', () => {
    writeActiveGrid('automations', 'g_1')
    writeActiveGrid('project:a', 'g_2')
    writeActiveGrid('automations', 'g_3')
    expect(Object.entries(stored())).toEqual([['project:a', 'g_2'], ['automations', 'g_3']])
  })

  it(`keeps at most ${MAX_ACTIVE_GRIDS} entries: the 65th one evicts the oldest`, () => {
    for (let index = 0; index < MAX_ACTIVE_GRIDS; index += 1) writeActiveGrid(`project:p${index}`, `g_${index}`)
    writeActiveGrid('project:p0', 'g_again')
    writeActiveGrid('automations', 'g_new')
    const keys = Object.keys(stored())
    expect(keys).toHaveLength(MAX_ACTIVE_GRIDS)
    expect(keys).not.toContain('project:p1')
    expect(keys.slice(-2)).toEqual(['project:p0', 'automations'])
    expect(readActiveGrid('project:p0')).toBe('g_again')
  })

  it('tolerates a stored value that is not a map of ids', () => {
    for (const raw of ['{not json', '["automations","g_1"]', 'null', '42', '{"automations": 7, "project:a": "g_2"}']) {
      window.localStorage.setItem(ACTIVE_GRIDS_KEY, raw)
      expect(readActiveGrid('automations')).toBeNull()
    }
    expect(readActiveGrid('project:a')).toBe('g_2')
    writeActiveGrid('automations', 'g_1')
    expect(stored()).toEqual({ 'project:a': 'g_2', automations: 'g_1' })
  })

  it('ignores a write without ids and never reads a key of the prototype', () => {
    writeActiveGrid('', 'g_1')
    writeActiveGrid('automations', null)
    expect(window.localStorage.getItem(ACTIVE_GRIDS_KEY)).toBeNull()
    expect(readActiveGrid('constructor')).toBeNull()
    expect(readActiveGrid('__proto__')).toBeNull()
  })

  it('a device that refuses the storage still keeps the choice for the session', () => {
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('quota') })
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new Error('denied') })
    writeActiveGrid('automations', 'g_1')
    expect(readActiveGrid('automations')).toBe('g_1')
  })

  it('a storage that reads but refuses to write does not bring the old choice back', () => {
    writeActiveGrid('automations', 'g_old')
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('quota') })
    writeActiveGrid('automations', 'g_new')
    expect(readActiveGrid('automations')).toBe('g_new')
  })

  it('the hook reads the scope, writes a choice and reads again when the scope changes', () => {
    writeActiveGrid('automations', 'g_1')
    writeActiveGrid('project:a', 'g_2')
    const { result, rerender } = renderHook(({ scope }) => useActiveGrid(scope), { initialProps: { scope: 'automations' } })
    expect(result.current[0]).toBe('g_1')
    act(() => result.current[1]('g_3'))
    expect(result.current[0]).toBe('g_3')
    expect(readActiveGrid('automations')).toBe('g_3')
    rerender({ scope: 'project:a' })
    expect(result.current[0]).toBe('g_2')
    rerender({ scope: 'project:empty' })
    expect(result.current[0]).toBeNull()
    act(() => result.current[1]('g_9'))
    expect(readActiveGrid('project:empty')).toBe('g_9')
    expect(readActiveGrid('automations')).toBe('g_3')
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
