import { describe, it, expect } from 'vitest'
import { createChatState, reduceChatEvents, runningShellCount } from './chatEvents.js'

// Card 339: the shells the agent left running in the background (`shell.started` / `shell.ended` of the server).
const KEY = 'p::claude::abc123'
let nextSeq = 3000
const ev = (type, payload = {}) => ({ type, session_key: KEY, seq: ++nextSeq, ts: 1000 + nextSeq, ...payload })
const fold = (events, state = createChatState()) => reduceChatEvents(state, events)
const shellStarted = (taskId = 'b1') => ev('shell.started', { task_id: taskId, tool_use_id: 'toolu_bash', description: 'Sleep 20 seconds' })
const shellEnded = (taskId = 'b1', status = 'completed') => ev('shell.ended', { task_id: taskId, status })

describe('background shells in the chat state', () => {
  it('a started shell is running and its end takes it out', () => {
    const running = fold([shellStarted()])
    expect(runningShellCount(running)).toBe(1)
    expect(runningShellCount(fold([shellEnded()], running))).toBe(0)
  })

  it('counts each shell once', () => {
    expect(runningShellCount(fold([shellStarted('b1'), shellStarted('b2'), shellStarted('b1')]))).toBe(2)
  })

  it('an end of a shell it never saw start changes nothing', () => {
    const state = fold([shellStarted('b1')])
    expect(runningShellCount(fold([shellEnded('other')], state))).toBe(1)
  })

  it('a new process ends every shell an earlier one left open (a log with no end)', () => {
    const state = fold([shellStarted(), ev('session.started', { model: 'haiku' })])
    expect(runningShellCount(state)).toBe(0)
  })

  it('a closed conversation runs no shell', () => {
    const state = fold([shellStarted(), ev('status', { code: 'closed', reason: 'idle' })])
    expect(runningShellCount(state)).toBe(0)
  })

  it('shells never touch the sub-agents', () => {
    const state = fold([shellStarted(), shellEnded()])
    expect(state.subagents).toEqual({ order: [], byId: {} })
  })
})
