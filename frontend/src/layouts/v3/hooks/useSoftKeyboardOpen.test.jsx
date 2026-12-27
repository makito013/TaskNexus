import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { act, renderHook } from '@testing-library/react'
import { installFakeVisualViewport } from '../../../test/fakeVisualViewport.js'
import { useSoftKeyboardOpen } from './useSoftKeyboardOpen.js'

describe('useSoftKeyboardOpen', () => {
  let fake
  beforeEach(() => { fake = installFakeVisualViewport({ height: window.innerHeight }) })
  afterEach(() => fake.restore())

  const change = (patch, type = 'resize') => act(() => {
    fake.vv.set(patch)
    fake.vv.fire(type)
  })

  it('follows the visible height, on either event of the browser', () => {
    const { result } = renderHook(() => useSoftKeyboardOpen())
    expect(result.current).toBe(false)
    change({ height: window.innerHeight / 2 })
    expect(result.current).toBe(true)
    change({ height: window.innerHeight }, 'scroll')
    expect(result.current).toBe(false)
  })

  it('does not take a zoomed page for a keyboard', () => {
    const { result } = renderHook(() => useSoftKeyboardOpen())
    change({ height: window.innerHeight / 2, scale: 2 })
    expect(result.current).toBe(false)
  })

  it('is false without the API, and stops listening on unmount', () => {
    const { unmount } = renderHook(() => useSoftKeyboardOpen())
    unmount()
    expect(fake.vv.listenerCount('resize') + fake.vv.listenerCount('scroll')).toBe(0)
    fake.restore()
    expect(renderHook(() => useSoftKeyboardOpen()).result.current).toBe(false)
  })
})
