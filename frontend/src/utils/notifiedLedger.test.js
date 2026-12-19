import { describe, it, expect, beforeEach } from 'vitest'
import { commitNotifiedEvents, readNotifiedEvents, resetNotifiedLedger } from './notifiedLedger.js'

beforeEach(() => resetNotifiedLedger())

describe('notifiedLedger', () => {
  it('lets a second poller see what the first one already notified', () => {
    commitNotifiedEvents(['a|finished'], ['a'])
    expect(readNotifiedEvents()).toEqual(['a|finished'])
  })

  it('forgets an event only when its session was observed and is no longer pending', () => {
    commitNotifiedEvents(['a|finished', 'b|question'], ['a', 'b'])
    // This poller only looks at `a`, and `a` was acked: `b` (not observed) stays.
    commitNotifiedEvents([], ['a'])
    expect(readNotifiedEvents()).toEqual(['b|question'])
  })

  it('keeps a question and the later end of the same session as separate entries', () => {
    commitNotifiedEvents(['a|question'], ['a'])
    commitNotifiedEvents(['a|question', 'a|finished'], ['a'])
    expect(readNotifiedEvents().sort()).toEqual(['a|finished', 'a|question'])
  })

  it('expires old entries', () => {
    commitNotifiedEvents(['a|finished'], ['a'], 1000)
    expect(readNotifiedEvents(1000 + 25 * 60 * 60 * 1000)).toEqual([])
  })
})
