import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { endChatOpenTransition, openChatWithTransition } from './chatOpenTransition.js'

// jsdom has no View Transitions and no layout: the API is a fake that the test ends, and the boxes are given.
function fakeTransition() {
  let end
  const transition = {
    ready: Promise.resolve(),
    finished: new Promise((resolve) => { end = resolve }),
    skipTransition: vi.fn(() => end()),
  }
  document.startViewTransition = vi.fn((callback) => {
    queueMicrotask(callback)
    return transition
  })
  return transition
}
const settle = () => new Promise((resolve) => { setTimeout(resolve, 0) })

describe('a new screen change while the opening is running', () => {
  beforeEach(() => {
    vi.stubGlobal('matchMedia', () => ({ matches: false }))
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockReturnValue({ left: 84, top: 0, bottom: 600, width: 800, height: 600 })
    document.body.innerHTML = '<div class="v3-main-column"><div class="v3-ws-chats"><div class="v3-folders__sheet"></div></div></div>'
  })
  afterEach(async () => {
    endChatOpenTransition()
    await settle()
    delete document.startViewTransition
    document.body.innerHTML = ''
    document.documentElement.removeAttribute('style')
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  it.each([
    ['the browser back', () => window.dispatchEvent(new PopStateEvent('popstate'))],
    ['another navigation', () => endChatOpenTransition()],
  ])('ends the pictures at once on %s and leaves nothing of its own behind', async (_name, change) => {
    const root = document.documentElement
    root.style.setProperty('--v3-toast-room', '249px')
    const transition = fakeTransition()
    const swap = vi.fn()

    openChatWithTransition(swap)
    await settle()
    expect(swap).toHaveBeenCalledTimes(1)
    expect(root.hasAttribute('data-v3-chat-open')).toBe(true)
    expect(transition.skipTransition).not.toHaveBeenCalled()

    change()
    await settle()
    expect(transition.skipTransition).toHaveBeenCalledTimes(1)
    expect(root.hasAttribute('data-v3-chat-open')).toBe(false)
    expect(root.getAttribute('style')).toBe('--v3-toast-room: 249px;')
  })

  it('no longer reacts to the browser back after it ended', async () => {
    const transition = fakeTransition()
    openChatWithTransition(() => {})
    await settle()
    transition.skipTransition()
    await settle()
    transition.skipTransition.mockClear()
    window.dispatchEvent(new PopStateEvent('popstate'))
    expect(transition.skipTransition).not.toHaveBeenCalled()
  })
})
