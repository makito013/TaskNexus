import { StrictMode, useEffect } from 'react'
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { act, cleanup, render, screen } from '@testing-library/react'
import StatusAnnouncer, { ANNOUNCEMENT_GAP_MS, ANNOUNCEMENT_HOLD_MS, useAnnounce } from './StatusAnnouncer.jsx'

const region = () => screen.getByRole('status')
const advance = (ms) => act(() => { vi.advanceTimersByTime(ms) })

function setup() {
  let announce = null
  function Capture() {
    announce = useAnnounce()
    return null
  }
  const view = render(<StatusAnnouncer><Capture /></StatusAnnouncer>)
  return { ...view, say: (...texts) => act(() => texts.forEach((text) => announce(text))) }
}

describe('StatusAnnouncer', () => {
  beforeEach(() => { vi.useFakeTimers() })
  afterEach(() => {
    cleanup()
    vi.useRealTimers()
  })

  it('has one empty region before anything is said, and keeps the same node', () => {
    const { say } = setup()
    const node = region()
    expect(node.textContent).toBe('')
    say('Um aviso.')
    advance(0)
    expect(region()).toBe(node)
    expect(node.textContent).toBe('Um aviso.')
    advance(ANNOUNCEMENT_HOLD_MS)
    expect(node.textContent).toBe('')
  })

  it('reads what is said in the same tick as one text', () => {
    const { say } = setup()
    say('Primeiro.', 'Segundo.')
    advance(0)
    expect(region().textContent).toBe('Primeiro. Segundo.')
  })

  it('makes a later text wait for its turn instead of erasing the one on the region', () => {
    const { say } = setup()
    say('Primeiro.')
    advance(0)
    advance(200)
    say('Segundo.')
    advance(0)
    expect(region().textContent).toBe('Primeiro.')
    advance(ANNOUNCEMENT_HOLD_MS - 200)
    advance(ANNOUNCEMENT_GAP_MS)
    expect(region().textContent).toBe('Segundo.')
  })

  it('empties the region between two equal texts, so the second is read too', () => {
    const { say } = setup()
    say('Igual.')
    advance(0)
    say('Igual.')
    advance(ANNOUNCEMENT_HOLD_MS)
    expect(region().textContent).toBe('')
    advance(ANNOUNCEMENT_GAP_MS)
    expect(region().textContent).toBe('Igual.')
  })

  it('ignores an empty text', () => {
    const { say } = setup()
    say('', undefined)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('says what a child announced on mount under StrictMode, and keeps working', () => {
    let announce = null
    function OnMount() {
      announce = useAnnounce()
      useEffect(() => { announce('Ao montar.') }, [])
      return null
    }
    render(<StrictMode><StatusAnnouncer><OnMount /></StatusAnnouncer></StrictMode>)
    advance(0)
    expect(region().textContent).toContain('Ao montar.')
    advance(ANNOUNCEMENT_HOLD_MS + ANNOUNCEMENT_GAP_MS)
    act(() => announce('Depois.'))
    advance(0)
    expect(region().textContent).toBe('Depois.')
  })

  it('leaves no timer behind when it unmounts', () => {
    const { say, unmount } = setup()
    say('Um.')
    advance(0)
    say('Dois.')
    unmount()
    expect(vi.getTimerCount()).toBe(0)
  })
})
