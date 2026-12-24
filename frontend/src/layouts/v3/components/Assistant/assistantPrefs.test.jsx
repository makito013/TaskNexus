import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { act, renderHook } from '@testing-library/react'
import { PET_IDS } from '../Pet/petShapes.js'
import { AssistantPrefsProvider, useAssistantPrefs } from './AssistantPrefsContext.jsx'
import { POSITION_KEY } from './assistantGeometry.js'
import { PREFS_KEY, readPrefs, writePrefs } from './assistantPrefs.js'

const refuse = (method) => vi.spyOn(Storage.prototype, method).mockImplementation(() => { throw new Error('denied') })
const mount = () => renderHook(() => useAssistantPrefs(), { wrapper: AssistantPrefsProvider })

beforeEach(() => window.localStorage.clear())
afterEach(() => {
  vi.restoreAllMocks()
  window.localStorage.clear()
})

describe('the stored preferences', () => {
  it('an empty storage is an assistant that is on, with the robot of the open module', () => {
    expect(readPrefs()).toEqual({ enabled: true, pet: 'auto' })
  })

  it.each(PET_IDS)('come back as they were written: %s', (pet) => {
    expect(writePrefs({ enabled: false, pet })).toBe(true)
    expect(readPrefs()).toEqual({ enabled: false, pet })
  })

  it.each([
    ['nope', { enabled: true, pet: 'auto' }],
    ['null', { enabled: true, pet: 'auto' }],
    ['{"enabled":"no","pet":"kan"}', { enabled: true, pet: 'kan' }],
    ['{"enabled":false,"pet":"gone"}', { enabled: false, pet: 'auto' }],
  ])('fall back one by one when a value is not valid: %s', (raw, expected) => {
    window.localStorage.setItem(PREFS_KEY, raw)
    expect(readPrefs()).toEqual(expected)
  })

  it('a refused storage reads as the defaults and says that it kept nothing', () => {
    refuse('getItem')
    refuse('setItem')
    expect(readPrefs()).toEqual({ enabled: true, pet: 'auto' })
    expect(writePrefs({ enabled: false, pet: 'auto' })).toBe(false)
  })
})

describe('the provider', () => {
  it('keeps each choice without touching the others, across a remount', () => {
    const first = mount()
    act(() => first.result.current.setEnabled(false))
    act(() => first.result.current.setPet('navi'))
    act(() => first.result.current.setPlace({ x: 0.1, y: 0.2 }))
    first.unmount()
    expect(mount().result.current).toMatchObject({ enabled: false, pet: 'navi', place: { x: 0.1, y: 0.2 }, unsaved: false })
  })

  it('goes back to the default place and forgets the saved one', () => {
    const { result } = mount()
    act(() => result.current.setPlace({ x: 0, y: 0 }))
    act(() => result.current.resetPlace())
    expect(result.current.place).toBeNull()
    expect(window.localStorage.getItem(POSITION_KEY)).toBeNull()
  })

  it('a refused choice holds, and stays marked until that same choice is kept', () => {
    const { result } = mount()
    const denied = refuse('setItem')
    act(() => result.current.setPet('fin'))
    expect(result.current).toMatchObject({ pet: 'fin', unsaved: true })
    denied.mockRestore()
    act(() => result.current.setPlace({ x: 0, y: 0 }))
    expect(result.current.unsaved).toBe(true)
    act(() => result.current.setPet('fin'))
    expect(result.current.unsaved).toBe(false)
  })

  it('without a provider everything is at its default and nothing changes', () => {
    const { result } = renderHook(() => useAssistantPrefs())
    act(() => result.current.setEnabled(false))
    expect(result.current).toMatchObject({ enabled: true, pet: 'auto', place: null })
  })
})
