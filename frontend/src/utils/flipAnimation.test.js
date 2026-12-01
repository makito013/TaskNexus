import { describe, it, expect, vi, afterEach } from 'vitest'
import { ENTER_OFFSET_PX, flip, prefersReducedMotion } from './flipAnimation.js'

const reduced = (matches) => vi.stubGlobal('matchMedia', (query) => ({ matches: matches && query.includes('prefers-reduced-motion'), media: query }))
const element = () => ({ animate: vi.fn(() => ({ id: 'animation' })) })

afterEach(() => vi.unstubAllGlobals())

describe('flip', () => {
  it('slides an element from where it was to where it is, by the difference of the two positions', () => {
    reduced(false)
    const node = element()

    const animation = flip(node, 300, 180)

    expect(animation).toEqual({ id: 'animation' })
    const [keyframes, options] = node.animate.mock.calls[0]
    expect(keyframes).toEqual([{ transform: 'translateY(120px)' }, { transform: 'translateY(0)' }])
    expect(options).toMatchObject({ duration: 220 })
  })

  it('rises a new element (no "before") while it fades in', () => {
    reduced(false)
    const node = element()

    flip(node, null, 100)

    expect(node.animate.mock.calls[0][0]).toEqual([
      { transform: `translateY(${ENTER_OFFSET_PX}px)`, opacity: 0 },
      { transform: 'translateY(0)', opacity: 1 },
    ])
  })

  it('does nothing when the element did not move', () => {
    reduced(false)
    const node = element()

    expect(flip(node, 100, 100.4)).toBeNull()
    expect(node.animate).not.toHaveBeenCalled()
  })

  it('does nothing with prefers-reduced-motion: the final state is already on the screen', () => {
    reduced(true)
    const node = element()

    expect(prefersReducedMotion()).toBe(true)
    expect(flip(node, 300, 100)).toBeNull()
    expect(flip(node, null, 100)).toBeNull()
    expect(node.animate).not.toHaveBeenCalled()
  })

  it('does nothing without Web Animations support or without an element', () => {
    reduced(false)

    expect(flip({}, 300, 100)).toBeNull()
    expect(flip(null, 300, 100)).toBeNull()
  })
})
