import { describe, it, expect } from 'vitest'
import { createChatState, reduceChat, reduceChatEvents } from './chatEvents.js'

const KEY = 'p::claude::abc123'
let nextSeq = 1000
const ev = (type, payload = {}, seq = ++nextSeq) => ({ type, session_key: KEY, seq, ts: 1000 + seq, ...payload })
const live = (type, payload = {}) => ({ type, session_key: KEY, seq: null, ts: 5000, ...payload })
const fold = (events, state = createChatState()) => reduceChatEvents(state, events)

const sent = (clientMsgId, text, extra = {}) => ev('message.user', { client_msg_id: clientMsgId, message_id: `id-${clientMsgId}`, text, origin: 'ui', delivery: 'sent', ...extra })
const queuedEvent = (clientMsgId, text) => sent(clientMsgId, text, { delivery: 'queued' })
const turnEnded = (extra = {}) => ev('turn.ended', { subtype: 'success', is_error: false, terminal_reason: 'end_turn', ...extra })
const afterReplay = (state) => reduceChat(state, live('replay.complete', { last_seq: state.lastSeq }))
const texts = (list) => list.filter((item) => item.kind === 'user').map((item) => [item.text, item.status])

describe('local.send while a turn runs', () => {
  it('shows the message as waiting at once, in send order, and the echo confirms it in place', () => {
    let state = fold([sent('c1', 'first')])
    state = fold([
      { type: 'local.send', client_msg_id: 'c2', request_id: 'q-c2', text: 'second' },
      { type: 'local.send', client_msg_id: 'c3', request_id: 'q-c3', text: 'third' },
    ], state)

    expect(state.queue.map((item) => [item.text, item.status, item.pending])).toEqual([['second', 'queued', true], ['third', 'queued', true]])
    expect(state.messages).toHaveLength(1)

    state = fold([queuedEvent('c2', 'second')], state)

    expect(state.queue.map((item) => [item.text, item.pending, item.messageId])).toEqual([['second', undefined, 'id-c2'], ['third', true, null]])
    expect(state.turn.running).toBe(true)
  })

  it('goes straight to the thread when nothing runs and nothing waits (as before)', () => {
    const state = fold([{ type: 'local.send', client_msg_id: 'c1', request_id: 'q-c1', text: 'hi' }])

    expect(state.queue).toEqual([])
    expect(texts(state.messages)).toEqual([['hi', 'sending']])
  })

  it('keeps sending to the queue while messages wait, even between two turns', () => {
    let state = fold([sent('c1', 'a'), queuedEvent('c2', 'b'), turnEnded()])
    expect(state.turn.running).toBe(true) // the queue is not empty: not idle

    state = fold([{ type: 'local.send', client_msg_id: 'c3', request_id: 'q-c3', text: 'c' }], state)

    expect(state.queue.map((item) => item.text)).toEqual(['b', 'c'])
  })
})

describe('message.user with delivery', () => {
  it('queued does not touch the clock of the running turn', () => {
    const state = fold([sent('c1', 'first')])
    const startedAt = state.turn.startedAt

    const next = fold([queuedEvent('c2', 'second')], state)

    expect(next.turn.startedAt).toBe(startedAt)
    expect(next.queue.map((item) => item.text)).toEqual(['second'])
    expect(next.messages).toHaveLength(1)
  })

  it('sent, or no delivery at all (an old log), behaves as before and carries no queue', () => {
    const old = fold([ev('message.user', { client_msg_id: 'c1', text: 'old', origin: 'ui' })])
    const modern = fold([sent('c2', 'new')])

    expect(old.queue).toEqual([])
    expect(texts(old.messages)).toEqual([['old', 'sent']])
    expect(texts(modern.messages)).toEqual([['new', 'sent']])
    expect(old.turn.running).toBe(true)
  })

  it('a sent echo of a message the screen thought would wait moves it to the thread', () => {
    let state = fold([sent('c1', 'first')])
    state = fold([{ type: 'local.send', client_msg_id: 'c2', request_id: 'q-c2', text: 'second' }], state)

    state = fold([sent('c2', 'second')], state)

    expect(state.queue).toEqual([])
    expect(texts(state.messages)).toEqual([['first', 'sent'], ['second', 'sent']])
  })

  it('a queued echo of a message the screen showed as sending moves it from the thread to the queue', () => {
    let state = fold([{ type: 'local.send', client_msg_id: 'c1', request_id: 'q-c1', text: 'hi' }])
    expect(state.queue).toEqual([])

    state = fold([queuedEvent('c1', 'hi')], state)

    expect(state.messages).toEqual([])
    expect(state.queue.map((item) => item.text)).toEqual(['hi'])
  })
})

describe('message.dequeued', () => {
  it('moves the message to the end of the thread at the event and starts the clock of a new turn', () => {
    let state = fold([sent('c1', 'first'), queuedEvent('c2', 'second'), live('message.delta', { message_id: 'm1', text: 'x' })])
    state = fold([ev('message.assistant', { message_id: 'm1', blocks: [{ type: 'text', text: 'answer' }] }), turnEnded()], state)
    expect(state.queue).toHaveLength(1)

    state = fold([ev('message.dequeued', { message_id: 'id-c2' })], state)

    expect(state.queue).toEqual([])
    expect(texts(state.messages)).toEqual([['first', 'sent'], ['second', 'sent']])
    expect(state.messages.map((item) => item.kind)).toEqual(['user', 'agent', 'user'])
    expect(state.turn.running).toBe(true)
  })

  it('is never idle between the end of a turn and the dequeue of the next message', () => {
    let state = fold([sent('c1', 'first'), queuedEvent('c2', 'second')])

    state = fold([turnEnded()], state)

    expect(state.turn.running).toBe(true)
    expect(state.lastTurn).toMatchObject({ isError: false })
    state = fold([ev('message.dequeued', { message_id: 'id-c2' }), turnEnded()], state)
    expect(state.turn.running).toBe(false)
  })

  it('does not depend on the dequeue being right after the turn end (an init may come between)', () => {
    let state = fold([sent('c1', 'first'), queuedEvent('c2', 'second'), turnEnded()])

    state = fold([ev('session.started', { model: 'haiku' }), ev('message.dequeued', { message_id: 'id-c2' })], state)

    expect(state.queue).toEqual([])
    expect(texts(state.messages)).toEqual([['first', 'sent'], ['second', 'sent']])
  })

  it('ignores an id it never saw but still counts as the start of a turn', () => {
    const state = fold([ev('message.dequeued', { message_id: 'never-seen' })])

    expect(state.queue).toEqual([])
    expect(state.messages).toEqual([])
    expect(state.turn.running).toBe(true)
  })
})

describe('message.discarded', () => {
  const withThree = () => fold([sent('c1', 'running'), queuedEvent('c2', 'one'), queuedEvent('c3', 'two'), queuedEvent('c4', 'three')])

  it('moves the items to the thread as discarded and adds ONE divider for the event', () => {
    const base = withThree()
    const state = fold([ev('message.discarded', { message_ids: ['id-c2', 'id-c3', 'id-c4'], reason: 'interrupted' })], base)

    expect(state.queue).toEqual([])
    const discarded = state.messages.filter((item) => item.status === 'discarded')
    expect(discarded.map((item) => [item.text, item.discardReason])).toEqual([['one', 'interrupted'], ['two', 'interrupted'], ['three', 'interrupted']])
    const dividers = state.messages.filter((item) => item.kind === 'divider')
    expect(dividers).toEqual([expect.objectContaining({ variant: 'queue_discarded', reason: 'interrupted', count: 3 })])
  })

  it('the interrupted turn that ends right after does not add the divider "interrupted" again', () => {
    let state = fold([{ type: 'local.interrupt' }], withThree())
    state = fold([ev('message.discarded', { message_ids: ['id-c2', 'id-c3', 'id-c4'], reason: 'interrupted' })], state)

    state = fold([turnEnded({ is_error: true, terminal_reason: 'aborted_streaming' })], state)

    expect(state.messages.filter((item) => item.kind === 'divider').map((item) => item.variant)).toEqual(['queue_discarded'])
    expect(state.turn.running).toBe(false)
  })

  it('an interrupt with an empty queue still gets the usual divider', () => {
    let state = fold([sent('c1', 'running'), { type: 'local.interrupt' }])

    state = fold([turnEnded({ is_error: true, terminal_reason: 'aborted_streaming' })], state)

    expect(state.messages.filter((item) => item.kind === 'divider').map((item) => item.variant)).toEqual(['interrupted'])
  })

  it('a message sent after the click, while the turn is still ending, waits and runs after it', () => {
    let state = fold([{ type: 'local.interrupt' }], withThree())
    state = fold([ev('message.discarded', { message_ids: ['id-c2', 'id-c3', 'id-c4'], reason: 'interrupted' })], state)
    state = fold([{ type: 'local.send', client_msg_id: 'c5', request_id: 'q-c5', text: 'after' }, queuedEvent('c5', 'after')], state)

    state = fold([turnEnded({ is_error: true, terminal_reason: 'aborted_streaming' })], state)

    expect(state.turn.running).toBe(true) // 'after' still waits
    expect(state.queue.map((item) => item.text)).toEqual(['after'])
  })

  it('a message the server discards after it was already dequeued (the process refused it) is marked in place', () => {
    let state = fold([sent('c1', 'running'), queuedEvent('c2', 'doomed'), turnEnded(), ev('message.dequeued', { message_id: 'id-c2' })])

    state = fold([ev('message.discarded', { message_ids: ['id-c2'], reason: 'closed' })], state)

    expect(state.messages.find((item) => item.text === 'doomed')).toMatchObject({ status: 'discarded', discardReason: 'closed' })
    expect(state.messages.filter((item) => item.text === 'doomed')).toHaveLength(1)
  })

  it('a refused dispatch keeps its own reason (the process is alive, the chat is not closed)', () => {
    let state = fold([sent('c1', 'running'), queuedEvent('c2', 'doomed'), turnEnded(), ev('message.dequeued', { message_id: 'id-c2' })])

    state = fold([ev('message.discarded', { message_ids: ['id-c2'], reason: 'dispatch_failed' })], state)

    expect(state.messages.find((item) => item.text === 'doomed')).toMatchObject({ status: 'discarded', discardReason: 'dispatch_failed' })
    expect(state.messages.find((item) => item.kind === 'divider')).toMatchObject({ variant: 'queue_discarded', reason: 'dispatch_failed', count: 1 })
  })

  it('an unknown reason is read as an interrupt, as before', () => {
    const base = fold([sent('c1', 'r'), queuedEvent('c2', 'q')])
    const state = fold([ev('message.discarded', { message_ids: ['id-c2'], reason: 'something_new' })], base)

    expect(state.messages.find((item) => item.kind === 'divider')).toMatchObject({ reason: 'interrupted' })
  })

  it('closed gets its own reason and count', () => {
    const base = fold([sent('c1', 'r'), queuedEvent('c2', 'q')])
    const state = fold([ev('message.discarded', { message_ids: ['id-c2'], reason: 'closed' })], base)

    expect(state.messages.find((item) => item.kind === 'divider')).toMatchObject({ variant: 'queue_discarded', reason: 'closed', count: 1 })
  })
})

describe('command.rejected', () => {
  it('queue_full leaves the bubble as "Não enviada" and hands the text out for the session to give back', () => {
    let state = fold([sent('c1', 'running')])
    state = fold([{ type: 'local.send', client_msg_id: 'c2', request_id: 'q-c2', text: 'my long draft' }], state)

    state = fold([live('command.rejected', { request_id: 'q-c2', code: 'queue_full', message: 'queue_full' })], state)

    expect(state.queue).toEqual([])
    expect(state.rejected).toMatchObject({ code: 'queue_full', requestId: 'q-c2', text: 'my long draft', clientMsgId: 'c2' })
    expect(state.messages.find((item) => item.text === 'my long draft')).toMatchObject({ status: 'failed', errorCode: 'queue_full' })
  })

  it('queue_full for a message the screen showed as sending (it thought the chat idle) does the same', () => {
    let state = fold([{ type: 'local.send', client_msg_id: 'c1', request_id: 'q-c1', text: 'draft' }])

    state = fold([live('command.rejected', { request_id: 'q-c1', code: 'queue_full' })], state)

    expect(state.messages).toEqual([expect.objectContaining({ text: 'draft', status: 'failed', errorCode: 'queue_full' })])
    expect(state.rejected.text).toBe('draft')
  })

  it('local.refusal_returned takes that refused bubble away and nothing else', () => {
    let state = fold([sent('c1', 'running')])
    state = fold([
      { type: 'local.send', client_msg_id: 'c2', request_id: 'q-c2', text: 'refused' },
      { type: 'local.send', client_msg_id: 'c3', request_id: 'q-c3', text: 'still waiting' },
    ], state)
    state = fold([live('command.rejected', { request_id: 'q-c2', code: 'queue_full' })], state)

    state = fold([{ type: 'local.refusal_returned', client_msg_id: 'c2' }], state)

    expect(state.messages.map((item) => item.text)).toEqual(['running'])
    expect(state.queue.map((item) => item.text)).toEqual(['still waiting'])
    expect(fold([{ type: 'local.refusal_returned', client_msg_id: 'ghost' }], state)).toEqual(state)
  })

  it('another refusal of a waiting message leaves it in the thread as failed', () => {
    let state = fold([sent('c1', 'running')])
    state = fold([{ type: 'local.send', client_msg_id: 'c2', request_id: 'q-c2', text: 'x' }], state)

    state = fold([live('command.rejected', { request_id: 'q-c2', code: 'process_error' })], state)

    expect(state.queue).toEqual([])
    expect(state.messages.find((item) => item.text === 'x')).toMatchObject({ status: 'failed', errorCode: 'process_error' })
  })
})

describe('the socket drops', () => {
  it('a waiting message handed to a dead socket becomes "failed"; one still in the outbox keeps waiting', () => {
    let state = fold([sent('c1', 'running')])
    state = fold([
      { type: 'local.send', client_msg_id: 'c2', request_id: 'q-c2', text: 'gone' },
      { type: 'local.send', client_msg_id: 'c3', request_id: 'q-c3', text: 'kept' },
    ], state)

    state = fold([{ type: 'local.connection_lost', keep: ['q-c3'] }], state)

    expect(state.queue.map((item) => item.text)).toEqual(['kept'])
    expect(state.messages.find((item) => item.text === 'gone')).toMatchObject({ status: 'failed', errorCode: 'connection_lost' })
  })

  it('a confirmed queue survives the drop and the incremental reconnect untouched', () => {
    let state = fold([sent('c1', 'running'), queuedEvent('c2', 'one')])

    state = fold([{ type: 'local.connection_lost', keep: [] }], state)
    state = fold([live('session.state', { process: 'running', turn: 'running', queued: 1 }), live('replay.complete', { last_seq: state.lastSeq })], state)

    expect(state.queue.map((item) => item.text)).toEqual(['one'])
  })
})

describe('orphans of a backend that died (C14)', () => {
  it('discards them only when the server says stopped with nothing queued', () => {
    let state = fold([live('session.state', { process: 'stopped', turn: 'idle', queued: 0 }), sent('c1', 'running'), queuedEvent('c2', 'orphan')])
    expect(state.queue).toHaveLength(1) // the state came BEFORE the replay: nothing to judge yet

    state = afterReplay(state)

    expect(state.queue).toEqual([])
    expect(state.messages.find((item) => item.text === 'orphan')).toMatchObject({ status: 'discarded', discardReason: 'closed', localDiscard: true })
  })

  it('does not discard while the process runs, even when queued says 0 (the dispatch race)', () => {
    let state = fold([live('session.state', { process: 'running', turn: 'running', queued: 0 }), sent('c1', 'running'), queuedEvent('c2', 'next')])

    state = afterReplay(state)

    expect(state.queue.map((item) => item.text)).toEqual(['next'])
  })

  it('brings the message back as sent when the live dequeue arrives after the replay', () => {
    let state = fold([live('session.state', { process: 'running', turn: 'running', queued: 0 }), sent('c1', 'running'), queuedEvent('c2', 'next')])
    state = afterReplay(state)

    state = fold([ev('message.dequeued', { message_id: 'id-c2' })], state)

    expect(state.queue).toEqual([])
    expect(texts(state.messages)).toEqual([['running', 'sent'], ['next', 'sent']])
    expect(state.turn.running).toBe(true)
  })

  it('a locally discarded message comes back as sent when the server echoes it after all', () => {
    let state = fold([live('session.state', { process: 'stopped', turn: 'idle', queued: 0 }), sent('c1', 'running'), queuedEvent('c2', 'orphan')])
    state = afterReplay(state)
    expect(state.queue).toEqual([])

    state = fold([ev('message.dequeued', { message_id: 'id-c2' })], state)

    expect(state.messages.find((item) => item.text === 'orphan')).toMatchObject({ status: 'sent' })
    expect(state.messages.find((item) => item.text === 'orphan').localDiscard).toBeUndefined()
  })

  it('the server discard that follows a local one settles it and adds the divider', () => {
    let state = fold([sent('c1', 'running'), queuedEvent('c2', 'q')])
    state = fold([live('session.state', { process: 'stopped', turn: 'idle', queued: 0 })], afterReplay(state))
    expect(state.messages.find((item) => item.text === 'q')).toMatchObject({ status: 'discarded', localDiscard: true })

    state = fold([ev('message.discarded', { message_ids: ['id-c2'], reason: 'closed' })], state)

    const bubble = state.messages.find((item) => item.text === 'q')
    expect(bubble).toMatchObject({ status: 'discarded', discardReason: 'closed' })
    expect(bubble.localDiscard).toBeUndefined()
    expect(state.messages.filter((item) => item.variant === 'queue_discarded')).toHaveLength(1)
  })
})

describe('the conversation closes or resets', () => {
  it('status closed clears the queue into discarded bubbles', () => {
    const base = fold([sent('c1', 'r'), queuedEvent('c2', 'q')])
    const state = fold([live('status', { code: 'closed', reason: 'idle' })], base)

    expect(state.queue).toEqual([])
    expect(state.messages.find((item) => item.text === 'q')).toMatchObject({ status: 'discarded', discardReason: 'closed' })
    expect(state.turn.running).toBe(false)
  })

  it('session.reset clears the queue the same way', () => {
    const base = fold([sent('c1', 'r'), queuedEvent('c2', 'q')])
    const state = fold([ev('session.reset', {})], base)

    expect(state.queue).toEqual([])
    expect(state.messages.find((item) => item.text === 'q')).toMatchObject({ status: 'discarded' })
    expect(state.messages[state.messages.length - 1]).toMatchObject({ variant: 'reset' })
  })
})

describe('compatibility and idempotence', () => {
  it('the log of an old conversation (no delivery, no ids, unknown types) gives the state of today with an empty queue', () => {
    const state = fold([
      ev('message.user', { client_msg_id: 'c1', text: 'hello', origin: 'ui' }),
      ev('some.future.event', { x: 1 }),
      ev('message.assistant', { message_id: 'm1', blocks: [{ type: 'text', text: 'hi' }] }),
      turnEnded(),
    ])

    expect(state.queue).toEqual([])
    expect(state.messages.map((item) => item.kind)).toEqual(['user', 'agent'])
    expect(state.turn.running).toBe(false)
  })

  it('folding the same log twice changes nothing (seq idempotence)', () => {
    const log = [sent('c1', 'r'), queuedEvent('c2', 'q'), turnEnded(), ev('message.dequeued', { message_id: 'id-c2' })]
    const once = fold(log)

    expect(fold(log, once)).toEqual(once)
  })

  it('discarding with no ids does nothing', () => {
    const state = fold([sent('c1', 'r')])

    expect(fold([ev('message.discarded', { message_ids: [], reason: 'closed' })], state).messages).toEqual(state.messages)
  })
})

describe('an interrupt belongs to the turn it was made in', () => {
  it('the server saying the chat is idle forgets it, so the next turn can be interrupted', () => {
    let state = fold([live('session.state', { process: 'running', turn: 'running', queued: 0 }), live('replay.complete', { last_seq: 0 })])
    state = fold([sent('c1', 'running'), { type: 'local.interrupt' }], state)
    expect(state.turn.interrupting).toBe(true)

    state = fold([live('session.state', { process: 'running', turn: 'idle', queued: 0 })], state)

    expect(state.turn).toMatchObject({ running: false, interrupting: false })
  })
})
