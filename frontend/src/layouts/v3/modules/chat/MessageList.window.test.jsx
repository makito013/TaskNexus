import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import MessageList from './MessageList.jsx'

// What part of a long conversation is drawn, and what happens when the part before it enters (card 423). jsdom has no
// layout: this one puts the children of the thread one under the other, each as tall as `heightOf` says.
const VIEWPORT = 400
const TOP_BLOCK = 60
let heights
let observers

const threadNode = () => document.querySelector('.v3-chat-thread')
const heightOf = (node) => heights[node.getAttribute('data-item-id')] ?? 100
const contentNodes = () => {
  const list = [...document.querySelector('.v3-chat-log').children].flatMap((node) => (node.matches('.v3-chat-queue') ? [...node.querySelectorAll('article')] : [node]))
  return list.filter((node) => !node.matches('.v3-chat-turn, .v3-chat-turnmeta'))
}
const contentTop = (target) => {
  let top = document.querySelector('.v3-chat-older') ? TOP_BLOCK : 0
  for (const node of contentNodes()) {
    if (node === target) return top
    top += heightOf(node)
  }
  return top
}

beforeEach(() => {
  heights = {}
  observers = []
  vi.stubGlobal('ResizeObserver', class {
    constructor(callback) {
      this.callback = callback
      this.targets = []
      observers.push(this)
    }
    observe(target) { this.targets.push(target) }
    disconnect() { this.targets = [] }
  })
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function rect() {
    if (this === threadNode()) return { top: 0, bottom: VIEWPORT }
    const top = contentTop(this) - threadNode().scrollTop
    return { top, bottom: top + heightOf(this) }
  })
  vi.spyOn(Element.prototype, 'scrollHeight', 'get').mockImplementation(() => contentTop(null))
  vi.spyOn(Element.prototype, 'clientHeight', 'get').mockImplementation(() => VIEWPORT)
})
afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  delete HTMLElement.prototype.animate
})

const user = (n, extra = {}) => ({ id: `u${n}`, kind: 'user', clientMsgId: `u${n}`, text: `mensagem ${n}`, status: 'sent', ts: 1000, ...extra })
const agent = (n, parts = [{ type: 'text', text: `resposta ${n}` }]) => ({ id: `a${n}`, kind: 'agent', messageId: `a${n}`, parts, streaming: false })
const divider = (n) => ({ id: `d${n}`, kind: 'divider', variant: 'interrupted' })
const users = (count, from = 1) => Array.from({ length: count }, (_item, index) => user(from + index))
const idle = { running: false, startedAt: null, tool: null, interrupting: false }
const base = {
  toolsById: {}, cards: [], turn: idle, lastTurn: null, agentName: 'Claude', live: true,
  renderCard: (card) => <input aria-label={`cartão ${card.id} ${card.status}`} />,
}

const drawn = () => [...document.querySelectorAll('.v3-chat-log [data-item-id]')].map((node) => node.getAttribute('data-item-id'))
const range = (from, to) => Array.from({ length: to - from + 1 }, (_item, index) => `u${from + index}`)
const olderButton = () => screen.queryByRole('button', { name: 'Carregar mensagens anteriores' })
const beginning = () => screen.queryByText('Início da conversa')
const load = () => fireEvent.click(olderButton())
const scrollTo = (top) => {
  threadNode().scrollTop = top
  fireEvent.scroll(threadNode())
}
const screenTop = (id) => document.querySelector(`[data-item-id="${id}"]`).getBoundingClientRect().top
const resize = () => act(() => observers.filter((observer) => observer.targets.length > 0).forEach((observer) => observer.callback()))
const show = (props) => {
  const view = render(<MessageList {...base} {...props} />)
  return { ...view, update: (next) => view.rerender(<MessageList {...base} {...props} {...next} />) }
}

describe('what is drawn of a conversation', () => {
  it('a long one opens at its end with the last 50 messages, and each load draws 50 more, up to the first, none twice', () => {
    show({ messages: users(120) })
    expect(drawn()).toEqual(range(71, 120))
    expect(threadNode().scrollTop).toBe(threadNode().scrollHeight)

    load()
    expect(drawn()).toEqual(range(21, 120))
    expect(beginning()).toBeNull()
    load()
    expect(drawn()).toEqual(range(1, 120))
    expect(olderButton()).toBeNull()
    expect(beginning()).toBeTruthy()
  })

  it.each([49, 50])('one of %i messages has no button and no "Início da conversa", also after it grows', (count) => {
    const { update } = show({ messages: users(count) })
    expect(drawn()).toEqual(range(1, count))
    update({ messages: users(count + 20) })
    expect(drawn()).toEqual(range(1, count + 20))
    expect(olderButton()).toBeNull()
    expect(beginning()).toBeNull()
  })

  it('messages that arrive are added at the end and take none away from the top', () => {
    const { update } = show({ messages: users(80) })
    update({ messages: users(90) })
    expect(drawn()).toEqual(range(31, 90))
  })

  it('counts what is a bubble on screen: dividers and agent messages with nothing to show come along', () => {
    const extras = [divider(1), agent(1, []), agent(2, [{ type: 'text', text: '' }])]
    show({ messages: [...users(30), ...extras, ...users(30, 31)] })
    expect(drawn().filter((id) => id.startsWith('u'))).toEqual(range(11, 60))
    expect(screen.getByText('Turno interrompido.')).toBeTruthy()
  })

  it('with only notices above, they are drawn and there is no button', () => {
    show({ messages: [divider(1), ...users(50)] })
    expect(screen.getByText('Turno interrompido.')).toBeTruthy()
    expect(olderButton()).toBeNull()
  })

  it('when the first message drawn leaves the conversation, or moves to its end, the last 50 are drawn', () => {
    const { update } = show({ messages: users(80) })
    const without = users(80).filter((item) => item.id !== 'u31')
    update({ messages: without })
    expect(drawn()).toEqual([...range(30, 30), ...range(32, 80)])
    update({ messages: [...without.filter((item) => item.id !== 'u30'), user(30)] })
    expect(drawn()).toEqual([...range(32, 80), 'u30'])
    // and the new start is fixed too
    update({ messages: [...without.filter((item) => item.id !== 'u30'), user(30), user(81)] })
    expect(drawn()).toEqual([...range(32, 80), 'u30', 'u81'])
  })
})

describe('an opening cut short', () => {
  it('fixes the start only when the replay ends', () => {
    const { update } = show({ messages: users(60), live: false })
    expect(drawn()).toEqual(range(11, 60))
    update({ messages: users(200), live: true })
    expect(drawn()).toEqual(range(151, 200))
    update({ messages: users(210), live: true })
    expect(drawn()).toEqual(range(151, 210))
  })

  it('keeps the part someone is reading when the rest arrives', () => {
    const { update } = show({ messages: users(60), live: false })
    scrollTo(500)
    update({ messages: users(120), live: true })
    expect(drawn()).toEqual(range(11, 120))
    expect(threadNode().scrollTop).toBe(500)
  })

  it('older messages can be loaded before the replay ends', () => {
    show({ messages: users(120), live: false })
    load()
    expect(drawn()).toEqual(range(21, 120))
  })
})

describe('permission cards', () => {
  const tool = (id) => ({ type: 'tool', toolUseId: id })
  const conversation = [agent(1, [tool('t-old')]), ...users(60), agent(2, [tool('t-new')])]
  const card = (id, toolUseId, status = 'pending') => ({ id, toolUseId, status })
  const cardNode = (id) => document.querySelector(`[data-card-id="${id}"]`)
  const ownerOf = (id) => cardNode(id)?.closest('.v3-chat-turnblock')?.getAttribute('data-item-id') ?? null

  it('sits by its message when it is drawn, and at the end when it has none anywhere', () => {
    show({ messages: conversation, cards: [card('c1', 't-new'), card('c2', null), card('c3', 't-elsewhere', 'allowed')] })
    expect(ownerOf('c1')).toBe('a2')
    expect(ownerOf('c2')).toBeNull()
    expect(cardNode('c2').parentElement).toBe(screen.getByRole('log'))
    expect(cardNode('c3').parentElement).toBe(screen.getByRole('log'))
  })

  it('a pending one whose message is not drawn is at the end, and is the same node, focus and text, after that message is loaded', () => {
    const cards = [card('c1', 't-old')]
    const { update } = show({ messages: conversation, cards })
    const node = cardNode('c1')
    expect(node.parentElement).toBe(screen.getByRole('log'))
    const input = within(node).getByRole('textbox')
    input.focus()
    input.value = 'motivo'

    load()
    expect(drawn()[0]).toBe('a1')
    expect(cardNode('c1')).toBe(node)
    expect(document.activeElement).toBe(input)
    expect(input.value).toBe('motivo')

    update({ messages: conversation, cards: [card('c1', 't-old', 'allowed')] })
    expect(ownerOf('c1')).toBe('a1')
  })

  it('a resolved one whose message is not drawn is not drawn, until the message is loaded', () => {
    show({ messages: conversation, cards: [card('c1', 't-old', 'denied')] })
    expect(cardNode('c1')).toBeNull()
    load()
    expect(ownerOf('c1')).toBe('a1')
  })
})

describe('loading older messages while reading', () => {
  it('what is being read does not move, also when the new messages change height afterwards', () => {
    show({ messages: users(120) })
    scrollTo(230) // u71 went by, u72 is the first one visible
    const before = screenTop('u72')
    load()
    expect(screenTop('u72')).toBe(before)
    expect(threadNode().scrollTop).toBe(230 + 5000)

    heights.u30 = 340 // its code was coloured
    resize()
    expect(screenTop('u72')).toBe(before)
  })

  it('stops holding the place once the reader scrolls', () => {
    show({ messages: users(120) })
    scrollTo(0)
    load()
    fireEvent.scroll(threadNode()) // the scroll event of the correction itself is not the reader's
    heights.u30 = 200
    resize()
    expect(threadNode().scrollTop).toBe(5100)

    threadNode().scrollTop = 3000 // the browser moves first and tells later
    heights.u30 = 300
    resize()
    expect(threadNode().scrollTop).toBe(3000)
    expect(observers.every((observer) => observer.targets.length === 0)).toBe(true)
  })

  it('leaves the anchoring of the browser off only while it holds the place', () => {
    show({ messages: users(120) })
    scrollTo(0)
    load()
    expect(threadNode().style.overflowAnchor).toBe('none')
    scrollTo(3000)
    expect(threadNode().style.overflowAnchor).toBe('')
  })

  it('never pulls to the end nor offers "Novas mensagens", also next to the end; a new message still offers it', () => {
    heights = Object.fromEntries(range(71, 120).map((id) => [id, 8])) // the whole page almost fits
    const { update } = show({ messages: users(120) })
    scrollTo(0)
    expect(threadNode().scrollHeight - VIEWPORT).toBeLessThan(80)
    const before = screenTop('u71')
    load()
    expect(screenTop('u71')).toBe(before)
    expect(screen.queryByRole('button', { name: 'Novas mensagens ↓' })).toBeNull()

    scrollTo(1000)
    update({ messages: users(121) })
    expect(threadNode().scrollTop).toBe(1000)
    expect(screen.getByRole('button', { name: 'Novas mensagens ↓' })).toBeTruthy()
  })

  it('"Novas mensagens ↓" goes to the end and stays there', () => {
    const { update } = show({ messages: users(120) })
    scrollTo(0)
    load()
    update({ messages: users(121) })
    fireEvent.click(screen.getByRole('button', { name: 'Novas mensagens ↓' }))
    const end = threadNode().scrollTop
    expect(end).toBe(threadNode().scrollHeight)
    resize()
    expect(threadNode().scrollTop).toBe(end)
  })

  it('recent messages of the user that enter with the older ones do not slide in', () => {
    vi.stubGlobal('matchMedia', () => ({ matches: false }))
    const animate = vi.fn(() => ({}))
    Object.defineProperty(HTMLElement.prototype, 'animate', { configurable: true, writable: true, value: animate })
    const answers = Array.from({ length: 60 }, (_item, index) => agent(index + 1))
    show({ messages: [...users(3), ...answers], queue: [user(4, { status: 'queued' })] })
    load()
    expect(drawn().slice(0, 3)).toEqual(range(1, 3))
    expect(animate).not.toHaveBeenCalled()
  })

  it('slides nothing, neither then nor when the next message arrives', () => {
    vi.stubGlobal('matchMedia', () => ({ matches: false }))
    const animate = vi.fn(() => ({}))
    Object.defineProperty(HTMLElement.prototype, 'animate', { configurable: true, writable: true, value: animate })
    const { update } = show({ messages: users(120) })
    scrollTo(0)
    load()
    expect(animate).not.toHaveBeenCalled()
    heights.u30 = 340
    resize()

    update({ messages: users(121) })
    expect(animate).toHaveBeenCalledTimes(1) // the new one
    expect(animate.mock.contexts[0].getAttribute('data-item-id')).toBe('u121')
  })
})

describe('loading older messages with a keyboard or a screen reader', () => {
  const statuses = () => screen.getAllByRole('status').map((node) => node.textContent).filter(Boolean)

  it('the button comes before the log, inside the area that scrolls', () => {
    show({ messages: users(60) })
    const log = screen.getByRole('log')
    expect(log.contains(olderButton())).toBe(false)
    expect(threadNode().contains(olderButton())).toBe(true)
    expect(olderButton().compareDocumentPosition(log) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })

  it('the focus goes from the button to the message that was the first', () => {
    show({ messages: [...users(30), ...Array.from({ length: 50 }, (_item, index) => agent(index + 1))] })
    olderButton().focus()
    load()
    expect(document.activeElement).toBe(document.querySelector('[data-item-id="a1"] article'))
  })

  it('a focus that is elsewhere is left alone', () => {
    show({ messages: users(120) })
    load()
    expect(document.activeElement).toBe(document.body)
  })

  it('the log is quiet while they enter, and one sentence says it, again on each load', () => {
    vi.useFakeTimers()
    show({ messages: users(170) })
    const log = screen.getByRole('log')
    expect(statuses()).toEqual([])
    load()
    expect(log.getAttribute('aria-live')).toBe('off')
    expect(statuses()).toEqual(['Mensagens anteriores carregadas.'])
    act(() => { vi.advanceTimersByTime(500) })
    expect(log.getAttribute('aria-live')).toBe('polite')

    const said = screen.getByText('Mensagens anteriores carregadas.')
    load()
    expect(screen.getByText('Mensagens anteriores carregadas.')).not.toBe(said)
    load()
    expect(statuses()).toEqual(['Início da conversa.'])
  })
})
