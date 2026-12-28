import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { act, renderHook } from '@testing-library/react'
import { PET_IDS } from '../Pet/petShapes.js'
import { AssistantPrefsProvider, useAssistantPrefs } from './AssistantPrefsContext.jsx'
import { POSITION_KEY, writePlace } from './assistantGeometry.js'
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
    expect(readPrefs()).toEqual({ enabled: true, pet: 'auto', railStyle: 'robots' })
  })

  it.each(PET_IDS)('come back as they were written: %s', (pet) => {
    expect(writePrefs({ enabled: false, pet, railStyle: 'plain' })).toBe(true)
    expect(readPrefs()).toEqual({ enabled: false, pet, railStyle: 'plain' })
  })

  it.each([
    ['nope', { enabled: true, pet: 'auto', railStyle: 'robots' }],
    ['null', { enabled: true, pet: 'auto', railStyle: 'robots' }],
    ['{"enabled":"no","pet":"kan","railStyle":"plain"}', { enabled: true, pet: 'kan', railStyle: 'plain' }],
    ['{"enabled":false,"pet":"gone","railStyle":"tiles"}', { enabled: false, pet: 'auto', railStyle: 'robots' }],
  ])('fall back one by one when a value is not valid: %s', (raw, expected) => {
    window.localStorage.setItem(PREFS_KEY, raw)
    expect(readPrefs()).toEqual(expected)
  })

  it('a refused storage reads as the defaults and says that it kept nothing', () => {
    refuse('getItem')
    refuse('setItem')
    expect(readPrefs()).toEqual({ enabled: true, pet: 'auto', railStyle: 'robots' })
    expect(writePrefs({ enabled: false, pet: 'auto', railStyle: 'robots' })).toBe(false)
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

  it('keeps the plain menu when another choice changes, across a remount', () => {
    const first = mount()
    act(() => first.result.current.setRailStyle('plain'))
    act(() => first.result.current.setPet('navi'))
    act(() => first.result.current.setEnabled(false))
    first.unmount()
    expect(mount().result.current).toMatchObject({ enabled: false, pet: 'navi', railStyle: 'plain' })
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

  it('a change in an old tab keeps what another tab saved', () => {
    const { result } = mount()
    // The event of the other tab did not get here yet.
    writePrefs({ enabled: false, pet: 'auto' })
    act(() => result.current.setPet('kan'))
    expect(result.current).toMatchObject({ enabled: false, pet: 'kan' })
    expect(readPrefs()).toEqual({ enabled: false, pet: 'kan', railStyle: 'robots' })
    writePrefs({ enabled: true, pet: 'fin' })
    act(() => result.current.setEnabled(false))
    expect(readPrefs()).toEqual({ enabled: false, pet: 'fin', railStyle: 'robots' })
  })

  it('follows what another tab saves, and a cleared storage', () => {
    const { result } = mount()
    const tell = (key) => act(() => { window.dispatchEvent(new StorageEvent('storage', { key })) })
    writePrefs({ enabled: false, pet: 'navi' })
    tell(PREFS_KEY)
    writePlace({ x: 0.3, y: 0.4 })
    tell(POSITION_KEY)
    expect(result.current).toMatchObject({ enabled: false, pet: 'navi', place: { x: 0.3, y: 0.4 }, unsaved: false })
    window.localStorage.clear()
    tell(null)
    expect(result.current).toMatchObject({ enabled: true, pet: 'auto', place: null })
  })

  it('what the browser refused to keep survives the next change and the news of another tab', () => {
    const { result } = mount()
    const denied = refuse('setItem')
    act(() => result.current.setEnabled(false))
    act(() => result.current.setPlace({ x: 0, y: 0 }))
    act(() => result.current.setPet('fin'))
    expect(result.current).toMatchObject({ enabled: false, pet: 'fin', unsaved: true })
    denied.mockRestore()
    writePrefs({ enabled: true, pet: 'kan' })
    act(() => { window.dispatchEvent(new StorageEvent('storage', { key: null })) })
    expect(result.current).toMatchObject({ enabled: false, pet: 'fin', place: { x: 0, y: 0 }, unsaved: true })
  })

  it('a storage that stops being read changes nothing but the choice made', () => {
    writePrefs({ enabled: false, pet: 'kan' })
    const { result } = mount()
    refuse('getItem')
    refuse('setItem')
    act(() => result.current.setPet('fin'))
    expect(result.current).toMatchObject({ enabled: false, pet: 'fin', unsaved: true })
  })

  it('without a provider everything is at its default and nothing changes', () => {
    const { result } = renderHook(() => useAssistantPrefs())
    act(() => result.current.setEnabled(false))
    expect(result.current).toMatchObject({ enabled: true, pet: 'auto', place: null })
  })
})
