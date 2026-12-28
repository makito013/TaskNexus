import { describe, it, expect } from 'vitest'
import { createChatState, reduceChat, reduceChatEvents } from './chatEvents.js'

const KEY = 'p::claude::qa4'
let nextSeq = 9000
const ev = (type, payload = {}, seq = ++nextSeq) => ({ type, session_key: KEY, seq, ts: 1000 + seq, ...payload })
const live = (type, payload = {}) => ({ type, session_key: KEY, seq: null, ts: 5000, ...payload })
const fold = (events, state = createChatState()) => reduceChatEvents(state, events)

const P = 'toolu_outer'
const INNER = 'toolu_inner'
const started = (parent = P, extra = {}) => ev('subagent.started', {
  parent_tool_use_id: parent, task_id: `task-${parent}`, description: 'Work', task_type: 'local_agent',
  subagent_type: 'general-purpose', background: false, ...extra,
})
const ended = (parent = P, extra = {}) => ev('subagent.ended', {
  parent_tool_use_id: parent, task_id: `task-${parent}`, status: 'completed', summary: 'done', usage: null, dropped: 0, ...extra,
})
const call = (toolId, parent, name = 'Read') => ev('message.assistant', {
  message_id: `m-${toolId}`, model: 'haiku', origin: 'live', parent_tool_use_id: parent,
  blocks: [{ type: 'tool_use', id: toolId, name, input: { file_path: 'a.txt' } }],
})
const result = (toolId, parent, extra = {}) => ev('tool.result', {
  tool_use_id: toolId, is_error: false, summary: 'ok', content: 'ok', truncated: false,
  ...(parent ? { parent_tool_use_id: parent } : {}), ...extra,
})
const mainCall = (id, name = 'Agent', input = {}) => ev('message.assistant', {
  message_id: `main-${id}`, model: 'haiku', origin: 'live', blocks: [{ type: 'tool_use', id, name, input }],
})
const user = () => ev('message.user', { client_msg_id: 'c1', message_id: 'id-c1', text: 'go', origin: 'ui', delivery: 'sent' })

describe('sub-agent reducer under adverse order', () => {
  // Card 423 (ADR-02): the log is read in order and the server writes a start after an end only for a new run.
  it('a start that comes after its end is a new run: the sub-agent is running again', () => {
    const state = fold([ended(P), started(P)])

    expect(state.subagents.byId[P]).toMatchObject({ status: 'running', endedAt: null })
  })

  it('the result of a sub-agent tool that comes before its call still lands in the entry and out of the thread', () => {
    const state = fold([user(), started(), result('t1', P), call('t1', P)])

    expect(state.subagents.byId[P].items).toEqual(['t1'])
    expect(state.toolOrder).not.toContain('t1')
    expect(state.toolsById.t1.parentToolUseId).toBe(P)
  })

  it('a result without parent for a tool already known as a sub-agent tool keeps it out of the thread', () => {
    const state = fold([user(), started(), call('t1', P), result('t1', null)])

    expect(state.toolOrder).not.toContain('t1')
    expect(state.toolsById.t1).toMatchObject({ status: 'done', parentToolUseId: P })
  })

  it('a sub-agent inside a sub-agent is its own entry and its spawning tool is an item of the outer one', () => {
    const state = fold([
      user(), mainCall(P), started(P), call(INNER, P, 'Agent'), started(INNER), call('deep', INNER), result('deep', INNER), ended(INNER), ended(P),
    ])

    expect(state.subagents.order).toEqual([P, INNER])
    expect(state.subagents.byId[P].items).toEqual([INNER])
    expect(state.subagents.byId[INNER].items).toEqual(['deep'])
    expect(state.toolOrder).toEqual([P])
    expect(state.subagents.byId[INNER].status).toBe('completed')
  })

  it('the same persisted events folded twice give the same state (replay after reconnect)', () => {
    const events = [user(), mainCall(P), started(P), call('t1', P), result('t1', P), ended(P)]
    const once = fold(events)
    const twice = fold(events, once)

    expect(twice.subagents).toEqual(once.subagents)
    expect(twice.messages).toEqual(once.messages)
  })

  it('live progress after the end and progress for a parent that never started change nothing', () => {
    let state = fold([started(P), ended(P)])
    const before = state.subagents
    state = reduceChat(state, live('subagent.progress', { parent_tool_use_id: P, last_tool_name: 'Grep' }))
    state = reduceChat(state, live('subagent.progress', { parent_tool_use_id: 'toolu_nobody', last_tool_name: 'Grep' }))

    expect(state.subagents).toEqual(before)
  })

  it('an end with a status the page does not know is shown as failed, not as running', () => {
    const state = fold([started(P), ended(P, { status: 'exploded' })])

    expect(state.subagents.byId[P].status).toBe('failed')
  })

  it('a late real end after an interrupted turn replaces the provisional stop', () => {
    const state = fold([
      user(), started(P), ev('turn.ended', { subtype: 'error_during_execution', is_error: true, terminal_reason: 'aborted_streaming' }), ended(P, { status: 'completed' }),
    ])

    expect(state.subagents.byId[P].status).toBe('completed')
  })

  it('sub-agent traffic never reaches the main thread text, the turn tool or the pending count', () => {
    const state = fold([user(), mainCall(P), started(P), call('t1', P, 'Bash'), result('t1', P)])
    const mainTools = state.messages.filter((item) => item.kind === 'agent').flatMap((item) => item.parts)

    expect(mainTools).toEqual([{ type: 'tool', toolUseId: P }])
    expect(state.turn.tool).toBe('Agent')
    expect(state.pendingCount).toBe(0)
  })

  // QA phase 4, bug 4 (fixed): a server killed without a close left the entry running after resume; a new process
  // (`session.started`/`session.resumed`) now stops what an earlier one still had running.
  it('a resumed process does not leave a sub-agent of the previous process running (hard-killed server)', () => {
    const state = fold([
      user(), started(P, { background: true }), call('t1', P),
      ev('session.resumed', { claude_session_id: 's2', model: 'haiku', permission_mode: 'default', cwd: 'C:/x' }),
    ])

    expect(state.subagents.byId[P].status).not.toBe('running')
  })
})
