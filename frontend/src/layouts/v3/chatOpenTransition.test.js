import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { endChatOpenTransition, openChatWithTransition } from './chatOpenTransition.js'

const TO = '/projects/chat/a'
const PROJECTS = '<div class="v3-main-column"><div class="v3-ws-chats"><div class="v3-folders__sheet"></div></div></div>'
const CHAT = '<div class="v3-main-column"><nav class="v3-chat-list"></nav><div class="v3-chat-panel"></div></div>'
const CHAT_ALONE = '<div class="v3-main-column"><div class="v3-chat-panel"></div></div>'
const VISIBLE = { left: 84, top: 0, bottom: 600, width: 800, height: 600 }

const root = document.documentElement
const mode = () => root.getAttribute('data-v3-chat-open')
const show = (html) => { document.body.innerHTML = html }

let transitions
let media
let boxes

// jsdom has no View Transitions and no layout: the API is a fake that the test ends, and the boxes are given.
// As in the browser, the callback runs later, also after a skip.
function installApi({ ready = () => Promise.resolve() } = {}) {
  document.startViewTransition = vi.fn((callback) => {
    let end
    let fail
    const finished = new Promise((resolve, reject) => { end = resolve; fail = reject })
    const transition = { ready: ready(), finished, end, fail, skipTransition: vi.fn(() => end()) }
    transitions.push(transition)
    queueMicrotask(callback)
    return transition
  })
}
const settle = () => vi.advanceTimersByTimeAsync(0)
const open = async (swap = () => show(CHAT), to = TO) => {
  openChatWithTransition(swap, to)
  await settle()
}

beforeEach(() => {
  vi.useFakeTimers()
  transitions = []
  media = []
  boxes = {}
  vi.stubGlobal('matchMedia', (query) => ({ matches: media.some((part) => query.includes(part)) }))
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function measure() {
    const selector = Object.keys(boxes).find((candidate) => this.matches(candidate))
    return selector ? boxes[selector] : VISIBLE
  })
  show(PROJECTS)
  installApi()
})

afterEach(async () => {
  endChatOpenTransition()
  await settle()
  delete document.startViewTransition
  document.body.innerHTML = ''
  root.removeAttribute('style')
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

describe('when it swaps the screen at once', () => {
  const swapsAtOnce = () => {
    const swap = vi.fn()
    openChatWithTransition(swap, TO)
    expect(swap).toHaveBeenCalledTimes(1)
    expect(transitions).toHaveLength(0)
    expect(mode()).toBeNull()
    expect(root.getAttribute('style')).toBeNull()
  }

  it('the browser has no View Transitions', () => {
    delete document.startViewTransition
    swapsAtOnce()
  })

  it('the person asked for reduced motion', () => {
    media = ['prefers-reduced-motion']
    swapsAtOnce()
  })

  it('there is no list on the screen', () => {
    show('<div class="v3-main-column"></div>')
    swapsAtOnce()
  })

  it('the list is out of the visible part of the column', () => {
    boxes['.v3-folders__sheet'] = { left: 84, top: 700, bottom: 900, width: 800, height: 200 }
    swapsAtOnce()
  })

  it('"Gerenciar pastas" covers the list', () => {
    show(`${PROJECTS}<div class="v3-manage"></div>`)
    swapsAtOnce()
  })
})

describe('when it animates', () => {
  it('swaps the screen inside the callback, with the visible part of the list measured before', async () => {
    boxes['.v3-folders__sheet'] = { left: 100, top: -150, bottom: 900, width: 700, height: 1050 }
    const swap = vi.fn(() => {
      expect(mode()).toBe('inline')
      expect(root.style.getPropertyValue('--v3-chat-open-x')).toBe('100px')
      expect(root.style.getPropertyValue('--v3-chat-open-y')).toBe('0px')
      expect(root.style.getPropertyValue('--v3-chat-open-width')).toBe('700px')
      expect(root.style.getPropertyValue('--v3-chat-open-height')).toBe('600px')
      expect(root.style.getPropertyValue('--v3-chat-open-shift')).toBe('-150px')
      expect(root.style.getPropertyValue('--v3-chat-open-edge')).toBe('84px')
      show(CHAT)
    })
    openChatWithTransition(swap, TO)
    expect(swap).not.toHaveBeenCalled()
    await settle()
    expect(swap).toHaveBeenCalledTimes(1)
  })

  it.each([
    ['inline', 'the chats column is on the new screen', CHAT, []],
    ['exit', 'it is not', CHAT_ALONE, []],
    ['phone', 'the window is a phone', CHAT, ['max-width: 767px']],
  ])('is "%s" when %s', async (name, _when, html, queries) => {
    media = queries
    await open(() => show(html))
    expect(mode()).toBe(name)
  })

  it('is "exit" when the chats column has no box', async () => {
    boxes['.v3-chat-list'] = { left: 0, top: 0, bottom: 0, width: 0, height: 0 }
    await open()
    expect(mode()).toBe('exit')
  })

  it.each([
    ['ends', (transition) => transition.end()],
    ['fails', (transition) => transition.fail(new Error('swap failed'))],
  ])('cleans only what is its own when it %s', async (_name, finish) => {
    root.style.setProperty('--v3-toast-room', '249px')
    await open()
    finish(transitions[0])
    await settle()
    expect(mode()).toBeNull()
    expect(root.getAttribute('style')).toBe('--v3-toast-room: 249px;')
    await vi.advanceTimersByTimeAsync(5000)
    expect(transitions[0].skipTransition).not.toHaveBeenCalled()
  })

  it('a rejected `ready` does not stop the swap', async () => {
    installApi({ ready: () => Promise.reject(new Error('skipped')) })
    const swap = vi.fn()
    await open(swap)
    expect(swap).toHaveBeenCalledTimes(1)
  })

  it('is ended by the timer, the duration plus 200ms after the swap', async () => {
    root.style.setProperty('--v3-dur-slow', '300ms')
    await open()
    await vi.advanceTimersByTimeAsync(499)
    expect(transitions[0].skipTransition).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    expect(transitions[0].skipTransition).toHaveBeenCalledTimes(1)
    expect(mode()).toBeNull()
  })
})

describe('a new screen change while the opening is running', () => {
  it.each([
    ['the browser back', () => window.dispatchEvent(new PopStateEvent('popstate'))],
    ['another navigation', () => endChatOpenTransition()],
  ])('ends the pictures at once on %s and leaves nothing of its own behind', async (_name, change) => {
    root.style.setProperty('--v3-toast-room', '249px')
    const swap = vi.fn()
    await open(swap)
    expect(swap).toHaveBeenCalledTimes(1)
    expect(mode()).not.toBeNull()
    expect(transitions[0].skipTransition).not.toHaveBeenCalled()

    change()
    await settle()
    expect(transitions[0].skipTransition).toHaveBeenCalledTimes(1)
    expect(mode()).toBeNull()
    expect(root.getAttribute('style')).toBe('--v3-toast-room: 249px;')
  })

  it('no longer reacts to the browser back after it ended', async () => {
    await open()
    transitions[0].end()
    await settle()
    window.dispatchEvent(new PopStateEvent('popstate'))
    expect(transitions[0].skipTransition).not.toHaveBeenCalled()
  })

  it.each([
    ['the browser back', () => window.dispatchEvent(new PopStateEvent('popstate'))],
    ['another navigation', () => endChatOpenTransition()],
  ])('%s before the swap cancels it', async (_name, change) => {
    const swap = vi.fn()
    openChatWithTransition(swap, TO)
    change()
    await settle()
    expect(swap).not.toHaveBeenCalled()
    expect(mode()).toBeNull()
  })

  it('of two openings in the same tick only the last one swaps, and its pictures stay', async () => {
    const first = vi.fn()
    const second = vi.fn(() => show(CHAT))
    openChatWithTransition(first, TO)
    openChatWithTransition(second, '/projects/chat/b')
    await settle()
    expect(first).not.toHaveBeenCalled()
    expect(second).toHaveBeenCalledTimes(1)
    expect(mode()).toBe('inline')
    expect(transitions[1].skipTransition).not.toHaveBeenCalled()
  })
})
