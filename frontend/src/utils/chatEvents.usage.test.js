import { describe, it, expect } from 'vitest'
import { createChatState, reduceChatEvents } from './chatEvents.js'

const KEY = 'p::claude::abc123'
// 2026-12-04 01:00 UTC = 2026-12-03 22:00 in São Paulo.
const T0 = Date.UTC(2026, 11, 4, 1, 0) / 1000
let nextSeq = 0
const ev = (type, payload = {}, seq = ++nextSeq) => ({ type, session_key: KEY, seq, ts: T0 + seq, ...payload })
const live = (type, payload = {}) => ({ type, session_key: KEY, seq: null, ts: T0 + 500, ...payload })
const fold = (events, state = createChatState()) => reduceChatEvents(state, events)

const LIMIT_TEXT = "You've hit your 5-hour limit · resets 2:10am (America/Sao_Paulo)"
const limitHit = () => [
  ev('message.user', { client_msg_id: 'c1', text: 'oi', origin: 'ui' }),
  ev('system.notice', { kind: 'synthetic', text: LIMIT_TEXT }),
  ev('turn.ended', { subtype: 'success', is_error: true, terminal_reason: 'api_error' }),
]
const okTurn = () => [
  ev('message.user', { client_msg_id: 'c2', text: 'de novo', origin: 'ui' }),
  ev('message.assistant', { message_id: 'm9', blocks: [{ type: 'text', text: 'pronto' }] }),
  ev('turn.ended', { subtype: 'success', is_error: false, terminal_reason: 'completed' }),
]

describe('usage limit (chat)', () => {
  it('keeps the limit and its reset instant instead of the generic error of the turn', () => {
    const state = fold(limitHit())

    expect(state.usageLimit).toEqual({
      window: '5-hour', resets: '2:10am', timeZone: 'America/Sao_Paulo', resetsAt: Date.UTC(2026, 11, 4, 5, 10), exact: false,
    })
    expect(state.messages.some((item) => item.kind === 'error')).toBe(false)
    expect(state.messages.at(-1)).toMatchObject({ kind: 'divider', variant: 'usage_limit' })
  })

  it('drops the limit once a turn ends without error', () => {
    const limited = fold(limitHit())
    const state = fold(okTurn(), limited)

    expect(state.usageLimit).toBeNull()
  })

  it('keeps the limit through a local command (/usage, /context: a turn with no model call)', () => {
    const limited = fold(limitHit())
    const state = fold([
      ev('message.user', { client_msg_id: 'c3', text: '/usage', origin: 'ui' }),
      ev('turn.ended', { subtype: 'success', is_error: false, terminal_reason: null, num_turns: 0 }),
    ], limited)

    expect(state.usageLimit).not.toBeNull()
  })

  it('shows the generic error again for a failure after the limit already reset, and drops the stale limit', () => {
    const limited = fold(limitHit()) // resets at 05:10 UTC
    const nextDay = Date.UTC(2026, 11, 5, 12, 0) / 1000
    const state = fold([
      { type: 'turn.ended', session_key: KEY, seq: ++nextSeq, ts: nextDay, subtype: 'success', is_error: true, terminal_reason: 'api_error' },
    ], limited)

    expect(state.messages.at(-1)).toMatchObject({ kind: 'error' })
    expect(state.usageLimit).toBeNull()
  })

  it('does not carry an exact reset instant that already passed into a new limit', () => {
    const past = Date.UTC(2026, 11, 3, 0, 0) / 1000
    let state = fold([live('rate_limit', { detail: { rate_limit_info: { status: 'rejected', resets_at: past } } })])
    state = fold(limitHit(), state)

    expect(state.usageLimit).toMatchObject({ resetsAt: Date.UTC(2026, 11, 4, 5, 10), exact: false })
  })

  it('still shows the generic error for a failure with no limit behind it', () => {
    const state = fold([ev('turn.ended', { subtype: 'success', is_error: true, terminal_reason: 'api_error' })])

    expect(state.messages.at(-1)).toMatchObject({ kind: 'error' })
  })

  it('takes the exact reset instant of a rejected rate_limit event, and drops the limit when it is allowed again', () => {
    const resetsAt = Date.UTC(2026, 11, 4, 5, 10, 42) / 1000
    let state = fold([live('rate_limit', { detail: { rate_limit_info: { status: 'rejected', resets_at: resetsAt, rate_limit_type: 'seven_day' } } })])

    expect(state.usageLimit).toMatchObject({ window: 'seven_day', resetsAt: resetsAt * 1000 })

    state = fold(limitHit(), state)
    expect(state.usageLimit.resetsAt).toBe(resetsAt * 1000)

    state = fold([live('rate_limit', { detail: { rate_limit_info: { status: 'allowed' } } })], state)
    expect(state.usageLimit).toBeNull()
  })

  it('survives a new conversation (the limit is the account\'s)', () => {
    const limited = fold(limitHit())
    const state = fold([ev('session.reset', {})], limited)

    expect(state.usageLimit).not.toBeNull()
  })
})

describe('/usage report (chat)', () => {
  it('turns the output of /usage into a usage item with its parsed report', () => {
    const text = 'Plan line\n\nCurrent session: 40% used · resets 2:10am (America/Sao_Paulo)'
    const state = fold([ev('system.notice', { kind: 'synthetic', text }, 77)])

    const item = state.messages.at(-1)
    expect(item).toMatchObject({ kind: 'usage', seq: 77, text })
    expect(item.report.limits).toEqual([{ label: 'Current session', percent: 40, resets: '2:10am', timeZone: 'America/Sao_Paulo' }])
  })

  it('keeps any other synthetic notice as a notice', () => {
    const state = fold([ev('system.notice', { kind: 'synthetic', text: 'No response requested.' })])

    expect(state.messages.at(-1)).toMatchObject({ kind: 'notice', text: 'No response requested.' })
  })
})
