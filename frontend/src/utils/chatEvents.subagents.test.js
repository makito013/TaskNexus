import { describe, it, expect } from 'vitest'
import { createChatState, reduceChat, reduceChatEvents } from './chatEvents.js'

const KEY = 'p::claude::abc123'
let nextSeq = 2000
const ev = (type, payload = {}, seq = ++nextSeq) => ({ type, session_key: KEY, seq, ts: 1000 + seq, ...payload })
const live = (type, payload = {}) => ({ type, session_key: KEY, seq: null, ts: 5000, ...payload })
const fold = (events, state = createChatState()) => reduceChatEvents(state, events)

const P = 'toolu_agent'
const userSent = () => ev('message.user', { client_msg_id: 'c1', message_id: 'id-c1', text: 'go', origin: 'ui', delivery: 'sent' })
const spawn = (id = P, input = {}) => ev('message.assistant', {
  message_id: `m-${id}`,
  model: 'haiku',
  origin: 'live',
  blocks: [{ type: 'tool_use', id, name: 'Agent', input: { description: 'Explore auth', subagent_type: 'Explore', prompt: 'p', ...input } }],
})
const started = (parent = P, extra = {}) => ev('subagent.started', {
  parent_tool_use_id: parent, task_id: `task-${parent}`, description: 'Explore the auth module', task_type: 'local_agent',
  subagent_type: 'Explore', background: false, ...extra,
})
const subCall = (toolId, parent = P, name = 'Read') => ev('message.assistant', {
  message_id: `sm-${toolId}`, model: 'haiku', origin: 'live', parent_tool_use_id: parent,
  blocks: [{ type: 'tool_use', id: toolId, name, input: { file_path: 'a.txt' } }],
})
const subResult = (toolId, parent = P, extra = {}) => ev('tool.result', {
  tool_use_id: toolId, is_error: false, summary: 'ok', content: 'ok', truncated: false, parent_tool_use_id: parent, ...extra,
})
const ended = (parent = P, extra = {}) => ev('subagent.ended', {
  parent_tool_use_id: parent, task_id: `task-${parent}`, status: 'completed', summary: 'done', usage: { tool_uses: 2 }, dropped: 0, ...extra,
})
const spawnResult = (id = P, extra = {}) => ev('tool.result', { tool_use_id: id, is_error: false, summary: 's', content: 's', truncated: false, ...extra })
const turnEnded = (extra = {}) => ev('turn.ended', { subtype: 'success', is_error: false, terminal_reason: 'end_turn', ...extra })

describe('sub-agent entries', () => {
  it('builds one entry from started, the tool calls and the end, keeping its tools out of the thread', () => {
    const state = fold([userSent(), spawn(), started(), subCall('t1'), subResult('t1'), subCall('t2'), ended()])

    expect(state.subagents.order).toEqual([P])
    const entry = state.subagents.byId[P]
    expect(entry).toMatchObject({ description: 'Explore the auth module', type: 'Explore', status: 'completed', items: ['t1', 't2'], summary: 'done' })
    expect(entry.endedAt).not.toBeNull()
    expect(state.toolOrder).toEqual([P])
    expect(state.toolsById.t1).toMatchObject({ status: 'done', parentToolUseId: P })
    expect(state.toolsById.t2).toMatchObject({ status: 'running', parentToolUseId: P })
    const agentParts = state.messages.filter((item) => item.kind === 'agent').flatMap((item) => item.parts)
    expect(agentParts).toEqual([{ type: 'tool', toolUseId: P }])
  })

  it('never shows a sub-agent tool as the tool the main turn is using', () => {
    const state = fold([userSent(), spawn(), started(), subCall('t1', P, 'Grep')])

    expect(state.turn.running).toBe(true)
    expect(state.turn.tool).toBe('Agent')
  })

  it('an old log with an Agent tool use and no sub-agent events produces no entry', () => {
    const state = fold([userSent(), spawn(), spawnResult(), turnEnded()])

    expect(state.subagents).toEqual({ order: [], byId: {} })
  })

  it('an entry born from its first event takes description and type from the spawning tool use', () => {
    const state = fold([userSent(), spawn(P, { description: 'Look around' }), subCall('t1')])

    expect(state.subagents.byId[P]).toMatchObject({ description: 'Look around', type: 'Explore', status: 'running', taskId: null })
  })

  it('an end with no start (the start fell out of the replay) still makes an entry with its status', () => {
    const state = fold([ended(P, { status: 'failed' })])

    expect(state.subagents.byId[P].status).toBe('failed')
  })

  it('without a lifecycle the result of the spawning tool ends a foreground sub-agent', () => {
    const state = fold([userSent(), spawn(), subCall('t1'), spawnResult(P, { is_error: true })])

    expect(state.subagents.byId[P].status).toBe('failed')
  })

  it('with a lifecycle the immediate result of a background spawn never ends it', () => {
    const state = fold([userSent(), spawn(P, { run_in_background: true }), started(P, { background: true }), spawnResult(), turnEnded()])

    expect(state.subagents.byId[P]).toMatchObject({ status: 'running', background: true })
  })

  it('records the dropped count from truncated and ended and the live progress tool', () => {
    let state = fold([started(), ev('subagent.truncated', { parent_tool_use_id: P, dropped: 1 })])
    state = reduceChat(state, live('subagent.truncated', { parent_tool_use_id: P, dropped: 4 }))
    state = reduceChat(state, live('subagent.progress', { parent_tool_use_id: P, task_id: `task-${P}`, last_tool_name: 'Bash', usage: { tool_uses: 5 } }))

    expect(state.subagents.byId[P]).toMatchObject({ dropped: 4, lastTool: 'Bash', usage: { tool_uses: 5 } })

    state = fold([ended(P, { dropped: 6 })], state)
    expect(state.subagents.byId[P]).toMatchObject({ dropped: 6, lastTool: null, status: 'completed' })
  })

  it('keeps start order for two interleaved sub-agents with their own items', () => {
    const state = fold([started(P), started('toolu_b'), subCall('t1', 'toolu_b'), subCall('t2', P)])

    expect(state.subagents.order).toEqual([P, 'toolu_b'])
    expect(state.subagents.byId[P].items).toEqual(['t2'])
    expect(state.subagents.byId.toolu_b.items).toEqual(['t1'])
  })

  it('an interrupted turn stops the foreground sub-agents and cancels their open tools, not the background ones', () => {
    const state = fold([
      userSent(), started(P), subCall('t1'), started('toolu_bg', { background: true }), subCall('t9', 'toolu_bg'),
      turnEnded({ is_error: true, subtype: 'error_during_execution', terminal_reason: 'aborted_streaming' }),
    ])

    expect(state.subagents.byId[P].status).toBe('stopped')
    expect(state.toolsById.t1.status).toBe('cancelled')
    expect(state.subagents.byId.toolu_bg.status).toBe('running')
    expect(state.toolsById.t9.status).toBe('running')
  })

  it('a closed process stops every running sub-agent', () => {
    const state = fold([started(P, { background: true }), ev('status', { code: 'closed', reason: 'idle' })])

    expect(state.subagents.byId[P].status).toBe('stopped')
  })

  it('replay in the middle and at the end gives the same entries as live, without the live progress', () => {
    const events = [userSent(), spawn(), started(), subCall('t1'), subResult('t1'), ended(), turnEnded()]
    const withLive = fold([...events.slice(0, 4), live('subagent.progress', { parent_tool_use_id: P, last_tool_name: 'Read' }), ...events.slice(4)])
    const replayed = fold(events)

    expect(replayed.subagents).toEqual(withLive.subagents)
    const middle = fold(events.slice(0, 4))
    expect(middle.subagents.byId[P]).toMatchObject({ status: 'running', items: ['t1'] })
  })
})

describe('permission cards of sub-agents', () => {
  const request = (extra = {}) => ev('permission.request', {
    id: 'perm-1', kind: 'tool', tool_name: 'Write', tool_use_id: 'tw', input: { file_path: 'c.txt' },
    allow_session: true, suggestions_available: false, connector: null, reason: null, agent_id: 'task-a', ...extra,
  })

  it('carries the parent and the agent and keeps the waiting tool out of the main turn', () => {
    const state = fold([userSent(), started(), request({ parent_tool_use_id: P })])

    expect(state.cards[0]).toMatchObject({ parentToolUseId: P, agentId: 'task-a' })
    expect(state.toolOrder).not.toContain('tw')
    expect(state.toolsById.tw).toMatchObject({ status: 'waiting', parentToolUseId: P })
    expect(state.subagents.byId[P].items).toEqual(['tw'])
  })

  it('a card that came before the call of an older server leaves the main tools once the call arrives', () => {
    let state = fold([userSent(), started(), request()])
    expect(state.toolOrder).toContain('tw')

    state = fold([subCall('tw', P, 'Write')], state)
    expect(state.toolOrder).not.toContain('tw')
    expect(state.toolsById.tw).toMatchObject({ status: 'waiting', parentToolUseId: P, permissionId: 'perm-1' })
  })

  it('a card of an old log has no parent', () => {
    const state = fold([request({ agent_id: undefined })])

    expect(state.cards[0].parentToolUseId).toBeNull()
  })
})

describe('a background sub-agent the server gave up on (QA phase 4, bug 1)', () => {
  it('keeps the unresponsive end as such, neither running nor failed nor completed', () => {
    const state = fold([userSent(), spawn(P, { run_in_background: true }), started(P, { background: true }), ended(P, { status: 'unresponsive', summary: '', usage: null })])

    expect(state.subagents.byId[P].status).toBe('unresponsive')
  })

  it('a real end that comes after it replaces it', () => {
    const state = fold([started(P, { background: true }), ended(P, { status: 'unresponsive' }), ended(P, { status: 'completed', summary: 'late' })])

    expect(state.subagents.byId[P]).toMatchObject({ status: 'completed', summary: 'late' })
  })
})

describe('a new process ends what an earlier one left running (QA phase 4, bug 4)', () => {
  const sessionStarted = (type = 'session.started') => ev(type, { claude_session_id: 's2', model: 'haiku', permission_mode: 'default', cwd: 'C:/x' })

  it('stops a running sub-agent of the earlier process and cancels its open tools, on start and on resume', () => {
    for (const type of ['session.started', 'session.resumed']) {
      const state = fold([userSent(), spawn(), started(P, { background: true }), subCall('t1'), sessionStarted(type)])

      expect(state.subagents.byId[P].status).toBe('stopped')
      expect(state.toolsById.t1.status).toBe('cancelled')
    }
  })

  it('leaves an ended sub-agent as it ended and lets a sub-agent of the new process run', () => {
    const Q = 'toolu_next'
    const state = fold([userSent(), spawn(), started(), ended(P, { status: 'unresponsive' }), sessionStarted('session.resumed'), started(Q)])

    expect(state.subagents.byId[P].status).toBe('unresponsive')
    expect(state.subagents.byId[Q].status).toBe('running')
  })
})

describe('a sub-agent resumed by the main agent (card 423)', () => {
  it('runs again as the same entry, with the clock of this run and the description it had', () => {
    const firstRun = fold([userSent(), spawn(), started(), subCall('t1'), subResult('t1'), ended()])
    const restart = started(P, { description: 'Another text', background: true })
    const state = fold([restart], firstRun)

    expect(state.subagents.order).toEqual([P])
    expect(state.subagents.byId[P]).toMatchObject({
      status: 'running', endedAt: null, lastTool: null, startedAt: restart.ts * 1000, description: 'Explore the auth module', items: ['t1'],
    })
  })

  it('takes what the new start says about the background, both ways', () => {
    const intoBackground = fold([started(), ended(), started(P, { background: true })])
    const intoForeground = fold([started(P, { background: true }), ended(), started(P, { background: false })])

    expect(intoBackground.subagents.byId[P].background).toBe(true)
    expect(intoForeground.subagents.byId[P].background).toBe(false)
  })

  it('keeps the actions of both runs and takes the end of the last one', () => {
    const state = fold([started(), subCall('t1'), ended(), started(), subCall('t2'), ended(P, { status: 'failed', summary: 'second' })])

    expect(state.subagents.byId[P]).toMatchObject({ status: 'failed', summary: 'second', items: ['t1', 't2'] })
  })

  it('comes back from "unresponsive" too', () => {
    const state = fold([started(), ended(P, { status: 'unresponsive' }), started()])

    expect(state.subagents.byId[P].status).toBe('running')
  })
})
