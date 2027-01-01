import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createChatState, reduceChat, reduceChatEvents } from './chatEvents.js'

// Card 423: a replay without what the ended sub-agents did gives the same screen as the whole log. The backend suite
// (tests/test_chat_ws.py) reads the same file and proves that the server leaves out exactly `omitted_seqs` and that
// the sub-agent route brings exactly `interior_seqs`, so the filter is not written a second time here.
const HERE = path.dirname(fileURLToPath(import.meta.url))
const FIXTURE = JSON.parse(readFileSync(path.join(HERE, '../../../backend/tests/fixtures/chat_replay_equivalence.json'), 'utf8'))
const KEY = 'example::claude::abc123'
const omitted = new Set(FIXTURE.omitted_seqs)
const LAST_SEQ = FIXTURE.events.at(-1).seq

const live = (type, payload) => ({ type, session_key: KEY, seq: null, ts: 1750000000, ...payload })
const replay = (rows) => reduceChatEvents(createChatState(), [
  live('session.state', FIXTURE.session_state),
  ...rows.map(({ seq, ts, kind, payload }) => ({ type: kind, session_key: KEY, seq, ts, ...payload })),
  live('replay.complete', { last_seq: LAST_SEQ }),
])
const whole = () => replay(FIXTURE.events)
const filtered = () => replay(FIXTURE.events.filter((row) => !omitted.has(row.seq)))

const mapValues = (object, map) => Object.fromEntries(Object.entries(object).map(([key, value]) => [key, map(value)]))

// What the replay may leave out: the tools of the sub-agents and the lists that name them.
function withoutInterior(state) {
  return {
    ...state,
    toolsById: Object.fromEntries(Object.entries(state.toolsById).filter(([, tool]) => !tool.parentToolUseId)),
    subagents: { ...state.subagents, byId: mapValues(state.subagents.byId, ({ items: _items, lastTool: _lastTool, ...entry }) => entry) },
  }
}

function withInteriors(state) {
  return reduceChatEvents(state, Object.entries(FIXTURE.interior_seqs).map(([parent, seqs]) => ({
    type: 'local.subagent_interior',
    parent_tool_use_id: parent,
    events: FIXTURE.events.filter((row) => seqs.includes(row.seq)),
  })))
}

describe('a replay without the interior of the ended sub-agents', () => {
  it('gives the state of the whole log but for that interior', () => {
    expect(withoutInterior(filtered())).toEqual(withoutInterior(whole()))
  })

  it('keeps what the screen reads: status, approvals, queue, shells and the turn', () => {
    const state = filtered()
    expect(mapValues(state.subagents.byId, (entry) => entry.status)).toEqual({
      toolu_a: 'completed', toolu_nested: 'running', toolu_b: 'completed', toolu_c: 'running', toolu_d: 'completed',
      send_d: 'completed', toolu_e: 'unresponsive', toolu_f: 'stopped',
    })
    expect(state.cards.filter((card) => card.status === 'pending').map((card) => card.id)).toEqual(['perm_c', 'perm_e', 'perm_main'])
    expect(state.pendingCount).toBe(3)
    expect(state.queue.map((item) => item.text)).toEqual(['And translate it'])
    expect(state.shells).toEqual({ shell_1: 'running', shell_2: 'ended' })
    expect(state.turn).toMatchObject({ running: true, tool: 'Write' })
    expect(state.lastSeq).toBe(LAST_SEQ)
  })

  it('names the same sub-agent as the origin of every approval', () => {
    const origins = (state) => state.cards.map((card) => [card.id, card.parentToolUseId ?? state.toolsById[card.toolUseId]?.parentToolUseId ?? null])
    expect(origins(filtered())).toEqual(origins(whole()))
    expect(Object.fromEntries(origins(filtered()))).toMatchObject({ perm_a: 'toolu_a', perm_d: 'toolu_d', perm_main: null })
  })

  it('is the whole log again once the interiors were read', () => {
    const joined = withInteriors(filtered())
    expect(joined).toEqual(withInteriors(whole()))
    // Against the plain log: the same tools, but for the open one of a sub-agent that is over.
    const log = whole()
    expect(joined.toolsById).toEqual({ ...log.toolsById, a3: { ...log.toolsById.a3, status: 'cancelled' } })
    expect(joined.subagents.byId.toolu_d.items).toEqual(['d1', 'd2', 'd3'])
    // The call that started another sub-agent came in the replay and in the interior: it is there once, in its place.
    expect(filtered().subagents.byId.toolu_a.items).toContain('toolu_nested')
    expect(joined.subagents.byId.toolu_a.items).toEqual(['a1', 'toolu_nested', 'a2', 'a3'])
  })
})

// The batch changes its own maps in place, for speed. Nothing outside may notice.
describe('events folded together', () => {
  const events = [
    ...FIXTURE.events.map(({ seq, ts, kind, payload }) => ({ type: kind, session_key: KEY, seq, ts, ...payload })),
    { type: 'shell.started', session_key: KEY, seq: LAST_SEQ + 1, ts: 1750000000, task_id: 'extra_shell' },
    { type: 'shell.ended', session_key: KEY, seq: LAST_SEQ + 2, ts: 1750000000, task_id: 'extra_shell' },
  ]

  it('give the same state as one by one, from any point', () => {
    const oneByOne = events.reduce(reduceChat, createChatState())
    for (let cut = 0; cut <= events.length; cut += 1) {
      const first = reduceChatEvents(createChatState(), events.slice(0, cut))
      expect(reduceChatEvents(first, events.slice(cut))).toEqual(oneByOne)
    }
  })

  it('never change the state they start from, nor one already returned', () => {
    for (let cut = 0; cut < events.length; cut += 1) {
      const start = reduceChatEvents(createChatState(), events.slice(0, cut))
      const before = structuredClone(start)
      const next = reduceChatEvents(start, events.slice(cut))
      const after = structuredClone(next)
      reduceChat(next, { type: 'shell.started', session_key: KEY, seq: LAST_SEQ + 3, ts: 1750000000, task_id: 'later' })
      expect(start).toEqual(before)
      expect(next).toEqual(after)
    }
  })

  it('give back the same state when there is nothing new', () => {
    const state = reduceChatEvents(createChatState(), events)
    expect(reduceChatEvents(state, events)).toBe(state)
  })
})

describe('a nested background sub-agent whose start does not say it is in the background', () => {
  const scenario = FIXTURE.unflagged_nested_background
  const state = (rows) => reduceChatEvents(createChatState(), [
    live('session.state', scenario.session_state),
    ...rows.map(({ seq, ts, kind, payload }) => ({ type: kind, session_key: KEY, seq, ts, ...payload })),
    live('replay.complete', { last_seq: scenario.events.at(-1).seq }),
  ])
  const kept = scenario.events.filter((row) => !scenario.omitted_seqs.includes(row.seq))
  const statuses = (rows) => mapValues(state(rows).subagents.byId, (entry) => entry.status)

  it('keeps running after a failed turn, with or without the interior of its ended parent', () => {
    const expected = { toolu_parent: 'completed', toolu_child: 'running' }
    expect(statuses(scenario.events)).toEqual(expected)
    expect(statuses(kept)).toEqual(expected)
  })

  it('has its call once, with its result, when the detail of the parent is read', () => {
    const joined = reduceChatEvents(state(kept), [{
      type: 'local.subagent_interior',
      parent_tool_use_id: 'toolu_parent',
      events: scenario.events.filter((row) => row.payload.parent_tool_use_id === 'toolu_parent' && !row.kind.startsWith('subagent.')),
    }])
    expect(joined).toEqual(state(scenario.events))
    expect(joined.subagents.byId.toolu_parent.items).toEqual(['toolu_child'])
    expect(joined.toolsById.toolu_child).toMatchObject({ status: 'done', result: { content: 'ok' } })
  })
})
